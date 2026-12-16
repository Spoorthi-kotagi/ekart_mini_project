"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createE3, errors } = require("../index");
const { createTransactionalMockPool } = require("./helpers");

test("simulated payment records PAID status and idempotent refund marks REFUNDED once", async () => {
  const pool = createTransactionalMockPool();
  const e3 = createE3(pool);

  const placed = await e3.beginOrderPlacement({
    customerId: 7,
    items: [{ productId: 2, quantity: 2 }],
    regionId: 5,
    tier: "REGULAR",
    requestId: "pay-1",
    paymentMethod: "SIMULATED_CARD",
  });

  assert.equal(placed.payment.status, "PAID");
  assert.equal(placed.payment.is_simulated, true);
  assert.equal(placed.payment.payment_method, "SIMULATED_CARD");
  assert.equal(Number(placed.payment.amount), 2998);

  const cancel1 = await e3.cancelOrder(placed.order.order_id, "Customer requested cancellation");
  assert.equal(cancel1.refund.status, "COMPLETED");
  assert.equal(pool.getState().payments[0].status, "REFUNDED");

  // Second cancellation attempt must NOT issue a second refund
  const cancel2 = await e3.cancelOrder(placed.order.order_id, "Repeat");
  assert.equal(cancel2.alreadyCancelled, true);
  assert.equal(pool.getState().refunds.length, 1);
});

test("simulated payment failure is recorded without deducting inventory", async () => {
  const pool = createTransactionalMockPool();
  const e3 = createE3(pool);

  await assert.rejects(
    () =>
      e3.beginOrderPlacement({
        customerId: 7,
        items: [{ productId: 1, quantity: 3 }],
        regionId: 4,
        tier: "PLUS",
        requestId: "pay-fail-1",
        simulatePaymentFailure: true,
      }),
    errors.PaymentError
  );

  assert.equal(pool.getState().inventory[0].stock_quantity, 5);
  assert.equal(pool.getState().orders.length, 1);
  assert.equal(pool.getState().orders[0].status, "FAILED");
  assert.equal(pool.getState().payments.length, 1);
  assert.equal(pool.getState().payments[0].status, "FAILED");
  assert.equal(pool.getState().inventoryTransactions.length, 0);
});

test("simulated cash on delivery remains pending and cancellation does not invent a refund", async () => {
  const pool = createTransactionalMockPool();
  const e3 = createE3(pool);

  const placed = await e3.beginOrderPlacement({
    customerId: 7,
    items: [{ productId: 1, quantity: 1 }],
    regionId: 4,
    tier: "REGULAR",
    requestId: "pay-cod-1",
    paymentMethod: "SIMULATED_COD",
  });

  assert.equal(placed.payment.status, "PENDING");
  assert.equal(placed.payment.payment_method, "SIMULATED_COD");

  const cancelled = await e3.cancelOrder(placed.order.order_id, "Customer cancelled before delivery");
  assert.equal(cancelled.refund, null);
  assert.equal(pool.getState().payments[0].status, "PENDING");
  assert.equal(pool.getState().refunds.length, 0);
  assert.equal(pool.getState().inventory[0].stock_quantity, 5);
  await assert.rejects(
    () => e3.requestRefund(placed.order.order_id, { customerId: 7 }),
    errors.ConflictError
  );
});

test("refund request stays pending until approved; approval cancels and restores stock", async () => {
  const pool = createTransactionalMockPool();
  const e3 = createE3(pool);
  const placed = await e3.beginOrderPlacement({
    customerId: 12,
    items: [{ productId: 1, quantity: 1 }],
    regionId: 4,
    requestId: "refund-request-approve",
    paymentMethod: "SIMULATED_UPI",
  });

  const request = await e3.requestRefund(placed.order.order_id, { customerId: 12, reason: "Test request" });
  assert.equal(request.requested, true);
  assert.equal(request.refund.status, "PENDING");
  assert.equal(pool.getState().payments[0].status, "PAID");
  assert.equal(pool.getState().inventory[0].stock_quantity, 4);
  assert.equal(pool.getState().refunds.length, 1);

  const duplicate = await e3.requestRefund(placed.order.order_id, { customerId: 12 });
  assert.equal(duplicate.alreadyRequested, true);
  assert.equal(pool.getState().refunds.length, 1);

  const approved = await e3.cancelOrder(placed.order.order_id, "Refund request approved");
  assert.equal(approved.refund.status, "COMPLETED");
  assert.equal(pool.getState().payments[0].status, "REFUNDED");
  assert.equal(pool.getState().inventory[0].stock_quantity, 5);
  assert.equal(pool.getState().refunds.length, 1);
});

test("rejecting a refund request leaves payment, order, and reserved stock unchanged", async () => {
  const pool = createTransactionalMockPool();
  const e3 = createE3(pool);
  const placed = await e3.beginOrderPlacement({
    customerId: 13,
    items: [{ productId: 1, quantity: 1 }],
    regionId: 4,
    requestId: "refund-request-reject",
    paymentMethod: "SIMULATED_UPI",
  });
  const request = await e3.requestRefund(placed.order.order_id, { customerId: 13 });
  const rejected = await e3.rejectRefundRequest(request.refund.refund_id, { actorId: 99, reason: "Not eligible" });

  assert.equal(rejected.status, "FAILED");
  assert.equal(pool.getState().payments[0].status, "PAID");
  assert.equal(pool.getState().orders[0].status, "CONFIRMED");
  assert.equal(pool.getState().inventory[0].stock_quantity, 4);
});

test("refund approval rolls back order, inventory, payment, and refund together on database failure", async () => {
  const pool = createTransactionalMockPool();
  const e3 = createE3(pool);
  const placed = await e3.beginOrderPlacement({
    customerId: 14,
    items: [{ productId: 1, quantity: 1 }],
    regionId: 4,
    requestId: "refund-approval-rollback",
    paymentMethod: "SIMULATED_UPI",
  });
  const requested = await e3.requestRefund(placed.order.order_id, { customerId: 14 });

  pool.setInjectFailure((query) => {
    if (query.startsWith("UPDATE payments SET status = 'REFUNDED'")) {
      throw new Error("simulated database write failure");
    }
  });
  await assert.rejects(() => e3.approveRefundRequest(requested.refund.refund_id, { actorId: 99 }));
  pool.setInjectFailure(null);

  const state = pool.getState();
  assert.equal(state.orders[0].status, "CONFIRMED");
  assert.equal(state.inventory[0].stock_quantity, 4);
  assert.equal(state.payments[0].status, "PAID");
  assert.equal(state.refunds[0].status, "PENDING");
  assert.equal(state.inventoryTransactions.some((tx) => tx.tx_type === "RESTORE"), false);
});

test("cancelling a FAILED payment order is blocked with ConflictError", async () => {
  const pool = createTransactionalMockPool();
  const e3 = createE3(pool);

  await assert.rejects(
    () =>
      e3.beginOrderPlacement({
        customerId: 15,
        items: [{ productId: 1, quantity: 1 }],
        regionId: 4,
        tier: "REGULAR",
        requestId: "fail-cancel-block-1",
        simulatePaymentFailure: true,
      }),
    errors.PaymentError
  );

  const failedOrder = pool.getState().orders[0];
  assert.equal(failedOrder.status, "FAILED");
  await assert.rejects(
    () => e3.cancelOrder(failedOrder.order_id, "Invalid cancel attempt"),
    errors.ConflictError
  );
  assert.equal(pool.getState().orders[0].status, "FAILED");
});
