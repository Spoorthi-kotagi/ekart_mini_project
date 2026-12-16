"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createE3, errors } = require("../index");
const { createTransactionalMockPool } = require("./helpers");

test("TC-E3-01: stock validation accepts available quantities and rejects insufficient/missing products", async () => {
  const pool = createTransactionalMockPool();
  const e3 = createE3(pool);

  const ok = await e3.validateAvailability([{ productId: 1, quantity: 5 }]);
  assert.equal(ok.ok, true);
  assert.equal(ok.issues.length, 0);

  const over = await e3.validateAvailability([{ productId: 1, quantity: 6 }]);
  assert.equal(over.ok, false);
  assert.equal(over.issues[0].reason, "INSUFFICIENT_STOCK");
  assert.equal(over.issues[0].available, 5);

  const missing = await e3.validateAvailability([{ productId: 999, quantity: 1 }]);
  assert.equal(missing.ok, false);
  assert.equal(missing.issues[0].reason, "NOT_FOUND");
});

test("TC-E3-02: overselling & stock boundary testing prevents negative stock", async () => {
  const pool = createTransactionalMockPool();
  const e3 = createE3(pool);

  // Exact boundary: 5 units requested when stock is 5 -> succeeds, stock becomes 0
  const exact = await e3.beginOrderPlacement({
    customerId: 10,
    items: [{ productId: 1, quantity: 5 }],
    regionId: 4,
    tier: "REGULAR",
    requestId: "boundary-1",
  });
  assert.equal(exact.order.quantity, 5);
  assert.equal(pool.getState().inventory[0].stock_quantity, 0);

  // 1 more unit requested when stock is 0 -> InsufficientStockError, stock stays 0
  await assert.rejects(
    () =>
      e3.beginOrderPlacement({
        customerId: 11,
        items: [{ productId: 1, quantity: 1 }],
        regionId: 4,
        tier: "PLUS",
        requestId: "boundary-2",
      }),
    errors.InsufficientStockError
  );
  assert.equal(pool.getState().inventory[0].stock_quantity, 0);
});

test("staff warehouse stock adjustment keeps central inventory synchronized and prevents negative warehouse stock", async () => {
  const pool = createTransactionalMockPool();
  const e3 = createE3(pool);

  const res = await e3.adjustWarehouseStock({
    productId: 1,
    warehouseId: 1,
    quantityDelta: 7,
    actorId: 1,
    note: "Restock shipment",
  });
  assert.equal(res.newWarehouseStock, 10);
  assert.equal(res.inventory.stock_quantity, 12); // 10 in wh1 + 2 in wh2

  await assert.rejects(
    () => e3.adjustWarehouseStock({ productId: 1, warehouseId: 2, quantityDelta: -5 }),
    errors.InsufficientStockError
  );
  assert.equal(pool.getState().warehouseStock.find((w) => w.warehouse_id === 2 && w.product_id === 1).quantity_available, 2);
});
