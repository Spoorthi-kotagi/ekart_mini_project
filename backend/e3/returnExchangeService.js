
"use strict";

// Import Node.js crypto utilities to generate unique references for return and exchange requests.
const crypto = require("crypto");

// Import the transaction helper to ensure database operations are committed or rolled back together.
const { runInTransaction } = require("./transactionManager");

// Import custom errors used to report invalid input, missing records, insufficient stock, and conflicts.
const {
  ValidationError,
  NotFoundError,
  InsufficientStockError,
  ConflictError,
} = require("./errors");

// Read the configured return window from environment variables.
// Use the configured value only when it is a finite number greater than or equal to one.
// Convert the value to a whole number; otherwise, use the default return window of seven days.
function getReturnWindowDays() {
  const n = Number(process.env.RETURN_WINDOW_DAYS);
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 7;
}

// Define the service responsible for handling product returns and exchanges.
class ReturnExchangeService {
  // Receive the database pool, inventory repository, payment service, refund service,
  // and an optional order-cancellation function through dependency injection.
  constructor(pool, repo, payments, refunds, cancelOrderFn = null) {
    // Store the database connection pool for database operations.
    this.pool = pool;

    // Store the repository responsible for inventory and order database operations.
    this.repo = repo;

    // Store the payment service used to record payments for replacement orders.
    this.payments = payments;

    // Store the refund service used to process refunds for completed returns.
    this.refunds = refunds;

    // Store the optional cancellation function used when exchange allocation fails.
    this.cancelOrderFn = cancelOrderFn;
  }

  // Return the current configuration used by the return and exchange service.
  getConfig() {
    // Provide the configured number of days allowed for returns and exchanges.
    return { returnWindowDays: getReturnWindowDays() };
  }

  // Build reusable SQL filters for listing return or exchange records.
  // The alias identifies the database table alias used in the query.
  _buildListFilters({ customerId = null, status = null, orderId = null, orderIds = null, limit = 500, offset = 0 }, alias) {
    // Store individual SQL conditions that will be combined into the WHERE clause.
    const conditions = [];

    // Store parameter values separately to prevent SQL injection.
    const params = [];

    // Add a customer filter when a customer ID is supplied.
    if (customerId != null) {
      // Convert the customer ID into a number and add it to the parameter list.
      params.push(Number(customerId));

      // Create a parameterized condition using the supplied table alias.
      conditions.push(`${alias}.customer_id = $${params.length}`);
    }

    // Add a status filter when a status value is supplied.
    if (status) {
      // Trim whitespace, convert the status to uppercase, and store it as a parameter.
      params.push(String(status).trim().toUpperCase());

      // Add the parameterized status condition.
      conditions.push(`${alias}.status = $${params.length}`);
    }

    // Add a single-order filter when an order ID is supplied.
    if (orderId != null) {
      // Convert the order ID to a number and store it as a parameter.
      params.push(Number(orderId));

      // Add the parameterized order ID condition.
      conditions.push(`${alias}.order_id = $${params.length}`);
    }

    // Add a multiple-order filter only when a non-empty array of order IDs is supplied.
    if (Array.isArray(orderIds) && orderIds.length > 0) {
      // Convert every order ID to a number and pass the array as one SQL parameter.
      params.push(orderIds.map(Number));

      // Use PostgreSQL ANY with an integer array to match any supplied order ID.
      conditions.push(`${alias}.order_id = ANY($${params.length}::int[])`);
    }

    // Restrict the requested page size to a minimum of one and a maximum of 500 records.
    const safeLimit = Math.min(Math.max(Number(limit) || 500, 1), 500);

    // Ensure the offset is a non-negative number.
    const safeOffset = Math.max(Number(offset) || 0, 0);

    // Add the page-size value to the parameter list.
    params.push(safeLimit);

    // Record the parameter position used by the SQL LIMIT clause.
    const limitIdx = params.length;

    // Add the pagination offset to the parameter list.
    params.push(safeOffset);

    // Record the parameter position used by the SQL OFFSET clause.
    const offsetIdx = params.length;

    // Combine all filter conditions using AND, or leave the WHERE clause empty.
    const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";

    // Return the generated WHERE clause, parameters, and pagination parameter positions.
    return { where, params, limitIdx, offsetIdx };
  }

  // Validate and prepare a customer's order item before creating a return or exchange request.
  async _prepareCustomerOrderItem(client, { orderId, customerId, requestedProductId, requestedQty, reason, actionLabel }) {
    // Convert the supplied order ID into a number.
    const oid = Number(orderId);

    // Convert the supplied customer ID into a number.
    const cid = Number(customerId);

    // Accept a string reason, remove surrounding whitespace, and limit it to 300 characters.
    const cleanReason = typeof reason === "string" ? reason.trim().slice(0, 300) : "";

    // Check that both IDs are positive integers.
    if (!Number.isInteger(oid) || oid <= 0 || !Number.isInteger(cid) || cid <= 0) {
      // Stop processing when either ID is invalid.
      throw new ValidationError("Valid order ID and customer ID are required.");
    }

    // Ensure the customer has provided a reason for the requested action.
    if (!cleanReason) {
      // Report which type of request requires a reason.
      throw new ValidationError(`Please provide a reason for the ${actionLabel}.`);
    }

    // Lock the order row so concurrent operations cannot modify it while this request is prepared.
    const order = await this.repo.lockOrderForUpdate(client, oid);

    // Stop if the requested order does not exist.
    if (!order) throw new NotFoundError(`Order #${oid} not found.`);

    // Verify that the order belongs to the customer making the request.
    if (Number(order.customer_id) !== cid) {
      // Prevent customers from requesting returns or exchanges for another customer's order.
      throw new ConflictError(`You can only request a ${actionLabel} for your own orders.`);
    }

    // Verify that the order is delivered and still within the permitted return window.
    this._assertWithinReturnWindow(order);

    // Find and validate the requested product and quantity within the order.
    const item = await this._resolveLineItem(client, order, requestedProductId, requestedQty);

    // Ensure that no conflicting return, exchange, or refund action already exists.
    await this._assertNoConflictingOrderActions(client, oid, item.productId);

    // Return the validated identifiers, reason, order record, and selected order item.
    return { oid, cid, cleanReason, order, item };
  }

  // Ensure that the order is eligible for a return or exchange based on its status and delivery date.
  _assertWithinReturnWindow(order) {
    // Only delivered orders are eligible for return or exchange requests.
    if (String(order.status).toUpperCase() !== "DELIVERED") {
      // Report the current order status when the order has not been delivered.
      throw new ConflictError(`Order #${order.order_id} must be DELIVERED before requesting a return or exchange (current status: ${order.status}).`);
    }

    // Retrieve the currently configured return-window duration.
    const windowDays = getReturnWindowDays();

    // Select the best available reference date for calculating the return window.
    const refTime = order.delivered_at || order.updated_at || order.created_at;

    // Perform the date calculation only when a reference date is available.
    if (refTime) {
      // Calculate elapsed time in days using the number of milliseconds in one day.
      const elapsedDays = (Date.now() - new Date(refTime).getTime()) / 86400000;

      // Reject the request if the configured return window has expired.
      if (elapsedDays > windowDays) {
        // Inform the customer that the allowed return or exchange period has expired.
        throw new ConflictError(`The ${windowDays}-day return/exchange window has expired for Order #${order.order_id}.`);
      }
    }
  }

  // Locate the requested product within the order and validate the requested quantity.
  async _resolveLineItem(client, order, requestedProductId, requestedQty) {
    // Retrieve the detailed product items associated with the order.
    const details = await this.repo.getOrderDetails(client, order.order_id);

    // Prefer detailed order items when available.
    // If detailed records are unavailable, construct a fallback item from the order's
    // primary product and quantity, calculating its unit price from the order total.
    const items =
      details.length > 0
        ? details
        : order.product_id && order.quantity
          ? [{ product_id: order.product_id, quantity: order.quantity, unit_price: Number(order.total_amount) / Number(order.quantity) }]
          : [];

    // Check whether the order contains any usable line items.
    if (items.length === 0) {
      // Report that no product details could be found for this order.
      throw new NotFoundError(`No line items found for Order #${order.order_id}.`);
    }

    // Use the requested product ID when supplied; otherwise, select the first order item.
    const targetPid = requestedProductId ? Number(requestedProductId) : Number(items[0].product_id);

    // Find the selected product in the order's line-item list.
    const line = items.find((i) => Number(i.product_id) === targetPid);

    // Reject the request if the selected product does not belong to this order.
    if (!line) {
      throw new ValidationError(`Product #${targetPid} is not part of Order #${order.order_id}.`);
    }

    // Use the full ordered quantity when no specific quantity was requested.
    const qty = requestedQty == null ? Number(line.quantity) : Number(requestedQty);

    // Ensure the requested quantity is a positive integer and does not exceed the ordered quantity.
    if (!Number.isInteger(qty) || qty <= 0 || qty > Number(line.quantity)) {
      // Explain the valid quantity range to the caller.
      throw new ValidationError(`Quantity must be between 1 and ${line.quantity}.`);
    }

    // Return the validated product ID, quantity, and unit price.
    return { productId: targetPid, quantity: qty, unitPrice: Number(line.unit_price || 0) };
  }

  // Prevent conflicting return, exchange, or refund requests for the same order item.
  async _assertNoConflictingOrderActions(client, orderId, productId) {
    // Run the three independent database checks concurrently.
    const [retRes, exRes, refRes] = await Promise.all([
      // Check whether an active return already exists for this order and product.
      client.query(
        `SELECT return_id, status FROM returns WHERE order_id = $1 AND product_id = $2 AND status IN ('PENDING', 'APPROVED', 'COMPLETED') LIMIT 1`,
        [orderId, productId]
      ),

      // Check whether an active exchange already exists for this order and original product.
      client.query(
        `SELECT exchange_id, status FROM exchanges WHERE order_id = $1 AND original_product_id = $2 AND status IN ('PENDING', 'APPROVED', 'ALLOCATED', 'COMPLETED') LIMIT 1`,
        [orderId, productId]
      ),

      // Check whether a pending or completed refund already exists for this order.
      client.query(
        `SELECT refund_id, status FROM refunds WHERE order_id = $1 AND status IN ('PENDING', 'COMPLETED') LIMIT 1`,
        [orderId]
      ),
    ]);

    // Reject the new action when a conflicting return request is found.
    if (retRes.rowCount > 0) {
      throw new ConflictError(`A return request (${retRes.rows[0].status}) already exists for this item.`);
    }

    // Reject the new action when a conflicting exchange request is found.
    if (exRes.rowCount > 0) {
      throw new ConflictError(`An exchange request (${exRes.rows[0].status}) already exists for this item.`);
    }

    // Reject the new action when a pending or completed refund is found.
    if (refRes.rowCount > 0) {
      throw new ConflictError(`A refund (${refRes.rows[0].status}) already exists for Order #${orderId}.`);
    }
  }

  // Select the warehouse where returned stock should be restored.
  async _resolveTargetWarehouse(client, orderId, productId, explicitWarehouseId = null) {
    // Use an explicitly supplied warehouse ID when it is a valid integer.
    if (explicitWarehouseId && Number.isInteger(Number(explicitWarehouseId))) {
      return Number(explicitWarehouseId);
    }

    // First, try to identify the warehouse associated with the order's shipment.
    const shipRes = await client.query(
      `SELECT warehouse_id FROM shipment WHERE order_id = $1 AND status NOT IN ('FAILED', 'CANCELLED') ORDER BY shipment_id ASC LIMIT 1`,
      [orderId]
    );

    // Return the shipment's warehouse when a suitable shipment record exists.
    if (shipRes.rowCount > 0) return Number(shipRes.rows[0].warehouse_id);

    // If no shipment warehouse is available, find the first warehouse storing this product.
    const wsRes = await client.query(
      `SELECT warehouse_id FROM warehouse_stock WHERE product_id = $1 ORDER BY warehouse_id ASC LIMIT 1`,
      [productId]
    );

    // Return the warehouse found in the warehouse-stock table.
    if (wsRes.rowCount > 0) return Number(wsRes.rows[0].warehouse_id);

    // As a final fallback, select the first warehouse in the warehouse table.
    const whRes = await client.query(`SELECT warehouse_id FROM warehouse ORDER BY warehouse_id ASC LIMIT 1`);

    // Return the selected warehouse ID, or use warehouse ID 1 if no warehouse exists.
    return whRes.rowCount > 0 ? Number(whRes.rows[0].warehouse_id) : 1;
  }

  // Restore returned product quantities to warehouse stock and synchronize inventory totals.
  async _restoreReturnedStock(client, { orderId, productId, quantity, warehouseId = null, idempotencyKey, actorId = null, note }) {
    // Check whether this stock-restoration transaction has already been recorded.
    if (await this.repo.hasInventoryTransaction(client, idempotencyKey)) {
      // Avoid restoring the same returned stock more than once.
      return { warehouseId: null, skipped: true };
    }

    // Determine the warehouse that should receive the returned stock.
    const targetWh = await this._resolveTargetWarehouse(client, orderId, productId, warehouseId);

    // Lock the product and its inventory record before changing stock.
    const prodRows = await this.repo.lockProductsAndInventory(client, [productId]);

    // Stop if the product no longer exists.
    if (prodRows.length === 0) throw new NotFoundError(`Product #${productId} not found.`);

    // Lock the selected warehouse-product stock record.
    const wsRows = await this.repo.lockWarehouseStockPairs(client, [{ warehouseId: targetWh, productId }]);

    // Read the previous available warehouse quantity, using zero when no record exists.
    const prevWh = wsRows.length > 0 ? Number(wsRows[0].quantity_available) : 0;

    // Calculate the new warehouse quantity after restoring the returned units.
    const nextWh = prevWh + quantity;

    // Insert a warehouse-stock record or update the existing record with the new quantity.
    await client.query(
      `INSERT INTO warehouse_stock (warehouse_id, product_id, quantity_available, reserved_quantity)
       VALUES ($1, $2, $3, 0)
       ON CONFLICT (warehouse_id, product_id)
       DO UPDATE SET quantity_available = $3, updated_at = CURRENT_TIMESTAMP`,
      [targetWh, productId, nextWh]
    );

    // Recalculate the central inventory quantity using the warehouse stock totals.
    const synced = await this.repo.syncInventoryFromWarehouseTotals(client, productId);

    // Record the stock restoration as an inventory transaction for auditing and traceability.
    await this.repo.recordInventoryTransaction(client, {
      orderId,
      productId,
      warehouseId: targetWh,
      txType: "RETURN_RESTORE",
      quantityChange: quantity,
      previousStock: prevWh,
      newStock: nextWh,
      idempotencyKey,
      actorId,
      note,
    });

    // Resolve existing low-stock alerts when the synchronized inventory exceeds its threshold.
    if (synced && Number(synced.stock_quantity) > Number(synced.low_stock_threshold)) {
      await this.repo.resolveLowStockAlerts(client, productId, actorId);
    }

    // Return the warehouse ID, indicate that restoration was performed, and provide the new stock.
    return { warehouseId: targetWh, skipped: false, newWarehouseStock: nextWh };
  }

  // ---------------- RETURNS ----------------
  // The following methods handle customer return requests and staff return processing.

  // Retrieve return records with optional customer, status, order, and pagination filters.
  async listReturns({ customerId = null, status = null, orderId = null, orderIds = null, limit = 500, offset = 0 } = {}) {
    // Build the SQL filter conditions using "r" as the returns table alias.
    const { where, params, limitIdx, offsetIdx } = this._buildListFilters(
      { customerId, status, orderId, orderIds, limit, offset },
      "r"
    );

    // Query return records together with related product, customer, order, payment, and refund details.
    const res = await this.pool.query(
      `SELECT r.*, p.product_name, c.name AS customer_name, c.email AS customer_email,
              o.status AS order_status, pay.status AS payment_status, pay.payment_method,
              rf.status AS refund_status, rf.refund_ref
       FROM returns r
       JOIN products p ON p.product_id = r.product_id
       JOIN customers c ON c.customer_id = r.customer_id
       JOIN orders o ON o.order_id = r.order_id
       LEFT JOIN payments pay ON pay.order_id = r.order_id
       LEFT JOIN refunds rf ON rf.refund_id = r.refund_id
       ${where}
       ORDER BY r.return_id DESC
       LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
      params
    );

    // Return the matching return records.
    return res.rows;
  }

  // Create a new return request submitted by a customer.
  async requestReturn(orderId, { customerId, productId = null, quantity = null, reason }) {
    // Execute all database changes within a transaction.
    return runInTransaction(this.pool, async (client) => {
      // Validate ownership, delivery status, return-window eligibility, product, quantity, and reason.
      const { oid, cid, cleanReason, item } = await this._prepareCustomerOrderItem(client, {
        orderId,
        customerId,
        requestedProductId: productId,
        requestedQty: quantity,
        reason,
        actionLabel: "return",
      });

      // Retrieve payment details associated with the order.
      const payRes = await client.query(`SELECT payment_id, amount, status FROM payments WHERE order_id = $1`, [oid]);

      // Use the first matching payment record, or null when no payment exists.
      const payment = payRes.rows[0] || null;

      // Calculate the refundable amount only when the order has been paid.
      // The refund is limited to the selected item's value and the total payment amount.
      const refundAmount =
        payment && payment.status === "PAID"
          ? Math.min(Math.round(item.unitPrice * item.quantity * 100) / 100, Number(payment.amount))
          : 0;

      // Generate a unique simulated return reference using the order ID and random hexadecimal characters.
      const returnRef = `SIM-RET-${oid}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;

      // Insert the new return request with an initial PENDING status.
      const inserted = await client.query(
        `INSERT INTO returns (order_id, customer_id, product_id, quantity, refund_amount, reason, status, return_ref)
         VALUES ($1, $2, $3, $4, $5, $6, 'PENDING', $7)
         RETURNING *`,
        [oid, cid, item.productId, item.quantity, refundAmount, cleanReason, returnRef]
      );

      // Record the customer's return request in the E3 activity log.
      await this.repo.logActivity(client, {
        engine: "E3",
        action: "RETURN_REQUESTED",
        entityType: "ORDER",
        entityId: oid,
        actorId: cid,
        message: `Return request ${returnRef} submitted for Order #${oid} (Product #${item.productId} × ${item.quantity})`,
        metadata: { returnId: inserted.rows[0].return_id, productId: item.productId, quantity: item.quantity, refundAmount },
      });

      // Return the newly created return request to the caller.
      return { returnRequest: inserted.rows[0] };
    });
  }

  // Approve a pending return request after staff review.
  async approveReturn(returnId, { actorId = null, staffNote = "Return approved; awaiting item receipt" } = {}) {
    // Convert the supplied return ID into a number.
    const id = Number(returnId);

    // Validate that the return ID is a positive integer.
    if (!Number.isInteger(id) || id <= 0) throw new ValidationError("Valid return ID is required.");

    // Perform the approval and activity logging within one database transaction.
    return runInTransaction(this.pool, async (client) => {
      // Retrieve and lock the return row to prevent simultaneous review operations.
      const r = await client.query(`SELECT * FROM returns WHERE return_id = $1 FOR UPDATE`, [id]);

      // Stop if the requested return record does not exist.
      if (r.rowCount === 0) throw new NotFoundError(`Return #${id} not found.`);

      // Store the selected return record for subsequent checks and updates.
      const row = r.rows[0];

      // Only PENDING return requests are eligible for approval.
      if (row.status !== "PENDING") {
        throw new ConflictError(`Only PENDING return requests can be approved (current: ${row.status}).`);
      }

      // Change the return status to APPROVED and save the staff review information.
      const updated = await client.query(
        `UPDATE returns
         SET status = 'APPROVED', staff_note = $2, reviewed_by = $3, updated_at = CURRENT_TIMESTAMP
         WHERE return_id = $1
         RETURNING *`,
        [id, String(staffNote || "").slice(0, 300), actorId]
      );

      // Record the approval in the E3 activity log.
      await this.repo.logActivity(client, {
        engine: "E3",
        action: "RETURN_APPROVED",
        entityType: "ORDER",
        entityId: row.order_id,
        actorId,
        message: `Return ${row.return_ref} approved; inventory unchanged until receipt verification`,
        metadata: { returnId: id },
      });

      // Return the updated return record.
      return updated.rows[0];
    });
  }

  // Complete an approved or pending return after the returned product has been received and verified.
  async completeReturn(returnId, { actorId = null, warehouseId = null, staffNote = "Returned product received and verified" } = {}) {
    // Convert the supplied return ID into a number.
    const id = Number(returnId);

    // Ensure the return ID is a positive integer.
    if (!Number.isInteger(id) || id <= 0) throw new ValidationError("Valid return ID is required.");

    // Perform stock restoration, refund processing, and return updates within one transaction.
    return runInTransaction(this.pool, async (client) => {
      // Retrieve and lock the return record to prevent concurrent completion.
      const r = await client.query(`SELECT * FROM returns WHERE return_id = $1 FOR UPDATE`, [id]);

      // Stop if the return record does not exist.
      if (r.rowCount === 0) throw new NotFoundError(`Return #${id} not found.`);

      // Store the selected return record.
      const row = r.rows[0];

      // Return the existing result when this return has already been completed.
      if (row.status === "COMPLETED") {
        return { alreadyCompleted: true, returnRequest: row, refund: null };
      }

      // Only PENDING and APPROVED return requests can be completed.
      if (!["PENDING", "APPROVED"].includes(row.status)) {
        throw new ConflictError(`Cannot complete return in status ${row.status}.`);
      }

      // Lock the original order before changing stock or processing its refund.
      await this.repo.lockOrderForUpdate(client, row.order_id);

      // Start with the warehouse ID previously recorded for this return, if available.
      let restoredWh = row.restored_warehouse_id;

      // Restore the returned quantity only when stock has not already been restored.
      if (!row.stock_restored) {
        // Add the returned quantity back to warehouse stock using a stable idempotency key.
        const restoreRes = await this._restoreReturnedStock(client, {
          orderId: row.order_id,
          productId: row.product_id,
          quantity: Number(row.quantity),
          warehouseId,
          idempotencyKey: `return_restore:r${id}`,
          actorId,
          note: `Restored ${row.quantity} unit(s) after verified return ${row.return_ref}`,
        });

        // Store the warehouse ID returned by the stock-restoration operation when available.
        restoredWh = restoreRes.warehouseId || restoredWh;
      }

      // Prepare the default result for cases where no refund is required.
      let refundResult = { refunded: false, refund: null };

      // Process a refund only when the return record contains a positive refund amount.
      if (Number(row.refund_amount) > 0) {
        // Ask the refund service to process the refund within the current database transaction.
        refundResult = await this.refunds.processRefund(client, {
          orderId: row.order_id,
          reason: `Refund for verified return ${row.return_ref}`,
          amount: Number(row.refund_amount),
        });
      }

      // Mark the return as completed and store the stock-restoration and refund references.
      const updated = await client.query(
        `UPDATE returns
         SET status = 'COMPLETED',
             stock_restored = TRUE,
             restored_warehouse_id = $2,
             refund_id = COALESCE($3, refund_id),
             staff_note = $4,
             reviewed_by = COALESCE($5, reviewed_by),
             updated_at = CURRENT_TIMESTAMP
         WHERE return_id = $1
         RETURNING *`,
        [id, restoredWh, refundResult.refund?.refund_id || null, String(staffNote || "").slice(0, 300), actorId]
      );

      // Record return completion, restored stock, and refund information in the activity log.
      await this.repo.logActivity(client, {
        engine: "E3",
        action: "RETURN_COMPLETED",
        entityType: "ORDER",
        entityId: row.order_id,
        actorId,
        message: `Completed return ${row.return_ref}, restored ${row.quantity} unit(s) to warehouse #${restoredWh}`,
        metadata: { returnId: id, restoredWarehouseId: restoredWh, refundId: refundResult.refund?.refund_id || null },
      });

      // Return the updated return record and any refund created during completion.
      return { alreadyCompleted: false, returnRequest: updated.rows[0], refund: refundResult.refund };
    });
  }

  // Reject a return request that has not yet been completed.
  async rejectReturn(returnId, { actorId = null, reason = "Return request rejected by staff" } = {}) {
    // Convert the supplied return ID into a number.
    const id = Number(returnId);

    // Validate that the return ID is a positive integer.
    if (!Number.isInteger(id) || id <= 0) throw new ValidationError("Valid return ID is required.");

    // Perform the rejection and activity logging within one transaction.
    return runInTransaction(this.pool, async (client) => {
      // Retrieve and lock the return record before changing its status.
      const r = await client.query(`SELECT * FROM returns WHERE return_id = $1 FOR UPDATE`, [id]);

      // Stop if the requested return record cannot be found.
      if (r.rowCount === 0) throw new NotFoundError(`Return #${id} not found.`);

      // Store the selected return record.
      const row = r.rows[0];

      // Allow rejection only for PENDING or APPROVED requests whose stock has not been restored.
      if (!["PENDING", "APPROVED"].includes(row.status) || row.stock_restored) {
        throw new ConflictError(`Return #${id} cannot be rejected in status ${row.status}.`);
      }

      // Change the return status to REJECTED and save the staff reason.
      const updated = await client.query(
        `UPDATE returns
         SET status = 'REJECTED', staff_note = $2, reviewed_by = $3, updated_at = CURRENT_TIMESTAMP
         WHERE return_id = $1
         RETURNING *`,
        [id, String(reason || "").slice(0, 300), actorId]
      );

      // Record the rejected return request as a warning-level E3 activity.
      await this.repo.logActivity(client, {
        engine: "E3",
        action: "RETURN_REJECTED",
        entityType: "ORDER",
        entityId: row.order_id,
        actorId,
        severity: "WARN",
        message: `Return ${row.return_ref} rejected by staff`,
        metadata: { returnId: id, reason },
      });

      // Return the updated rejected return record.
      return updated.rows[0];
    });
  }



  // ---------------- EXCHANGES ----------------
  // The following methods handle customer exchange requests and staff exchange processing.

  // Retrieve exchange records with optional customer, status, order, and pagination filters.
  async listExchanges({ customerId = null, status = null, orderId = null, orderIds = null, limit = 500, offset = 0 } = {}) {
    // Build the SQL filters using "e" as the exchanges table alias.
    const { where, params, limitIdx, offsetIdx } = this._buildListFilters(
      { customerId, status, orderId, orderIds, limit, offset },
      "e"
    );

    // Retrieve exchange records along with original product, replacement product,
    // customer, original order, and replacement order details.
    const res = await this.pool.query(
      `SELECT e.*, p1.product_name AS original_product_name, p2.product_name AS replacement_product_name,
              c.name AS customer_name, c.email AS customer_email,
              o.status AS order_status, ro.status AS replacement_order_status
       FROM exchanges e
       JOIN products p1 ON p1.product_id = e.original_product_id
       JOIN products p2 ON p2.product_id = e.replacement_product_id
       JOIN customers c ON c.customer_id = e.customer_id
       JOIN orders o ON o.order_id = e.order_id
       LEFT JOIN orders ro ON ro.order_id = e.replacement_order_id
       ${where}
       ORDER BY e.exchange_id DESC
       LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
      params
    );

    // Return the matching exchange records.
    return res.rows;
  }

  // Create a new exchange request submitted by a customer.
  async requestExchange(orderId, { customerId, originalProductId = null, replacementProductId = null, quantity = null, reason }) {
    // Execute request creation and activity logging within one transaction.
    return runInTransaction(this.pool, async (client) => {
      // Validate the customer's order ownership, delivery status, return window,
      // original product, requested quantity, and exchange reason.
      const { oid, cid, cleanReason, item } = await this._prepareCustomerOrderItem(client, {
        orderId,
        customerId,
        requestedProductId: originalProductId,
        requestedQty: quantity,
        reason,
        actionLabel: "exchange",
      });

      // Use the requested replacement product, or the original product when none is supplied.
      const repPid = replacementProductId ? Number(replacementProductId) : item.productId;

      // Ensure the replacement product ID is a positive integer.
      if (!Number.isInteger(repPid) || repPid <= 0) {
        throw new ValidationError("Valid replacement product ID is required.");
      }

      // Retrieve the replacement product and its current inventory information.
      const repProd = await client.query(
        `SELECT p.product_id, p.product_name, p.is_active, i.stock_quantity
         FROM products p JOIN inventory i ON i.product_id = p.product_id
         WHERE p.product_id = $1`,
        [repPid]
      );

      // Reject the request when the replacement product does not exist or is inactive.
      if (repProd.rowCount === 0 || repProd.rows[0].is_active === false) {
        throw new NotFoundError(`Replacement product #${repPid} not found.`);
      }

      // Generate a unique simulated exchange reference using the order ID and random hexadecimal characters.
      const exchangeRef = `SIM-EXC-${oid}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;

      // Insert the exchange request with an initial PENDING status.
      const inserted = await client.query(
        `INSERT INTO exchanges (order_id, customer_id, original_product_id, replacement_product_id, quantity, reason, status, exchange_ref)
         VALUES ($1, $2, $3, $4, $5, $6, 'PENDING', $7)
         RETURNING *`,
        [oid, cid, item.productId, repPid, item.quantity, cleanReason, exchangeRef]
      );

      // Record the customer's exchange request in the E3 activity log.
      await this.repo.logActivity(client, {
        engine: "E3",
        action: "EXCHANGE_REQUESTED",
        entityType: "ORDER",
        entityId: oid,
        actorId: cid,
        message: `Exchange request ${exchangeRef} submitted for Order #${oid} (Product #${item.productId} -> #${repPid} × ${item.quantity})`,
        metadata: { exchangeId: inserted.rows[0].exchange_id, originalProductId: item.productId, replacementProductId: repPid, quantity: item.quantity },
      });

      // Return the newly created exchange request.
      return { exchange: inserted.rows[0] };
    });
  }

  // Approve a pending exchange and allocate replacement stock through the E2 allocator.
  async approveExchange(exchangeId, { actorId = null, staffNote = "Exchange approved and replacement allocated", allocateFn } = {}) {
    // Convert the supplied exchange ID into a number.
    const id = Number(exchangeId);

    // Validate that the exchange ID is a positive integer.
    if (!Number.isInteger(id) || id <= 0) throw new ValidationError("Valid exchange ID is required.");

    // Require an allocation callback so E2 can select a warehouse for the replacement order.
    if (typeof allocateFn !== "function") {
      throw new ValidationError("E2 allocator callback is required to approve an exchange.");
    }

    // Prepare and reserve the replacement order inside a database transaction.
    const prep = await runInTransaction(this.pool, async (client) => {
      // Retrieve and lock the exchange record to prevent concurrent approval.
      const exRes = await client.query(`SELECT * FROM exchanges WHERE exchange_id = $1 FOR UPDATE`, [id]);

      // Stop if the exchange record does not exist.
      if (exRes.rowCount === 0) throw new NotFoundError(`Exchange #${id} not found.`);

      // Store the exchange record for the remaining approval steps.
      const ex = exRes.rows[0];

      // Return the existing allocation details when the exchange has already been allocated or completed.
      if (ex.status === "ALLOCATED" || ex.status === "COMPLETED") {
        return { alreadyAllocated: true, exchange: ex };
      }

      // Only PENDING exchange requests can be approved.
      if (ex.status !== "PENDING") {
        throw new ConflictError(`Only PENDING exchanges can be approved (current: ${ex.status}).`);
      }

      // Lock the original order and ensure that it still exists.
      const origOrder = await this.repo.lockOrderForUpdate(client, ex.order_id);
      if (!origOrder) throw new NotFoundError(`Original Order #${ex.order_id} not found.`);

      // Convert the requested exchange quantity into a number.
      const qty = Number(ex.quantity);

      // Convert the replacement product ID into a number.
      const repPid = Number(ex.replacement_product_id);

      // Lock the replacement product and its inventory record.
      const locked = await this.repo.lockProductsAndInventory(client, [repPid]);

      // Retrieve the locked replacement product record.
      const prod = locked[0];

      // Reject the operation if the replacement product does not exist or is inactive.
      if (!prod || prod.is_active === false) {
        throw new NotFoundError(`Replacement product #${repPid} not found.`);
      }

      // Ensure sufficient stock exists for the requested replacement quantity.
      if (Number(prod.stock_quantity) < qty) {
        // Report the product, requested quantity, and currently available stock.
        throw new InsufficientStockError(
          `Insufficient stock for replacement product ${prod.product_name} (requested ${qty}, available ${prod.stock_quantity}).`,
          { productId: repPid, requested: qty, available: Number(prod.stock_quantity) }
        );
      }

      // Generate a request ID to identify the replacement order created for this exchange.
      const reqId = `exchange-${id}-${crypto.randomBytes(3).toString("hex")}`;

      // Create a replacement order for the customer without charging an additional amount.
      const repOrder = await this.repo.createOrder(client, {
        customerId: Number(ex.customer_id),
        primaryProductId: repPid,
        totalQuantity: qty,
        totalAmount: 0,
        orderType: origOrder.order_type || "REGULAR",
        regionId: Number(origOrder.shipping_region_id) || 4,
        requestId: reqId,
      });

      // Insert the replacement product and quantity into the replacement order details.
      const repOrderDetail = await this.repo.insertOrderDetail(client, {
        orderId: repOrder.order_id,
        productId: repPid,
        quantity: qty,
        unitPrice: 0,
      });

      // Record a zero-value simulated exchange payment for the replacement order.
      await this.payments.recordPayment(client, {
        orderId: repOrder.order_id,
        customerId: Number(ex.customer_id),
        amount: 0,
        paymentMethod: "SIMULATED_EXCHANGE",
        idempotencyKey: `pay:exchange:${id}:${repOrder.order_id}`,
      });

      // Deduct the replacement quantity from central inventory.
      const updatedInv = await this.repo.deductInventoryStock(client, repPid, qty);

      // Stop the operation if stock deduction fails because of a concurrent stock change.
      if (!updatedInv) {
        throw new InsufficientStockError(`Concurrent stock conflict for replacement product ${prod.product_name}.`);
      }

      // Record the replacement stock reservation in the inventory transaction history.
      await this.repo.recordInventoryTransaction(client, {
        orderId: repOrder.order_id,
        productId: repPid,
        warehouseId: null,
        txType: "RESERVE",
        quantityChange: -qty,
        previousStock: Number(prod.stock_quantity),
        newStock: Number(updatedInv.stock_quantity),
        idempotencyKey: `reserve:o${repOrder.order_id}:p${repPid}`,
        actorId,
        note: `Replacement stock reserved for exchange ${ex.exchange_ref} (Order #${repOrder.order_id})`,
      });

      // Update the exchange with its replacement order and staff reviewer.
      // The status remains APPROVED until E2 confirms successful warehouse allocation.
      await client.query(
        `UPDATE exchanges
         SET status = 'APPROVED', replacement_order_id = $2, reviewed_by = $3, updated_at = CURRENT_TIMESTAMP
         WHERE exchange_id = $1`,
        [id, repOrder.order_id, actorId]
      );

      // Return the information required for the separate E2 allocation step.
      return {
        alreadyAllocated: false,
        exchange: ex,
        replacementOrder: repOrder,
        tier: origOrder.order_type || "REGULAR",
        regionId: Number(origOrder.shipping_region_id) || 4,
        items: [{ productId: repPid, quantity: qty }],
      };
    });

    // Stop further allocation work when the exchange was already allocated or completed.
    if (prep.alreadyAllocated) {
      return { alreadyAllocated: true, exchange: prep.exchange, allocation: null };
    }

    // Initialize the variable that will store the result returned by the E2 allocator.
    let allocation = null;

    // Initialize the variable that will store any allocation error.
    let allocErr = null;

    // Attempt to allocate the replacement order through the supplied E2 callback.
    try {
      allocation = await allocateFn({
        orderId: prep.replacementOrder.order_id,
        tier: prep.tier,
        regionId: prep.regionId,
        items: prep.items,
      });
    } catch (err) {
      // Preserve the error so cleanup can happen before it is rethrown.
      allocErr = err;
    }

    // Check whether allocation failed, returned no result, or did not produce ALLOCATED status.
    if (allocErr || !allocation || allocation.status !== "ALLOCATED") {
      // Ensure replacement order & its deducted stock are cleanly cancelled/restored (idempotent)

      // Run cleanup only when the optional order-cancellation function is available.
      if (typeof this.cancelOrderFn === "function") {
        try {
          // Cancel the replacement order so its reserved stock can be restored.
          await this.cancelOrderFn(
            prep.replacementOrder.order_id,
            "No warehouse could supply replacement for exchange",
            { actorId }
          );
        } catch {
          // Best-effort cleanup; proceed to revert exchange status.
        }
      }

      // Reset the exchange to PENDING and remove its replacement-order reference.
      await this.pool.query(
        `UPDATE exchanges
         SET status = 'PENDING', replacement_order_id = NULL, staff_note = $2, updated_at = CURRENT_TIMESTAMP
         WHERE exchange_id = $1`,
        [id, "No warehouse had enough stock for replacement allocation"]
      );

      // Rethrow the original E2 allocation error when one occurred.
      if (allocErr) throw allocErr;

      // Otherwise report that no warehouse could allocate the replacement product.
      throw new ConflictError("No warehouse could supply the replacement product right now.");
    }

    // Finalize the replacement order and exchange after successful E2 allocation.
    const updatedExchangeRow = await runInTransaction(this.pool, async (client) => {
      // Change the replacement order status to ALLOCATED.
      await client.query(
        `UPDATE orders SET status = 'ALLOCATED', updated_at = CURRENT_TIMESTAMP WHERE order_id = $1`,
        [prep.replacementOrder.order_id]
      );

      // Update the exchange status, staff note, reviewer, and modification timestamp.
      const updatedEx = await client.query(
        `UPDATE exchanges
         SET status = 'ALLOCATED', staff_note = $2, reviewed_by = $3, updated_at = CURRENT_TIMESTAMP
         WHERE exchange_id = $1
         RETURNING *`,
        [id, String(staffNote || "").slice(0, 300), actorId]
      );

      // Record successful exchange allocation in the E3 activity log.
      await this.repo.logActivity(client, {
        engine: "E3",
        action: "EXCHANGE_ALLOCATED",
        entityType: "ORDER",
        entityId: prep.exchange.order_id,
        actorId,
        message: `Exchange ${prep.exchange.exchange_ref} approved and allocated via replacement Order #${prep.replacementOrder.order_id}`,
        metadata: { exchangeId: id, replacementOrderId: prep.replacementOrder.order_id },
      });

      // Return the updated exchange record from the transaction.
      return updatedEx.rows[0];
    });

    // Return the allocation result, updated exchange, and replacement order details.
    return {
      alreadyAllocated: false,
      exchange: updatedExchangeRow,
      replacementOrder: { ...prep.replacementOrder, status: "ALLOCATED" },
      allocation,
    };
  }

  // Complete an approved or allocated exchange and optionally restore the original product to stock.
  async completeExchange(exchangeId, { actorId = null, restoreOriginal = true, warehouseId = null, staffNote = "Exchange completed" } = {}) {
    // Convert the supplied exchange ID into a number.
    const id = Number(exchangeId);

    // Validate that the exchange ID is a positive integer.
    if (!Number.isInteger(id) || id <= 0) throw new ValidationError("Valid exchange ID is required.");

    // Perform exchange completion and any stock restoration in one transaction.
    return runInTransaction(this.pool, async (client) => {
      // Retrieve and lock the exchange record to prevent simultaneous completion.
      const exRes = await client.query(`SELECT * FROM exchanges WHERE exchange_id = $1 FOR UPDATE`, [id]);

      // Stop if the exchange record does not exist.
      if (exRes.rowCount === 0) throw new NotFoundError(`Exchange #${id} not found.`);

      // Store the selected exchange record.
      const ex = exRes.rows[0];

      // Return the existing record when the exchange has already been completed.
      if (ex.status === "COMPLETED") {
        return { alreadyCompleted: true, exchange: ex };
      }

      // Only APPROVED or ALLOCATED exchanges can be completed.
      if (!["APPROVED", "ALLOCATED"].includes(ex.status)) {
        throw new ConflictError(`Only APPROVED or ALLOCATED exchanges can be completed (current: ${ex.status}).`);
      }

      // Restore the original product to warehouse stock when the option is enabled.
      if (restoreOriginal) {
        // Use a stable idempotency key to prevent the original product from being restored twice.
        await this._restoreReturnedStock(client, {
          orderId: ex.order_id,
          productId: ex.original_product_id,
          quantity: Number(ex.quantity),
          warehouseId,
          idempotencyKey: `exchange_restore:e${id}`,
          actorId,
          note: `Restored original product from completed exchange ${ex.exchange_ref}`,
        });
      }

      // Mark the exchange as COMPLETED and store staff review information.
      const updated = await client.query(
        `UPDATE exchanges
         SET status = 'COMPLETED', staff_note = $2, reviewed_by = COALESCE($3, reviewed_by), updated_at = CURRENT_TIMESTAMP
         WHERE exchange_id = $1
         RETURNING *`,
        [id, String(staffNote || "").slice(0, 300), actorId]
      );

      // Record exchange completion in the E3 activity log.
      await this.repo.logActivity(client, {
        engine: "E3",
        action: "EXCHANGE_COMPLETED",
        entityType: "ORDER",
        entityId: ex.order_id,
        actorId,
        message: `Exchange ${ex.exchange_ref} marked COMPLETED`,
        metadata: { exchangeId: id, restoreOriginal },
      });

      // Return the updated exchange record and indicate that it was not previously completed.
      return { alreadyCompleted: false, exchange: updated.rows[0] };
    });
  }

  // Reject a pending exchange request after staff review.
  async rejectExchange(exchangeId, { actorId = null, reason = "Exchange request rejected by staff" } = {}) {
    // Convert the supplied exchange ID into a number.
    const id = Number(exchangeId);

    // Validate that the exchange ID is a positive integer.
    if (!Number.isInteger(id) || id <= 0) throw new ValidationError("Valid exchange ID is required.");

    // Perform the rejection and activity logging within one transaction.
    return runInTransaction(this.pool, async (client) => {
      // Retrieve and lock the exchange record before changing its status.
      const exRes = await client.query(`SELECT * FROM exchanges WHERE exchange_id = $1 FOR UPDATE`, [id]);

      // Stop if the exchange record does not exist.
      if (exRes.rowCount === 0) throw new NotFoundError(`Exchange #${id} not found.`);

      // Store the selected exchange record.
      const ex = exRes.rows[0];

      // Only PENDING exchange requests can be rejected.
      if (ex.status !== "PENDING") {
        throw new ConflictError(`Only PENDING exchanges can be rejected (current: ${ex.status}).`);
      }

      // Change the exchange status to REJECTED and save the staff reason.
      const updated = await client.query(
        `UPDATE exchanges
         SET status = 'REJECTED', staff_note = $2, reviewed_by = $3, updated_at = CURRENT_TIMESTAMP
         WHERE exchange_id = $1
         RETURNING *`,
        [id, String(reason || "").slice(0, 300), actorId]
      );

      // Record the rejected exchange request as a warning-level E3 activity.
      await this.repo.logActivity(client, {
        engine: "E3",
        action: "EXCHANGE_REJECTED",
        entityType: "ORDER",
        entityId: ex.order_id,
        actorId,
        severity: "WARN",
        message: `Exchange ${ex.exchange_ref} rejected by staff`,
        metadata: { exchangeId: id, reason },
      });

      // Return the updated rejected exchange record.
      return updated.rows[0];
    });
  }
}

// Export the ReturnExchangeService class and the return-window configuration helper
// so other E3 modules can create the service and access its configuration.
module.exports = { ReturnExchangeService, getReturnWindowDays };
