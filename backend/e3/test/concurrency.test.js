"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createE3, errors } = require("../index");
const { createTransactionalMockPool } = require("./helpers");

test("TC-E3-04: 10 simultaneous requests for 5 units -> exactly 5 succeed, 5 rejected, stock never negative", async () => {
  const pool = createTransactionalMockPool();
  const e3 = createE3(pool);

  // Product 1 starts with stock_quantity = 5
  assert.equal(pool.getState().inventory[0].stock_quantity, 5);

  const requests = Array.from({ length: 10 }, (_, idx) =>
    e3.beginOrderPlacement({
      customerId: idx + 1,
      items: [{ productId: 1, quantity: 1 }],
      regionId: 4,
      tier: idx % 2 === 0 ? "PLUS" : "REGULAR",
      requestId: `concurrent-req-${idx + 1}`,
    })
  );

  const outcomes = await Promise.allSettled(requests);
  const succeeded = outcomes.filter((o) => o.status === "fulfilled");
  const rejected = outcomes.filter((o) => o.status === "rejected");

  assert.equal(succeeded.length, 5);
  assert.equal(rejected.length, 5);
  assert.ok(rejected.every((r) => r.reason instanceof errors.InsufficientStockError));

  // Verify zero overselling, zero negative stock, exact count of orders/payments/transactions
  const st = pool.getState();
  assert.equal(st.inventory[0].stock_quantity, 0);
  assert.equal(st.orders.length, 5);
  assert.equal(st.payments.length, 5);
  assert.equal(st.inventoryTransactions.filter((t) => t.tx_type === "RESERVE").length, 5);
});

test("duplicate request IDs across repeated API requests are rejected without duplicate stock deductions", async () => {
  const pool = createTransactionalMockPool();
  const e3 = createE3(pool);

  const first = await e3.beginOrderPlacement({
    customerId: 1,
    items: [{ productId: 1, quantity: 2 }],
    regionId: 4,
    tier: "REGULAR",
    requestId: "dup-req-42",
  });
  assert.equal(first.order.quantity, 2);

  await assert.rejects(
    () =>
      e3.beginOrderPlacement({
        customerId: 1,
        items: [{ productId: 1, quantity: 2 }],
        regionId: 4,
        tier: "REGULAR",
        requestId: "dup-req-42",
      }),
    errors.DuplicateTransactionError
  );

  assert.equal(pool.getState().inventory[0].stock_quantity, 3);
  assert.equal(pool.getState().orders.length, 1);
});
