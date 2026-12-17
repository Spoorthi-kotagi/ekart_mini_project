
'use strict';

// Import testing and assertion modules.
const test = require('node:test');
const assert = require('node:assert/strict');

// Import E2 service and validation functions.
const { E2Service, validateAllocate, validateStage } = require('../service');

// Import custom errors.
const { DuplicateError, BlockedError, ValidationError } = require('../errors');

// Import common test data and mock objects.
const { cfg, MemoryRepo, fakeE3, fullStock } = require('./helpers');

// Sample order used in test cases.
const ORDER = {
  orderId: 1,
  tier: 'PLUS',
  regionId: 1,
  items: [{ productId: 100, quantity: 5 }]
};

// Create E2 service with a mock repository and E3 engine.
const setup = (e3opts, repoOpts = {}) => {
  const repo = new MemoryRepo({
    stock: fullStock,
    order: ORDER,
    ...repoOpts
  });

  const e3 = fakeE3(e3opts);

  return {
    repo,
    e3,
    svc: new E2Service({ repo, e3, cfg })
  };
};

// Test successful allocation and stock reservation.
test('allocate reserves the best plan via E3 and creates a shipment per part', async () => {
  const { svc, e3, repo } = setup();

  const r = await svc.allocate(ORDER);

  assert.equal(r.status, 'ALLOCATED');
  assert.equal(r.planRank, 1);
  assert.equal(r.parts[0].warehouseId, 2); // B has the lowest ETA.
  assert.equal(r.etaMin, 25);
  assert.equal(e3.calls.reserve.length, 1);
  assert.equal(repo.plans.length, 3); // Top 3 plans are stored.
  assert.equal(repo.plans[0].status, 'RESERVED');
  assert.equal(repo.workload[2], 1);
});

// Prevent the same order from being allocated twice.
test('the same order cannot be allocated twice', async () => {
  const { svc } = setup();

  await svc.allocate(ORDER);

  await assert.rejects(() => svc.allocate(ORDER), DuplicateError);
});

// Test the complete shipment stage flow.
test('full flow: pick -> pack -> ship updates stages, plan status and workload', async () => {
  const { svc, repo } = setup();

  await svc.allocate(ORDER);

  // Move shipment through each fulfilment stage.
  await svc.setStage({ orderId: 1, warehouseId: 2, stage: 'PICKED' });
  assert.equal(repo.plans[0].status, 'ACTIVE');

  await svc.setStage({ orderId: 1, warehouseId: 2, stage: 'PACKED' });

  const done = await svc.setStage({
    orderId: 1,
    warehouseId: 2,
    stage: 'SHIPPED'
  });

  assert.equal(done.orderShipped, true);
  assert.equal(repo.workload[2], 0);
});

// Reject invalid shipment stage transitions.
test('invalid stage jumps are rejected', async () => {
  const { svc } = setup();

  await svc.allocate(ORDER);

  await assert.rejects(
    () => svc.setStage({
      orderId: 1,
      warehouseId: 2,
      stage: 'SHIPPED'
    }),
    BlockedError
  );
});

// Test retry and failover when warehouse picking fails.
test('pick failure: first report retries, second fails over to the next-ranked warehouse', async () => {
  const { svc, e3, repo } = setup();

  await svc.allocate(ORDER);

  // First failure allows one retry.
  const first = await svc.setStage({
    orderId: 1,
    warehouseId: 2,
    stage: 'FAILED'
  });

  assert.equal(first.status, 'RETRY');

  // Second failure moves allocation to the next warehouse.
  const second = await svc.setStage({
    orderId: 1,
    warehouseId: 2,
    stage: 'FAILED'
  });

  assert.equal(second.status, 'ALLOCATED');
  assert.equal(second.planRank, 2);
  assert.equal(second.parts[0].warehouseId, 1);
  assert.equal(e3.calls.release.length, 1);
  assert.equal(repo.plans.find((p) => p.rank === 1).status, 'FAILED');
  assert.equal(repo.workload[2], 0);
  assert.equal(repo.workload[1], 1);
});

// Ensure failed warehouses are not selected again.
test('failed warehouses are skipped for the rest of the order', async () => {
  const { svc } = setup();

  await svc.allocate(ORDER);

  // First fail warehouse 2, then warehouse 1.
  await svc.reallocate({
    orderId: 1,
    warehouseId: 2,
    reason: 'stock mismatch'
  });

  const r = await svc.reallocate({
    orderId: 1,
    warehouseId: 1
  });

  assert.equal(r.parts[0].warehouseId, 3);
});

// Prevent reallocation after a shipment has been packed.
test('reallocation is blocked once the part is packed', async () => {
  const { svc } = setup();

  await svc.allocate(ORDER);

  await svc.setStage({ orderId: 1, warehouseId: 2, stage: 'PICKED' });
  await svc.setStage({ orderId: 1, warehouseId: 2, stage: 'PACKED' });

  await assert.rejects(
    () => svc.reallocate({ orderId: 1, warehouseId: 2 }),
    BlockedError
  );

  await assert.rejects(
    () => svc.setStage({
      orderId: 1,
      warehouseId: 2,
      stage: 'FAILED'
    }),
    BlockedError
  );
});

// Test trying alternative plans and re-evaluating allocation once.
test('when E3 rejects a plan, the next plan is tried; if all 3 fail the order is re-evaluated once, then cancelled', async () => {
  const { svc, e3, repo } = setup({
    reserveOk: () => false
  });

  const r = await svc.allocate(ORDER);

  assert.equal(r.status, 'CANCELLED');
  assert.equal(e3.calls.reserve.length, 6); // Three plans in each round.
  assert.deepEqual(
    [...new Set(repo.plans.map((p) => p.round))],
    [1, 2]
  );
  assert.equal(e3.calls.cancel.length, 1);
});

// Cancel an order when no warehouse has enough stock.
test('no feasible plan (not enough stock anywhere) cancels the order', async () => {
  const { svc, e3 } = setup();

  const r = await svc.allocate({
    ...ORDER,
    items: [{ productId: 100, quantity: 9999 }]
  });

  assert.equal(r.status, 'CANCELLED');
  assert.equal(e3.calls.cancel[0].reason, 'NO_FEASIBLE_PLAN');
});

// Test an order split across multiple warehouses.
test('split order: parts progress independently and the order ships when all parts ship', async () => {
  const stock = {
    1: { 100: 6 },
    2: { 100: 6 },
    3: { 100: 0 }
  };

  const { svc } = setup({}, { stock });

  const r = await svc.allocate({
    ...ORDER,
    items: [{ productId: 100, quantity: 10 }]
  });

  assert.equal(r.split, true);
  assert.equal(r.parts.length, 2);

  // Move both warehouse shipments through picking and packing.
  const [a, b] = r.parts.map((p) => p.warehouseId);

  for (const w of [a, b]) {
    await svc.setStage({ orderId: 1, warehouseId: w, stage: 'PICKED' });
    await svc.setStage({ orderId: 1, warehouseId: w, stage: 'PACKED' });
  }

  // The order is complete only after both shipments are shipped.
  assert.equal(
    (await svc.setStage({
      orderId: 1,
      warehouseId: a,
      stage: 'SHIPPED'
    })).orderShipped,
    false
  );

  assert.equal(
    (await svc.setStage({
      orderId: 1,
      warehouseId: b,
      stage: 'SHIPPED'
    })).orderShipped,
    true
  );
});

// Check allocation, failover and workload monitoring metrics.
test('metrics report allocations, failovers and workload', async () => {
  const { svc } = setup();

  await svc.allocate(ORDER);
  await svc.reallocate({ orderId: 1, warehouseId: 2 });

  const m = await svc.metrics();

  assert.equal(m.allocations, 1);
  assert.equal(m.failovers, 1);
  assert.equal(m.workload[1], 1);
});

// Test validation of allocation and shipment stage requests.
test('request validation', () => {

  // Reject invalid customer tier.
  assert.throws(
    () => validateAllocate({
      orderId: 1,
      tier: 'GOLD',
      regionId: 1,
      items: [{ productId: 1, quantity: 1 }]
    }),
    ValidationError
  );

  // Reject an empty product list.
  assert.throws(
    () => validateAllocate({
      orderId: 1,
      tier: 'PLUS',
      regionId: 1,
      items: []
    }),
    ValidationError
  );

  // Reject zero product quantity.
  assert.throws(
    () => validateAllocate({
      orderId: 1,
      tier: 'PLUS',
      regionId: 1,
      items: [{ productId: 1, quantity: 0 }]
    }),
    ValidationError
  );

  // Reject an unsupported shipment stage.
  assert.throws(
    () => validateStage(1, {
      warehouseId: 1,
      stage: 'DELIVERED'
    }),
    ValidationError
  );

  // Ignore extra fields and return only required product details.
  assert.deepEqual(
    validateAllocate({
      orderId: 1,
      tier: 'REGULAR',
      regionId: 2,
      items: [{ productId: 3, quantity: 4, extra: 'x' }]
    }).items,
    [{ productId: 3, quantity: 4 }]
  );
});
