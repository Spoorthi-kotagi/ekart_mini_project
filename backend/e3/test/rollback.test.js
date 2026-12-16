"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createE3 } = require("../index");
const { createTransactionalMockPool } = require("./helpers");

test("TC-E3-03: partial transaction failure rolls back all stock, order, and payment mutations", async () => {
  const pool = createTransactionalMockPool();
  const e3 = createE3(pool);

  // Inject failure right after inventory deduction / order detail insert before COMMIT
  pool.setInjectFailure((q) => {
    if (q.startsWith("INSERT INTO payments")) {
      const err = new Error("Simulated database crash during payment insert");
      err.code = "XX000";
      throw err;
    }
  });

  await assert.rejects(
    () =>
      e3.beginOrderPlacement({
        customerId: 1,
        items: [{ productId: 1, quantity: 3 }],
        regionId: 4,
        tier: "PLUS",
        requestId: "rollback-test-1",
      }),
    /Simulated database crash/
  );

  // Everything must be rolled back completely
  const st = pool.getState();
  assert.equal(st.inventory[0].stock_quantity, 5);
  assert.equal(st.inventory[0].reserved_quantity, 0);
  assert.equal(st.orders.length, 0);
  assert.equal(st.orderDetails.length, 0);
  assert.equal(st.payments.length, 0);
  assert.equal(st.inventoryTransactions.length, 0);
});

test("failed warehouse allocation cancels order, restores inventory once, and issues refund", async () => {
  const pool = createTransactionalMockPool();
  const e3 = createE3(pool);

  const placed = await e3.beginOrderPlacement({
    customerId: 2,
    items: [{ productId: 1, quantity: 4 }],
    regionId: 4,
    tier: "REGULAR",
    requestId: "alloc-fail-1",
  });

  assert.equal(pool.getState().inventory[0].stock_quantity, 1);

  // Suppose E2 cannot allocate any warehouse and calls e3.cancelOrder(orderId, 'NO_FEASIBLE_PLAN')
  const cancelled = await e3.cancelOrder(placed.order.order_id, "NO_FEASIBLE_PLAN");
  assert.equal(cancelled.ok, true);
  assert.equal(pool.getState().inventory[0].stock_quantity, 5);
  assert.equal(pool.getState().orders[0].status, "CANCELLED");
  assert.equal(pool.getState().payments[0].status, "REFUNDED");
  assert.equal(pool.getState().refunds.length, 1);
});
