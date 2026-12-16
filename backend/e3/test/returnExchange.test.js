"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createE3, errors } = require("../index");
const { createTransactionalMockPool } = require("./helpers");

async function placeAndReserve(e3, pool, { customerId, productId, quantity, requestId, paymentMethod }) {
  const placed = await e3.beginOrderPlacement({
    customerId,
    items: [{ productId, quantity }],
    regionId: 4,
    requestId,
    paymentMethod,
  });
  await e3.reserve(placed.order.order_id, {
    round: 1,
    rank: 1,
    parts: [{ warehouseId: 1, items: [{ productId, quantity }] }],
  });
  return placed;
}

function markDelivered(pool, orderId, daysAgo = 0) {
  const ord = pool.getState().orders.find((o) => o.order_id === orderId);
  ord.status = "DELIVERED";
  ord.delivered_at = new Date(Date.now() - daysAgo * 86400000).toISOString();
}

test("return rejected for undelivered or expired orders; approved and completed return restores stock once and refunds paid order", async () => {
  const pool = createTransactionalMockPool();
  const e3 = createE3(pool);

  const placed = await placeAndReserve(e3, pool, {
    customerId: 10,
    productId: 1,
    quantity: 2,
    requestId: "ret-flow-1",
    paymentMethod: "SIMULATED_UPI",
  });

  // Undelivered order cannot be returned
  await assert.rejects(
    () => e3.returnExchange.requestReturn(placed.order.order_id, { customerId: 10, reason: "Changed mind" }),
    errors.ConflictError
  );

  // Outside 7-day return window cannot be returned
  markDelivered(pool, placed.order.order_id, 10);
  await assert.rejects(
    () => e3.returnExchange.requestReturn(placed.order.order_id, { customerId: 10, reason: "Late return" }),
    errors.ConflictError
  );

  // Within return window succeeds as PENDING without restoring stock
  markDelivered(pool, placed.order.order_id, 1);
  const reqRes = await e3.returnExchange.requestReturn(placed.order.order_id, {
    customerId: 10,
    productId: 1,
    quantity: 2,
    reason: "Defective unit",
  });
  assert.equal(reqRes.returnRequest.status, "PENDING");
  assert.equal(pool.getState().inventory[0].stock_quantity, 3);

  // Duplicate return blocked
  await assert.rejects(
    () => e3.returnExchange.requestReturn(placed.order.order_id, { customerId: 10, productId: 1, quantity: 1, reason: "Dup" }),
    errors.ConflictError
  );

  // Staff approve still keeps stock untouched until receipt verification
  const approved = await e3.returnExchange.approveReturn(reqRes.returnRequest.return_id, { actorId: 1 });
  assert.equal(approved.status, "APPROVED");
  assert.equal(pool.getState().inventory[0].stock_quantity, 3);

  // Staff complete restores stock once and completes simulated refund
  const completed = await e3.returnExchange.completeReturn(reqRes.returnRequest.return_id, { actorId: 1 });
  assert.equal(completed.returnRequest.status, "COMPLETED");
  assert.equal(completed.returnRequest.stock_restored, true);
  assert.equal(completed.refund.status, "COMPLETED");
  assert.equal(pool.getState().payments[0].status, "REFUNDED");
  assert.equal(pool.getState().inventory[0].stock_quantity, 5);

  // Repeat completion is idempotent (no duplicate stock restoration)
  const repeat = await e3.returnExchange.completeReturn(reqRes.returnRequest.return_id, { actorId: 1 });
  assert.equal(repeat.alreadyCompleted, true);
  assert.equal(pool.getState().inventory[0].stock_quantity, 5);
});

test("COD return restores stock without creating an artificial refund", async () => {
  const pool = createTransactionalMockPool();
  const e3 = createE3(pool);

  const placed = await placeAndReserve(e3, pool, {
    customerId: 11,
    productId: 1,
    quantity: 1,
    requestId: "ret-cod-1",
    paymentMethod: "SIMULATED_COD",
  });
  markDelivered(pool, placed.order.order_id, 1);

  const reqRes = await e3.returnExchange.requestReturn(placed.order.order_id, {
    customerId: 11,
    reason: "Wrong item",
  });
  assert.equal(Number(reqRes.returnRequest.refund_amount), 0);

  const completed = await e3.returnExchange.completeReturn(reqRes.returnRequest.return_id, { actorId: 1 });
  assert.equal(completed.returnRequest.status, "COMPLETED");
  assert.equal(completed.refund, null);
  assert.equal(pool.getState().refunds.length, 0);
  assert.equal(pool.getState().payments[0].status, "PENDING");
  assert.equal(pool.getState().inventory[0].stock_quantity, 5);
});

test("exchange blocks refund creation, validates replacement stock, and allocates via E2", async () => {
  const pool = createTransactionalMockPool();
  const e3 = createE3(pool);

  const placed = await placeAndReserve(e3, pool, {
    customerId: 12,
    productId: 1,
    quantity: 1,
    requestId: "exc-flow-1",
    paymentMethod: "SIMULATED_CARD",
  });
  markDelivered(pool, placed.order.order_id, 1);

  const exReq = await e3.returnExchange.requestExchange(placed.order.order_id, {
    customerId: 12,
    originalProductId: 1,
    replacementProductId: 2,
    quantity: 1,
    reason: "Switch to USB-C Hub",
  });
  assert.equal(exReq.exchange.status, "PENDING");

  // Refund must be blocked while exchange is active
  await assert.rejects(
    () => e3.requestRefund(placed.order.order_id, { customerId: 12 }),
    errors.ConflictError
  );

  // Duplicate exchange blocked
  await assert.rejects(
    () => e3.returnExchange.requestExchange(placed.order.order_id, { customerId: 12, originalProductId: 1, replacementProductId: 2, quantity: 1, reason: "Dup" }),
    errors.ConflictError
  );

  // Approve allocates replacement order via E2 callback
  let allocatedOrderId = null;
  const approved = await e3.returnExchange.approveExchange(exReq.exchange.exchange_id, {
    actorId: 1,
    allocateFn: async ({ orderId }) => {
      allocatedOrderId = orderId;
      return { status: "ALLOCATED", orderId, parts: [{ warehouseId: 1, shipmentId: 99, etaMin: 40 }] };
    },
  });
  assert.equal(approved.exchange.status, "ALLOCATED");
  assert.ok(allocatedOrderId);
  assert.equal(pool.getState().inventory[1].stock_quantity, 9);

  // Complete restores original item (product 1: 4 -> 5)
  const completed = await e3.returnExchange.completeExchange(exReq.exchange.exchange_id, { actorId: 1 });
  assert.equal(completed.exchange.status, "COMPLETED");
  assert.equal(pool.getState().inventory[0].stock_quantity, 5);
});

test("failed exchange E2 allocation restores replacement stock, resets exchange to PENDING, and allows retry", async () => {
  const pool = createTransactionalMockPool();
  const e3 = createE3(pool);

  const placed = await placeAndReserve(e3, pool, {
    customerId: 15,
    productId: 1,
    quantity: 2,
    requestId: "exc-fail-alloc-1",
    paymentMethod: "SIMULATED_UPI",
  });
  markDelivered(pool, placed.order.order_id, 1);

  const exReq = await e3.returnExchange.requestExchange(placed.order.order_id, {
    customerId: 15,
    originalProductId: 1,
    replacementProductId: 2,
    quantity: 2,
    reason: "Swap to hub",
  });
  assert.equal(pool.getState().inventory[1].stock_quantity, 10);

  // First approval attempt fails in E2 allocation -> stock must be restored (10), exchange reset to PENDING
  await assert.rejects(
    () =>
      e3.returnExchange.approveExchange(exReq.exchange.exchange_id, {
        actorId: 1,
        allocateFn: async () => ({ status: "CANCELLED", reason: "NO_WAREHOUSE_AVAILABLE" }),
      }),
    errors.ConflictError
  );
  assert.equal(pool.getState().inventory[1].stock_quantity, 10);
  assert.equal(pool.getState().exchanges[0].status, "PENDING");
  assert.equal(pool.getState().exchanges[0].replacement_order_id, null);

  // Retry succeeds cleanly with fresh replacement order
  const retryApproved = await e3.returnExchange.approveExchange(exReq.exchange.exchange_id, {
    actorId: 1,
    allocateFn: async ({ orderId }) => ({ status: "ALLOCATED", orderId, parts: [] }),
  });
  assert.equal(retryApproved.exchange.status, "ALLOCATED");
  assert.equal(pool.getState().inventory[1].stock_quantity, 8);
});

test("return and exchange rejections prevent completion and leave stock unchanged", async () => {
  const pool = createTransactionalMockPool();
  const e3 = createE3(pool);

  const p1 = await placeAndReserve(e3, pool, {
    customerId: 16,
    productId: 1,
    quantity: 1,
    requestId: "rej-ret-1",
    paymentMethod: "SIMULATED_UPI",
  });
  markDelivered(pool, p1.order.order_id, 1);

  const ret = await e3.returnExchange.requestReturn(p1.order.order_id, {
    customerId: 16,
    reason: "Minor scratch",
  });
  const rejRet = await e3.returnExchange.rejectReturn(ret.returnRequest.return_id, { actorId: 1, reason: "Outside policy" });
  assert.equal(rejRet.status, "REJECTED");
  assert.equal(pool.getState().inventory[0].stock_quantity, 4);

  await assert.rejects(
    () => e3.returnExchange.completeReturn(ret.returnRequest.return_id, { actorId: 1 }),
    errors.ConflictError
  );

  const exc = await e3.returnExchange.requestExchange(p1.order.order_id, {
    customerId: 16,
    originalProductId: 1,
    replacementProductId: 2,
    quantity: 1,
    reason: "Prefer different item",
  });
  const rejExc = await e3.returnExchange.rejectExchange(exc.exchange.exchange_id, { actorId: 1, reason: "Not eligible" });
  assert.equal(rejExc.status, "REJECTED");
  assert.equal(pool.getState().inventory[1].stock_quantity, 10);
});
