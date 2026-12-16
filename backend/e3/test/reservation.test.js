"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createE3 } = require("../index");
const { createTransactionalMockPool } = require("./helpers");

test("reserve, idempotent re-reserve, release, and inventory-warehouse synchronization", async () => {
  const pool = createTransactionalMockPool();
  const e3 = createE3(pool);

  // Full flow: beginOrderPlacement -> reserve -> release -> cancelOrder
  const placed = await e3.beginOrderPlacement({
    customerId: 1,
    items: [{ productId: 1, quantity: 4 }],
    regionId: 4,
    tier: "PLUS",
    requestId: "res-test-1",
  });
  const orderId = placed.order.order_id;
  assert.equal(pool.getState().inventory[0].stock_quantity, 1);

  const plan = {
    round: 1,
    rank: 1,
    parts: [
      { warehouseId: 1, items: [{ productId: 1, quantity: 3 }] },
      { warehouseId: 2, items: [{ productId: 1, quantity: 1 }] },
    ],
  };

  const r1 = await e3.reserve(orderId, plan);
  assert.equal(r1.ok, true);
  assert.equal(r1.idempotent, false);

  // Verify warehouse_stock sums to 1 == inventory.stock_quantity (1)
  const wsSum = pool.getState().warehouseStock
    .filter((w) => w.product_id === 1)
    .reduce((s, w) => s + w.quantity_available, 0);
  assert.equal(wsSum, 1);
  assert.equal(pool.getState().inventory[0].stock_quantity, 1);

  // Duplicate reserve for same plan is idempotent (no double deduction)
  const r2 = await e3.reserve(orderId, plan);
  assert.equal(r2.ok, true);
  assert.equal(r2.idempotent, true);
  const wsSumAfterDup = pool.getState().warehouseStock
    .filter((w) => w.product_id === 1)
    .reduce((s, w) => s + w.quantity_available, 0);
  assert.equal(wsSumAfterDup, 1);

  // Release plan -> warehouse stock returns to 5
  const rel = await e3.release(orderId, plan);
  assert.equal(rel.ok, true);
  assert.equal(rel.releasedCount, 2);
  const wsSumAfterRel = pool.getState().warehouseStock
    .filter((w) => w.product_id === 1)
    .reduce((s, w) => s + w.quantity_available, 0);
  assert.equal(wsSumAfterRel, 5);

  // Cancel order -> inventory restored to 5 and refund completed
  const c1 = await e3.cancelOrder(orderId, "Test cancel");
  assert.equal(c1.ok, true);
  assert.equal(c1.alreadyCancelled, false);
  assert.equal(pool.getState().inventory[0].stock_quantity, 5);
  assert.equal(pool.getState().refunds.length, 1);

  // Duplicate cancel -> no duplicate restoration, no duplicate refund
  const c2 = await e3.cancelOrder(orderId, "Duplicate cancel");
  assert.equal(c2.ok, true);
  assert.equal(c2.alreadyCancelled, true);
  assert.equal(pool.getState().inventory[0].stock_quantity, 5);
  assert.equal(pool.getState().refunds.length, 1);
});

test("reserve fails atomically if any split warehouse lacks stock", async () => {
  const pool = createTransactionalMockPool();
  const e3 = createE3(pool);

  const badPlan = {
    round: 1,
    rank: 1,
    parts: [
      { warehouseId: 1, items: [{ productId: 1, quantity: 2 }] }, // ok (has 3)
      { warehouseId: 2, items: [{ productId: 1, quantity: 9 }] }, // fails (only has 2)
    ],
  };

  const res = await e3.reserve(99, badPlan);
  assert.equal(res.ok, false);
  assert.equal(res.reason, "INSUFFICIENT_WAREHOUSE_STOCK");
  // Warehouse 1 must NOT be partially deducted!
  assert.equal(pool.getState().warehouseStock.find((w) => w.warehouse_id === 1 && w.product_id === 1).quantity_available, 3);
  assert.equal(pool.getState().stockReservations.length, 0);
});

test("confirmShipmentReservation marks RESERVED -> CONFIRMED and clears reserved holds on shipment", async () => {
  const pool = createTransactionalMockPool();
  const e3 = createE3(pool);

  const placed = await e3.beginOrderPlacement({
    customerId: 2,
    items: [{ productId: 1, quantity: 3 }],
    regionId: 4,
    tier: "PLUS",
    requestId: "confirm-ship-1",
  });
  await e3.reserve(placed.order.order_id, {
    round: 1,
    rank: 1,
    parts: [{ warehouseId: 1, items: [{ productId: 1, quantity: 3 }] }],
  });

  assert.equal(pool.getState().inventory[0].reserved_quantity, 3);
  assert.equal(pool.getState().warehouseStock.find((w) => w.warehouse_id === 1 && w.product_id === 1).reserved_quantity, 3);

  const conf = await e3.confirmShipmentReservation(placed.order.order_id, 1, { actorId: 1 });
  assert.equal(conf.ok, true);
  assert.equal(conf.confirmedCount, 1);
  assert.equal(pool.getState().stockReservations[0].status, "CONFIRMED");
  assert.equal(pool.getState().inventory[0].reserved_quantity, 0);
  assert.equal(pool.getState().warehouseStock.find((w) => w.warehouse_id === 1 && w.product_id === 1).reserved_quantity, 0);
});
