"use strict";

const { runInTransaction } = require("./transactionManager");
const { InventoryRepository } = require("./inventoryRepository");
const { StockReservationManager } = require("./stockReservation");
const { PaymentService } = require("./paymentService");
const { RefundService } = require("./refundService");
const {
  ValidationError,
  NotFoundError,
  InsufficientStockError,
  DuplicateTransactionError,
  ConflictError,
  PaymentError,
} = require("./errors");

const TIERS = new Set(["PLUS", "REGULAR"]);

/**
 * Validate order-line input, combine repeated products, and sort the result.
 * Normalizing here gives later stock checks and repository calls one consistent
 * representation, while rejecting missing, non-integer, or non-positive values.
 */
function normalizeOrderItems(items) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new ValidationError("Order must contain at least one product item.");
  }
  const merged = new Map();
  for (const item of items) {
    const productId = Number(item?.productId ?? item?.product_id);
    const quantity = Number(item?.quantity);
    if (!Number.isInteger(productId) || productId <= 0 || !Number.isInteger(quantity) || quantity <= 0) {
      throw new ValidationError("Each order item requires valid positive integer product_id and quantity.");
    }
    merged.set(productId, (merged.get(productId) || 0) + quantity);
  }
  return [...merged.entries()]
    .map(([productId, quantity]) => ({ productId, quantity }))
    .sort((a, b) => a.productId - b.productId);
}

/**
 * E3 Central Inventory & Transaction Manager.
 * Controls stock validation, row-level locking (SELECT ... FOR UPDATE),
 * atomic deductions, warehouse stock reservations, releases, cancellations,
 * simulated payments, idempotent refunds, and audit logs.
 */
class InventoryService {
  /**
   * Keep the database pool and the collaborating services in one place.
   * Dependencies can be supplied by the caller; otherwise this service builds
   * the repository and the reservation, payment, and refund helpers it uses.
   */
  constructor(pool, deps = {}) {
    this.pool = pool;
    this.repo = deps.repo || new InventoryRepository(pool);
    this.reservations = deps.reservations || new StockReservationManager(this.repo);
    this.payments = deps.payments || new PaymentService();
    this.refunds = deps.refunds || new RefundService();
  }

  /**
   * Read-only validation check for product availability.
   */
  async validateAvailability(rawItems) {
    const items = normalizeOrderItems(rawItems);
    const ids = items.map((i) => i.productId);
    // This check is informational: it reads current product and stock data but
    // does not lock rows or reserve stock. Placement validates again in a transaction.
    const res = await this.pool.query(
      `SELECT p.product_id, p.product_name, p.price, p.is_active, i.stock_quantity
       FROM products p
       JOIN inventory i ON i.product_id = p.product_id
       WHERE p.product_id = ANY($1::int[])`,
      [ids]
    );
    const byId = new Map(res.rows.map((r) => [Number(r.product_id), r]));
    const issues = [];

    for (const it of items) {
      const row = byId.get(it.productId);
      if (!row || row.is_active === false) {
        issues.push({ productId: it.productId, reason: "NOT_FOUND", requested: it.quantity, available: 0 });
      } else if (Number(row.stock_quantity) < it.quantity) {
        issues.push({
          productId: it.productId,
          productName: row.product_name,
          reason: "INSUFFICIENT_STOCK",
          requested: it.quantity,
          available: Number(row.stock_quantity),
        });
      }
    }

    // Return one result per normalized item, with reasons for unavailable lines
    // and price/name data where the product was found.
    return {
      ok: issues.length === 0,
      items: items.map((it) => ({
        ...it,
        unitPrice: byId.get(it.productId) ? Number(byId.get(it.productId).price) : 0,
        productName: byId.get(it.productId)?.product_name || null,
      })),
      issues,
    };
  }

  async requestRefund(orderId, { customerId, reason = "Customer requested a simulated refund" } = {}) {
    const id = Number(orderId);
    const cid = Number(customerId);
    if (!Number.isInteger(id) || id <= 0 || !Number.isInteger(cid) || cid <= 0) {
      throw new ValidationError("Valid order and customer IDs are required to request a refund.");
    }

    // Lock and check the order in a transaction so eligibility and the refund
    // request are based on a consistent order state.
    return runInTransaction(this.pool, async (client) => {
      const order = await this.repo.lockOrderForUpdate(client, id);
      if (!order) throw new NotFoundError(`Order #${id} not found.`);
      if (Number(order.customer_id) !== cid) {
        throw new ConflictError("You can only request a refund for your own order.");
      }
      const orderStatus = String(order.status).toUpperCase();
      if (["CANCELLED", "FAILED", "PACKED", "SHIPPED"].includes(orderStatus)) {
        throw new ConflictError(`Order #${id} is not eligible for a refund request in status ${order.status}.`);
      }

      let requestedAmount = null;
      if (orderStatus === "DELIVERED") {
        const retRes = await client.query(
          `SELECT return_id, refund_amount, status
           FROM returns
           WHERE order_id = $1 AND status IN ('APPROVED', 'COMPLETED')
           ORDER BY return_id DESC
           LIMIT 1`,
          [id]
        );
        if (retRes.rowCount === 0) {
          throw new ConflictError("For delivered orders, please submit and verify a Return Product request before requesting a refund.");
        }
        requestedAmount = Number(retRes.rows[0].refund_amount);
      } else {
        const shipments = await client.query(
          `SELECT shipment_id, status FROM shipment
           WHERE order_id = $1 AND status NOT IN ('FAILED', 'CANCELLED') FOR UPDATE`,
          [id]
        );
        if (shipments.rows.some((shipment) => ["PACKED", "SHIPPED"].includes(shipment.status))) {
          throw new ConflictError("A refund cannot be requested after warehouse packing or shipping has started.");
        }
      }

      const result = await this.refunds.requestRefund(client, {
        orderId: id,
        reason: String(reason || "Customer requested a simulated refund").slice(0, 200),
        amount: requestedAmount,
      });
      if (result.requested) {
        await this.repo.logActivity(client, {
          engine: "E3",
          action: "REFUND_REQUESTED",
          entityType: "ORDER",
          entityId: id,
          actorId: cid,
          message: `Customer requested a simulated refund for Order #${id}`,
          metadata: { refundId: result.refund.refund_id, amount: Number(result.refund.amount) },
        });
      }
      return result;
    });
  }

  async approveRefundRequest(refundId, { actorId = null } = {}) {
    const id = Number(refundId);
    if (!Number.isInteger(id) || id <= 0) throw new ValidationError("Valid refund ID is required.");

    // Approval locks the related order and refund, then either processes the
    // delivered-order refund or delegates cancellation and its refund together.
    return runInTransaction(this.pool, async (client) => {
      // Resolve the order first, then lock order and refund in the same order used
      // by cancellation/rejection. This prevents an approval/rejection race.
      const target = await client.query(
        `SELECT order_id FROM refunds WHERE refund_id = $1`,
        [id]
      );
      if (target.rows.length === 0) throw new NotFoundError(`Refund #${id} not found.`);
      const orderId = Number(target.rows[0].order_id);
      const order = await this.repo.lockOrderForUpdate(client, orderId);
      if (!order) throw new NotFoundError(`Order #${orderId} not found.`);

      const locked = await client.query(
        `SELECT refund_id, payment_id, order_id, amount, reason, status, refund_ref, created_at
         FROM refunds WHERE refund_id = $1 FOR UPDATE`,
        [id]
      );
      const refund = locked.rows[0];
      if (!refund) throw new NotFoundError(`Refund #${id} not found.`);
      if (refund.status === "COMPLETED") {
        return { ok: true, alreadyProcessed: true, refund, order };
      }
      if (refund.status !== "PENDING") {
        throw new ConflictError(`Only PENDING refund requests can be approved (current status: ${refund.status}).`);
      }

      if (String(order.status).toUpperCase() === "DELIVERED") {
        const refundResult = await this.refunds.processRefund(client, {
          orderId,
          reason: refund.reason || "Refund request approved by staff",
          amount: refund.amount,
        });
        if (!refundResult.refund || refundResult.refund.status !== "COMPLETED") {
          throw new ConflictError("The refund could not be completed for this delivered order.");
        }
        await client.query(
          `UPDATE returns SET refund_id = $2, updated_at = CURRENT_TIMESTAMP WHERE order_id = $1 AND status IN ('APPROVED', 'COMPLETED')`,
          [orderId, refundResult.refund.refund_id]
        );
        await this.repo.logActivity(client, {
          engine: "E3",
          action: "REFUND_COMPLETED",
          entityType: "ORDER",
          entityId: orderId,
          actorId,
          message: `Completed refund #${refundResult.refund.refund_id} for delivered Order #${orderId}`,
          metadata: { refundId: refundResult.refund.refund_id, amount: Number(refundResult.refund.amount) },
        });
        return { ok: true, alreadyProcessed: false, order, refund: refundResult.refund };
      }

      const result = await this.cancelOrder(
        orderId,
        "Refund request approved by staff",
        { actorId, throwOnBlocked: true, transactionClient: client, preloadedOrder: order }
      );
      if (!result.refund || result.refund.status !== "COMPLETED") {
        throw new ConflictError("The order could not be cancelled with a completed refund.");
      }
      return { ...result, alreadyProcessed: false };
    });
  }

  async rejectRefundRequest(refundId, { actorId = null, reason = "Refund request rejected by staff" } = {}) {
    const id = Number(refundId);
    if (!Number.isInteger(id) || id <= 0) throw new ValidationError("Valid refund ID is required.");
    // Keep rejection and its audit entry atomic with the related order lock.
    return runInTransaction(this.pool, async (client) => {
      const target = await client.query(
        `SELECT order_id FROM refunds WHERE refund_id = $1`,
        [id]
      );
      if (target.rows.length === 0) throw new NotFoundError(`Refund #${id} not found.`);
      // Match approval's order-then-refund lock order so staff decisions cannot race.
      await this.repo.lockOrderForUpdate(client, Number(target.rows[0].order_id));
      const refund = await this.refunds.rejectRequest(client, id, String(reason).slice(0, 200));
      await this.repo.logActivity(client, {
        engine: "E3",
        action: "REFUND_REQUEST_REJECTED",
        entityType: "ORDER",
        entityId: refund.order_id,
        actorId,
        severity: "WARN",
        message: `Refund request #${id} rejected for Order #${refund.order_id}`,
        metadata: { refundId: id, reason },
      });
      return refund;
    });
  }

  /**
   * Step 1 of Order Placement (Transaction-safe with SELECT ... FOR UPDATE):
   * - Detects duplicate requestId inside PostgreSQL (multi-instance safe)
   * - Locks inventory rows in deterministic product_id order
   * - Validates stock availability & prevents negative inventory
   * - Atomically deducts inventory.stock_quantity and marks pending reserve
   * - Creates order + order_details + simulated payment + inventory_transactions + activity_logs
   */
  async beginOrderPlacement({
    customerId,
    items: rawItems,
    regionId = 4,
    tier = "REGULAR",
    requestId = null,
    paymentMethod = "SIMULATED_UPI",
    simulatePaymentFailure = false,
  }) {
    const cid = Number(customerId);
    const rid = Number(regionId);
    if (!Number.isInteger(cid) || cid <= 0) {
      throw new ValidationError("Valid customer_id is required.");
    }
    if (!Number.isInteger(rid) || rid <= 0) {
      throw new ValidationError("Valid region_id is required.");
    }
    if (!TIERS.has(tier)) {
      throw new ValidationError("tier must be PLUS or REGULAR.");
    }

    const items = normalizeOrderItems(rawItems);
    const productIds = items.map((i) => i.productId);

    // All database changes for a successful placement share this transaction:
    // failure at a later step rolls back the earlier order, payment, or stock work.
    const result = await runInTransaction(this.pool, async (client) => {
      if (requestId) {
        const dup = await this.repo.findOrderByRequestId(client, requestId);
        if (dup) {
          throw new DuplicateTransactionError(`Duplicate order request (${requestId}) already processed as Order #${dup.order_id}.`);
        }
      }

      // The repository locks inventory rows in a stable order. This prevents
      // competing placements from validating and deducting the same stock at once.
      const lockedRows = await this.repo.lockProductsAndInventory(client, productIds);
      const productMap = new Map(lockedRows.map((r) => [Number(r.product_id), r]));

      let totalAmount = 0;
      let totalQuantity = 0;

      for (const it of items) {
        const prod = productMap.get(it.productId);
        if (!prod || prod.is_active === false) {
          throw new NotFoundError(`Product #${it.productId} not found.`);
        }
        const avail = Number(prod.stock_quantity);
        if (avail < it.quantity) {
          throw new InsufficientStockError(
            `Sorry, not enough stock for ${prod.product_name} (requested ${it.quantity}, available ${avail}).`,
            { productId: it.productId, requested: it.quantity, available: avail }
          );
        }
        totalAmount += Number(prod.price) * it.quantity;
        totalQuantity += it.quantity;
      }

      // Persist the order and its line details before payment and inventory work;
      // transaction rollback keeps these records from being left partially applied.
      const primary = items[0];
      const order = await this.repo.createOrder(client, {
        customerId: cid,
        primaryProductId: primary.productId,
        totalQuantity,
        totalAmount: Math.round(totalAmount * 100) / 100,
        orderType: tier,
        regionId: rid,
        requestId,
      });

      const detailEntries = items.map((it) => ({
        productId: it.productId,
        quantity: it.quantity,
        unitPrice: Number(productMap.get(it.productId).price),
      }));
      await this.repo.insertOrderDetailsBatch(client, order.order_id, detailEntries);

      const { payment } = await this.payments.recordPayment(client, {
        orderId: order.order_id,
        customerId: cid,
        amount: order.total_amount,
        paymentMethod,
        idempotencyKey: requestId ? `pay:${requestId}` : `pay:order:${order.order_id}`,
        simulateFailure: simulatePaymentFailure,
      });

      if (payment.status === "FAILED") {
        // A declined simulated payment is recorded as a failed order. The method
        // returns from the transaction, then reports that result as PaymentError.
        await client.query(
          "UPDATE orders SET status = 'FAILED', updated_at = CURRENT_TIMESTAMP WHERE order_id = $1",
          [order.order_id]
        );
        order.status = "FAILED";
        await this.repo.logActivity(client, {
          engine: "E3",
          action: "PAYMENT_FAILED",
          entityType: "ORDER",
          entityId: order.order_id,
          actorId: cid,
          severity: "WARN",
          message: `Simulated payment declined for Order #${order.order_id}`,
          metadata: { paymentId: payment.payment_id, transactionRef: payment.transaction_ref, amount: Number(order.total_amount) },
        });
        return { order, items, payment, paymentFailed: true };
      }

      // The repository also conditions each deduction on sufficient stock. The
      // row-count check detects a concurrent change or incomplete deduction.
      const deductedRows = await this.repo.deductInventoryBatch(client, items);
      if (deductedRows.length !== items.length) {
        const deductedSet = new Set(deductedRows.map((r) => Number(r.product_id)));
        const failedItem = items.find((it) => !deductedSet.has(it.productId));
        const failedName = failedItem ? productMap.get(failedItem.productId)?.product_name : "product";
        throw new InsufficientStockError(`Concurrent stock conflict for ${failedName}.`);
      }

      const updatedByPid = new Map(deductedRows.map((r) => [Number(r.product_id), r]));
      const txEntries = items.map((it) => {
        const prod = productMap.get(it.productId);
        const updatedInv = updatedByPid.get(it.productId);
        return {
          orderId: order.order_id,
          productId: it.productId,
          warehouseId: null,
          txType: "RESERVE",
          quantityChange: -it.quantity,
          previousStock: Number(prod.stock_quantity),
          newStock: Number(updatedInv.stock_quantity),
          idempotencyKey: `reserve:o${order.order_id}:p${it.productId}`,
          actorId: cid,
          note: `Order #${order.order_id} validated and reserved ${it.quantity} unit(s)`,
        };
      });
      // Keep an audit record for each reservation alongside the stock change.
      await this.repo.recordInventoryTransactionsBatch(client, txEntries);

      await this.repo.createLowStockAlertsBatch(
        client,
        items.map((it) => {
          const prod = productMap.get(it.productId);
          const updatedInv = updatedByPid.get(it.productId);
          return {
            productId: it.productId,
            productName: prod.product_name,
            stockQuantity: updatedInv.stock_quantity,
            threshold: updatedInv.low_stock_threshold,
          };
        })
      );

      await this.repo.logActivity(client, {
        engine: "E3",
        action: "ORDER_STOCK_VALIDATED",
        entityType: "ORDER",
        entityId: order.order_id,
        actorId: cid,
        message: `Validated stock & recorded simulated payment (${payment.transaction_ref}) for Order #${order.order_id}`,
        metadata: { tier, regionId: rid, itemCount: items.length, totalQuantity, totalAmount: Number(order.total_amount) },
      });

      return {
        order,
        items,
        payment,
      };
    });

    if (result.paymentFailed) {
      throw new PaymentError("Simulated payment authorization declined.", {
        order: result.order,
        payment: result.payment,
      });
    }
    return result;
  }

  /**
   * E2 -> E3 integration contract: reserve warehouse stock for a chosen plan.
   */
  async reserve(orderId, plan) {
    try {
      // Reservation helper performs the warehouse plan operation on the same
      // transaction client; activity logging commits or rolls back with it.
      return await runInTransaction(this.pool, async (client) => {
        const res = await this.reservations.reservePlan(client, Number(orderId), plan);
        if (!res.ok) {
          return res;
        }
        await this.repo.logActivity(client, {
          engine: "E3",
          action: "WAREHOUSE_STOCK_RESERVED",
          entityType: "ORDER",
          entityId: orderId,
          message: `Reserved warehouse stock for Order #${orderId} (round ${plan.round || 1}, plan rank ${plan.rank || 1})`,
          metadata: { round: plan.round || 1, rank: plan.rank || 1, idempotent: res.idempotent },
        });
        return res;
      });
    } catch (err) {
      // This integration method reports operational failures using its result shape.
      console.error("E3 reserve error:", err.message);
      return { ok: false, error: err.message };
    }
  }

  /**
   * E2 -> E3 integration contract: release warehouse stock of a failed/reallocated plan.
   */
  async release(orderId, plan) {
    try {
      // Releasing warehouse reservations and recording a release event are atomic.
      return await runInTransaction(this.pool, async (client) => {
        const res = await this.reservations.releasePlan(client, Number(orderId), plan);
        if (res.releasedCount > 0) {
          await this.repo.logActivity(client, {
            engine: "E3",
            action: "WAREHOUSE_STOCK_RELEASED",
            entityType: "ORDER",
            entityId: orderId,
            severity: "WARN",
            message: `Released ${res.releasedCount} warehouse reservation(s) for Order #${orderId} during failover`,
            metadata: { round: plan.round || 1, rank: plan.rank || 1 },
          });
        }
        return res;
      });
    } catch (err) {
      // Preserve the E2 integration contract by returning the failure as data.
      console.error("E3 release error:", err.message);
      return { ok: false, error: err.message };
    }
  }

  /**
   * Confirm active reservations when a warehouse shipment moves to SHIPPED.
   */
  async confirmShipmentReservation(orderId, warehouseId, { actorId = null } = {}) {
    const oid = Number(orderId);
    const wid = Number(warehouseId);
    if (!Number.isInteger(oid) || oid <= 0 || !Number.isInteger(wid) || wid <= 0) {
      throw new ValidationError("Valid orderId and warehouseId are required.");
    }
    // Confirm reservation state and its activity record together.
    return runInTransaction(this.pool, async (client) => {
      const res = await this.reservations.confirmByOrderAndWarehouse(client, oid, wid);
      if (res.confirmedCount > 0) {
        await this.repo.logActivity(client, {
          engine: "E3",
          action: "WAREHOUSE_RESERVATION_CONFIRMED",
          entityType: "ORDER",
          entityId: oid,
          actorId,
          message: `Confirmed ${res.confirmedCount} reservation(s) at warehouse #${wid} for shipped Order #${oid}`,
          metadata: { warehouseId: wid, confirmedCount: res.confirmedCount },
        });
      }
      return res;
    });
  }

  /**
   * Cancel an order idempotently:
   * - Locks order row FOR UPDATE
   * - Prevents duplicate cancellations, duplicate stock restorations, and duplicate refunds
   * - Releases any active warehouse reservations
   * - Restores central inventory ONLY if a deduction/reservation occurred and wasn't already restored
   * - Marks active shipments CANCELLED & adjusts E2 warehouse workload
   * - Processes idempotent refund if payment was PAID
   */
  async cancelOrder(orderId, reason = "Cancelled", { actorId = null, throwOnBlocked = false, transactionClient = null, preloadedOrder = null } = {}) {
    const id = Number(orderId);
    if (!Number.isInteger(id) || id <= 0) {
      throw new ValidationError("Valid orderId is required.");
    }

    try {
      // Reuse a caller's transaction when supplied (for example refund approval);
      // otherwise the cancellation work runs in its own transaction.
      const cancelWithinTransaction = async (client) => {
        const order = preloadedOrder || (await this.repo.lockOrderForUpdate(client, id));
        if (!order) {
          throw new NotFoundError(`Order #${id} not found.`);
        }

        if (order.status === "CANCELLED") {
          const existingPay = await this.payments.getByOrderId(client, id);
          return { ok: true, alreadyCancelled: true, order, payment: existingPay };
        }

        if (order.status === "FAILED") {
          throw new ConflictError("Cannot cancel an order whose payment failed.");
        }

        if (order.status === "SHIPPED" || order.status === "DELIVERED") {
          throw new ConflictError(`Cannot cancel an order that has already ${order.status.toLowerCase()}.`);
        }

        // Check if any non-failed shipment is already PACKED or SHIPPED
        const shipRes = await client.query(
          `SELECT shipment_id, warehouse_id, status
           FROM shipment
           WHERE order_id = $1 AND status NOT IN ('FAILED', 'CANCELLED')
           FOR UPDATE`,
          [id]
        );
        const lockedShipments = shipRes.rows.filter((s) => s.status === "PACKED" || s.status === "SHIPPED");
        if (lockedShipments.length > 0 && throwOnBlocked) {
          throw new ConflictError("Cannot cancel order after warehouse packing or shipping has started.");
        }

        await client.query(
          `UPDATE orders
           SET status = 'CANCELLED',
               cancellation_reason = $2,
               updated_at = CURRENT_TIMESTAMP
           WHERE order_id = $1`,
          [id, reason]
        );

        // Batch-cancel active shipments and release their E2 pending workload counts
        if (shipRes.rows.length > 0) {
          const shipmentIds = shipRes.rows.map((s) => Number(s.shipment_id));
          await client.query(
            `UPDATE shipment SET status = 'CANCELLED' WHERE shipment_id = ANY($1::int[])`,
            [shipmentIds]
          );
          const whCounts = new Map();
          for (const s of shipRes.rows) {
            const wid = Number(s.warehouse_id);
            whCounts.set(wid, (whCounts.get(wid) || 0) + 1);
          }
          const whIds = [...whCounts.keys()];
          const whDeltas = whIds.map((wid) => whCounts.get(wid));
          await client.query(
            `UPDATE e2_workload ew
             SET pending_orders = GREATEST(ew.pending_orders - u.dec_count, 0)
             FROM UNNEST($1::int[], $2::int[]) AS u(warehouse_id, dec_count)
             WHERE ew.warehouse_id = u.warehouse_id`,
            [whIds, whDeltas]
          );
        }

        await client.query(
          `UPDATE order_allocation
           SET status = 'FAILED'
           WHERE order_id = $1 AND status IN ('PLANNED', 'RESERVED', 'ACTIVE')`,
          [id]
        );

        // 1. Restore any still-active warehouse reservations
        const whRestored = await this.reservations.restoreAllActiveForOrder(client, id);

        // 2. Restore central inventory ONLY if deducted/reserved and not already restored
        const details = await this.repo.getOrderDetails(client, id);
        const lineItems =
          details.length > 0
            ? details
            : order.product_id && order.quantity
              ? [{ product_id: order.product_id, quantity: order.quantity }]
              : [];

        const productIds = lineItems.map((d) => Number(d.product_id));
        const invRows = productIds.length ? await this.repo.lockProductsAndInventory(client, productIds) : [];
        const invMap = new Map(invRows.map((r) => [Number(r.product_id), r]));

        let invRestoredCount = 0;
        const hadPreReserve = await this.repo.hasOrderReserveTransaction(client, id);

        if (lineItems.length > 0 && (hadPreReserve || whRestored > 0)) {
          const restoreKeys = lineItems.map((it) => `inv_restore:o${id}:p${Number(it.product_id)}`);
          const existingKeys = await this.repo.findExistingIdempotencyKeys(client, restoreKeys);
          const toRestore = lineItems
            .map((it) => ({
              productId: Number(it.product_id),
              quantity: Number(it.quantity),
              key: `inv_restore:o${id}:p${Number(it.product_id)}`,
            }))
            .filter((it) => !existingKeys.has(it.key));

          if (toRestore.length > 0) {
            const restoredInvRows = await this.repo.restoreInventoryBatch(client, toRestore);
            const restoredMap = new Map(restoredInvRows.map((r) => [Number(r.product_id), r]));
            const txEntries = toRestore.map((it) => {
              const currentInv = invMap.get(it.productId);
              const prevStock = currentInv ? Number(currentInv.stock_quantity) : 0;
              const updated = restoredMap.get(it.productId);
              return {
                orderId: id,
                productId: it.productId,
                warehouseId: null,
                txType: "RESTORE",
                quantityChange: it.quantity,
                previousStock: prevStock,
                newStock: updated ? Number(updated.stock_quantity) : prevStock + it.quantity,
                idempotencyKey: it.key,
                actorId,
                note: `Restored ${it.quantity} unit(s) on cancellation of Order #${id} (${reason})`,
              };
            });
            await this.repo.recordInventoryTransactionsBatch(client, txEntries);
            invRestoredCount = toRestore.length;
          }
        }

        // 3. Process idempotent refund
        const refundResult = await this.refunds.processRefund(client, { orderId: id, reason });

        await this.repo.logActivity(client, {
          engine: "E3",
          action: "ORDER_CANCELLED_AND_RESTORED",
          entityType: "ORDER",
          entityId: id,
          actorId,
          severity: "WARN",
          message: `Order #${id} cancelled (${reason}). Restored ${invRestoredCount} inventory line(s) and ${whRestored} warehouse reservation(s).`,
          metadata: { reason, refunded: refundResult.refunded, alreadyRefunded: Boolean(refundResult.alreadyRefunded) },
        });

        return {
          ok: true,
          alreadyCancelled: false,
          orderId: id,
          status: "CANCELLED",
          warehouseReservationsRestored: whRestored,
          inventoryLinesRestored: invRestoredCount,
          refund: refundResult.refund,
        };
      };
      return transactionClient
        ? await cancelWithinTransaction(transactionClient)
        : await runInTransaction(this.pool, cancelWithinTransaction);
    } catch (err) {
      // Validation, missing-order, and conflict errors remain exceptions. Other
      // operational errors are logged and returned unless the caller requested
      // blocked cancellation errors to be thrown.
      if (throwOnBlocked || err instanceof NotFoundError || err instanceof ConflictError || err instanceof ValidationError) {
        throw err;
      }
      console.error("E3 cancelOrder error:", err.message);
      return { ok: false, error: err.message };
    }
  }

  /**
   * Staff/Admin stock adjustment or restock on a specific warehouse, keeping central inventory synchronized.
   */
  async adjustWarehouseStock({ productId, warehouseId, quantityDelta, actorId = null, note = "Manual stock adjustment", txType = null }) {
    const pid = Number(productId);
    const wid = Number(warehouseId);
    const delta = Number(quantityDelta);

    if (!Number.isInteger(pid) || pid <= 0) throw new ValidationError("Valid productId is required.");
    if (!Number.isInteger(wid) || wid <= 0) throw new ValidationError("Valid warehouseId is required.");
    if (!Number.isInteger(delta) || delta === 0) throw new ValidationError("Non-zero integer quantityDelta is required.");

    const resolvedType = txType || (delta > 0 ? "RESTOCK" : "ADJUSTMENT");

    // Lock product and warehouse stock, apply the adjustment, then recalculate
    // central inventory from warehouse totals in the same transaction.
    return runInTransaction(this.pool, async (client) => {
      const prodRows = await this.repo.lockProductsAndInventory(client, [pid]);
      if (prodRows.length === 0) throw new NotFoundError(`Product #${pid} not found.`);
      const prod = prodRows[0];

      const whRes = await client.query(`SELECT warehouse_id, name FROM warehouse WHERE warehouse_id = $1`, [wid]);
      if (whRes.rowCount === 0) throw new NotFoundError(`Warehouse #${wid} not found.`);

      const wsRows = await this.repo.lockWarehouseStockPairs(client, [{ warehouseId: wid, productId: pid }]);
      const prevWh = wsRows.length > 0 ? Number(wsRows[0].quantity_available) : 0;
      const nextWh = prevWh + delta;
      if (nextWh < 0) {
        throw new InsufficientStockError(`Warehouse stock cannot become negative (current ${prevWh}, delta ${delta}).`);
      }

      await client.query(
        `INSERT INTO warehouse_stock (warehouse_id, product_id, quantity_available, reserved_quantity)
         VALUES ($1, $2, $3, 0)
         ON CONFLICT (warehouse_id, product_id)
         DO UPDATE SET quantity_available = $3, updated_at = CURRENT_TIMESTAMP`,
        [wid, pid, nextWh]
      );

      const synced = await this.repo.syncInventoryFromWarehouseTotals(client, pid);

      await this.repo.recordInventoryTransaction(client, {
        orderId: null,
        productId: pid,
        warehouseId: wid,
        txType: resolvedType,
        quantityChange: delta,
        previousStock: prevWh,
        newStock: nextWh,
        actorId,
        note: `${note} (${whRes.rows[0].name})`,
      });

      if (synced && Number(synced.stock_quantity) > Number(synced.low_stock_threshold)) {
        await this.repo.resolveLowStockAlerts(client, pid, actorId);
      } else if (synced) {
        await this.repo.createLowStockAlertIfNeeded(client, {
          productId: pid,
          productName: prod.product_name,
          stockQuantity: synced.stock_quantity,
          threshold: synced.low_stock_threshold,
        });
      }

      await this.repo.logActivity(client, {
        engine: "E3",
        action: resolvedType,
        entityType: "PRODUCT",
        entityId: pid,
        actorId,
        message: `${resolvedType}: ${delta > 0 ? "+" : ""}${delta} unit(s) for ${prod.product_name} at ${whRes.rows[0].name}`,
        metadata: { productId: pid, warehouseId: wid, previousWhStock: prevWh, newWhStock: nextWh, totalStock: synced?.stock_quantity },
      });

      return {
        productId: pid,
        warehouseId: wid,
        previousWarehouseStock: prevWh,
        newWarehouseStock: nextWh,
        inventory: synced,
      };
    });
  }

  async getInventoryOverview(productId = null) {
    const params = [];
    let where = "";
    if (productId != null) {
      params.push(Number(productId));
      where = "WHERE p.product_id = $1";
    }
    // This read combines central totals with per-warehouse stock and exposes
    // whether the central available-stock total matches the warehouse sum.
    const prodRes = await this.pool.query(
      `SELECT
          p.product_id,
          p.sku,
          p.product_name,
          p.category,
          p.price,
          p.is_active,
          i.stock_quantity,
          i.reserved_quantity,
          i.low_stock_threshold,
          i.updated_at,
          COALESCE(SUM(ws.quantity_available), 0)::INT AS warehouse_stock_total,
          (i.stock_quantity = COALESCE(SUM(ws.quantity_available), 0)) AS is_consistent,
          COALESCE(
            json_agg(
              json_build_object(
                'warehouse_id', w.warehouse_id,
                'warehouse_name', w.name,
                'region_id', w.region_id,
                'quantity_available', COALESCE(ws.quantity_available, 0),
                'reserved_quantity', COALESCE(ws.reserved_quantity, 0)
              ) ORDER BY w.warehouse_id
            ) FILTER (WHERE w.warehouse_id IS NOT NULL),
            '[]'::json
          ) AS warehouses
       FROM products p
       JOIN inventory i ON i.product_id = p.product_id
       LEFT JOIN warehouse_stock ws ON ws.product_id = p.product_id
       LEFT JOIN warehouse w ON w.warehouse_id = ws.warehouse_id
       ${where}
       GROUP BY p.product_id, i.stock_quantity, i.reserved_quantity, i.low_stock_threshold, i.updated_at
       ORDER BY p.product_id ASC`,
      params
    );
    return prodRes.rows;
  }

  async getProductInventory(productId) {
    const pid = Number(productId);
    if (!Number.isInteger(pid) || pid <= 0) throw new ValidationError("Valid productId is required.");
    const rows = await this.getInventoryOverview(pid);
    if (rows.length === 0) throw new NotFoundError(`Inventory for product #${pid} not found.`);
    return rows[0];
  }

  async getTransactions({ productId = null, orderId = null, txType = null, limit = 100, offset = 0 } = {}) {
    // Optional filters are parameterized, and page bounds are normalized before
    // the repository-style read is sent to PostgreSQL.
    const conditions = [];
    const params = [];
    if (productId) {
      params.push(Number(productId));
      conditions.push(`t.product_id = $${params.length}`);
    }
    if (orderId) {
      params.push(Number(orderId));
      conditions.push(`t.order_id = $${params.length}`);
    }
    if (txType) {
      params.push(String(txType).trim().toUpperCase());
      conditions.push(`t.tx_type = $${params.length}`);
    }
    params.push(Math.min(Math.max(Number(limit) || 100, 1), 500));
    const limitIdx = params.length;
    params.push(Math.max(Number(offset) || 0, 0));
    const offsetIdx = params.length;
    const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
    const r = await this.pool.query(
      `SELECT t.tx_id, t.order_id, t.product_id, p.product_name, t.warehouse_id, w.name AS warehouse_name,
              t.tx_type, t.quantity_change, t.previous_stock, t.new_stock, t.note, t.created_at
       FROM inventory_transactions t
       LEFT JOIN products p ON p.product_id = t.product_id
       LEFT JOIN warehouse w ON w.warehouse_id = t.warehouse_id
       ${where}
       ORDER BY t.tx_id DESC
       LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
      params
    );
    return r.rows;
  }

  async getReservations({ orderId = null, status = null, limit = 100, offset = 0 } = {}) {
    // Return reservation history with optional order/status filters and bounded paging.
    const conditions = [];
    const params = [];
    if (orderId) {
      params.push(Number(orderId));
      conditions.push(`sr.order_id = $${params.length}`);
    }
    if (status) {
      params.push(String(status).toUpperCase());
      conditions.push(`sr.status = $${params.length}`);
    }
    params.push(Math.min(Math.max(Number(limit) || 100, 1), 500));
    const limitIdx = params.length;
    params.push(Math.max(Number(offset) || 0, 0));
    const offsetIdx = params.length;
    const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
    const r = await this.pool.query(
      `SELECT sr.reservation_id, sr.order_id, sr.warehouse_id, w.name AS warehouse_name,
              sr.product_id, p.product_name, sr.round_no, sr.plan_rank, sr.quantity, sr.status, sr.created_at, sr.updated_at
       FROM stock_reservations sr
       LEFT JOIN warehouse w ON w.warehouse_id = sr.warehouse_id
       LEFT JOIN products p ON p.product_id = sr.product_id
       ${where}
       ORDER BY sr.reservation_id DESC
       LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
      params
    );
    return r.rows;
  }

  async getAlerts({ includeResolved = false } = {}) {
    // By default only unresolved alerts are shown; callers may request both states.
    const where = includeResolved ? "" : "WHERE a.is_resolved = FALSE";
    const r = await this.pool.query(
      `SELECT a.alert_id, a.alert_type, a.severity, a.product_id, p.product_name,
              a.warehouse_id, w.name AS warehouse_name, a.order_id, a.message,
              a.is_resolved, a.resolved_at, a.created_at
       FROM admin_alerts a
       LEFT JOIN products p ON p.product_id = a.product_id
       LEFT JOIN warehouse w ON w.warehouse_id = a.warehouse_id
       ${where}
       ORDER BY a.is_resolved ASC, a.alert_id DESC
       LIMIT 100`
    );
    return r.rows;
  }

  async resolveAlert(alertId, actorId = null) {
    const id = Number(alertId);
    if (!Number.isInteger(id) || id <= 0) throw new ValidationError("Valid alertId is required.");
    const r = await this.pool.query(
      `UPDATE admin_alerts
       SET is_resolved = TRUE, resolved_by = $2, resolved_at = CURRENT_TIMESTAMP
       WHERE alert_id = $1
       RETURNING *`,
      [id, actorId]
    );
    if (r.rowCount === 0) throw new NotFoundError(`Alert #${id} not found.`);
    return r.rows[0];
  }
}

module.exports = { InventoryService, normalizeOrderItems };
