

"use strict"; // Enables strict mode to catch unsafe JavaScript mistakes.

// Import the transaction helper to execute database operations safely.
const { runInTransaction } = require("./transactionManager");

// Import the repository responsible for inventory database queries.
const { InventoryRepository } = require("./inventoryRepository");

// Import the manager responsible for reserving and releasing warehouse stock.
const { StockReservationManager } = require("./stockReservation");

// Import the payment service used to process order payments.
const { PaymentService } = require("./paymentService");

// Import the refund service used to manage refund requests.
const { RefundService } = require("./refundService");

// Import custom errors used to report different application failures.
const {
  ValidationError, // Used when the supplied input is invalid.
  NotFoundError, // Used when a requested database record does not exist.
  InsufficientStockError, // Used when available inventory is insufficient.
  DuplicateTransactionError, // Used when a transaction already exists.
  ConflictError, // Used when an operation conflicts with the current state.
  PaymentError, // Used when payment processing fails.
} = require("./errors"); // Load all error classes from the errors module.

// Define the customer membership tiers supported by the inventory service.
const TIERS = new Set(["PLUS", "REGULAR"]);

/**
 * Validate order-line input, combine repeated products, and sort the result.
 * Normalizing here gives later stock checks and repository calls one consistent
 * representation, while rejecting missing, non-integer, or non-positive values.
 */
// This function prepares order items before they are processed.
function normalizeOrderItems(items) {
  // Check whether the input is an array and contains at least one item.
  if (!Array.isArray(items) || items.length === 0) {
    // Stop processing when the order does not contain valid items.
    throw new ValidationError("Order must contain at least one product item.");
  }

  // Create a Map to combine quantities belonging to the same product.
  const merged = new Map();

  // Process every item supplied in the order.
  for (const item of items) {
    // Read the product ID, supporting both camelCase and snake_case names.
    const productId = Number(item?.productId ?? item?.product_id);

    // Convert the requested quantity into a number.
    const quantity = Number(item?.quantity);

    // Verify that product ID and quantity are positive integers.
    if (!Number.isInteger(productId) || productId <= 0 || !Number.isInteger(quantity) || quantity <= 0) {
      // Reject the item when either value is invalid.
      throw new ValidationError("Each order item requires valid positive integer product_id and quantity.");
    }

    // Add the quantity to an existing product entry or create a new entry.
    merged.set(productId, (merged.get(productId) || 0) + quantity);
  }

  // Convert the Map entries into an array of product and quantity objects.
  return [...merged.entries()]
    // Give each product a consistent productId and quantity structure.
    .map(([productId, quantity]) => ({ productId, quantity }))
    // Sort products by ID to provide a consistent processing order.
    .sort((a, b) => a.productId - b.productId);
}

/**
 * E3 Central Inventory & Transaction Manager.
 * Controls stock validation, row-level locking (SELECT ... FOR UPDATE),
 * atomic deductions, warehouse stock reservations, releases, cancellations,
 * simulated payments, idempotent refunds, and audit logs.
 */
// Main service class responsible for E3 inventory and transaction operations.
class InventoryService {
  /**
   * Keep the database pool and the collaborating services in one place.
   * Dependencies can be supplied by the caller; otherwise this service builds
   * the repository and the reservation, payment, and refund helpers it uses.
   */
  // Initialize the database connection and supporting service objects.
  constructor(pool, deps = {}) {
    // Store the database connection pool for database operations.
    this.pool = pool;

    // Use an injected repository or create a new inventory repository.
    this.repo = deps.repo || new InventoryRepository(pool);

    // Use an injected reservation manager or create one with the repository.
    this.reservations = deps.reservations || new StockReservationManager(this.repo);

    // Use an injected payment service or create a default payment service.
    this.payments = deps.payments || new PaymentService();

    // Use an injected refund service or create a default refund service.
    this.refunds = deps.refunds || new RefundService();
  }

  /**
   * Read-only validation check for product availability.
   */
  // Check requested quantities against the current inventory without reserving stock.
  async validateAvailability(rawItems) {
    // Normalize the supplied items before checking product availability.
    const items = normalizeOrderItems(rawItems);

    // Extract all product IDs to use in the database query.
    const ids = items.map((i) => i.productId);

    // This check is informational: it reads current product and stock data but
    // does not lock rows or reserve stock. Placement validates again in a transaction.
    // Query product information and its corresponding available inventory.
    const res = await this.pool.query(
      `SELECT p.product_id, p.product_name, p.price, p.is_active, i.stock_quantity
       FROM products p
       JOIN inventory i ON i.product_id = p.product_id
       WHERE p.product_id = ANY($1::int[])`,
      [ids]
    );

    // Create a Map so each product can be found quickly using its ID.
    const byId = new Map(res.rows.map((r) => [Number(r.product_id), r]));

    // Create an array to collect unavailable-product and stock issues.
    const issues = [];

    // Check every normalized item against the database results.
    for (const it of items) {
      // Find the database record for the current requested product.
      const row = byId.get(it.productId);

      // Check whether the product is missing or inactive.
      if (!row || row.is_active === false) {
        // Record that this product cannot currently be ordered.
        issues.push({ productId: it.productId, reason: "NOT_FOUND", requested: it.quantity, available: 0 });

      // Check whether available stock is lower than the requested quantity.
      } else if (Number(row.stock_quantity) < it.quantity) {
        // Record the requested and available quantities for this product.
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
    // Build the final availability response for the caller.
    return {
      // True means no product availability problems were found.
      ok: issues.length === 0,

      // Return product details, unit price, and product name for each item.
      items: items.map((it) => ({
        ...it,
        unitPrice: byId.get(it.productId) ? Number(byId.get(it.productId).price) : 0,
        productName: byId.get(it.productId)?.product_name || null,
      })),

      // Include all missing-product and insufficient-stock issues.
      issues,
    };
  }

  // Validate ownership and order state before creating a refund request.
  // Delivered orders require an approved return; earlier orders must not be packed or shipped.
  // This method handles a customer's request to receive a refund.
  async requestRefund(orderId, { customerId, reason = "Customer requested a simulated refund" } = {}) {
    // Convert the supplied order ID into a number.
    const id = Number(orderId);

    // Convert the supplied customer ID into a number.
    const cid = Number(customerId);

    // Validate that both IDs are positive integers.
    if (!Number.isInteger(id) || id <= 0 || !Number.isInteger(cid) || cid <= 0) {
      // Reject the refund request when the IDs are invalid.
      throw new ValidationError("Valid order and customer IDs are required to request a refund.");
    }

    // Lock and check the order in a transaction so eligibility and the refund
    // request are based on a consistent order state.
    // Execute the refund-request workflow within a database transaction.
    return runInTransaction(this.pool, async (client) => {
      // Lock the selected order so another transaction cannot modify it simultaneously.
      const order = await this.repo.lockOrderForUpdate(client, id);

      // Stop if the requested order does not exist.
      if (!order) throw new NotFoundError(`Order #${id} not found.`);

      // Ensure that the customer requesting the refund owns this order.
      if (Number(order.customer_id) !== cid) {
        // Reject refund requests for another customer's order.
        throw new ConflictError("You can only request a refund for your own order.");
      }

      // Convert the order status to uppercase for consistent comparisons.
      const orderStatus = String(order.status).toUpperCase();

      // Prevent refunds for orders that are cancelled, failed, packed, or shipped.
      if (["CANCELLED", "FAILED", "PACKED", "SHIPPED"].includes(orderStatus)) {
        // Report that the current order status does not allow a refund request.
        throw new ConflictError(`Order #${id} is not eligible for a refund request in status ${order.status}.`);
      }

      // Initialize the refund amount; it may be determined from a return record.
      let requestedAmount = null;

      // Delivered orders must have an approved or completed return.
      if (orderStatus === "DELIVERED") {
        // Retrieve the latest eligible return associated with this order.
        const retRes = await client.query(
          `SELECT return_id, refund_amount, status
           FROM returns
           WHERE order_id = $1 AND status IN ('APPROVED', 'COMPLETED')
           ORDER BY return_id DESC
           LIMIT 1`,
          [id]
        );

        // Ensure that a valid return request exists before allowing a refund.
        if (retRes.rowCount === 0) {
          // Ask the customer to submit and verify a return first.
          throw new ConflictError("For delivered orders, please submit and verify a Return Product request before requesting a refund.");
        }

        // Read the refund amount from the latest approved return.
        requestedAmount = Number(retRes.rows[0].refund_amount);

      } else {
        // For non-delivered orders, check whether warehouse processing has started.
        const shipments = await client.query(
          `SELECT shipment_id, status FROM shipment
           WHERE order_id = $1 AND status NOT IN ('FAILED', 'CANCELLED') FOR UPDATE`,
          [id]
        );

        // Prevent refund requests when any shipment is already packed or shipped.
        if (shipments.rows.some((shipment) => ["PACKED", "SHIPPED"].includes(shipment.status))) {
          // Report that warehouse packing or shipping prevents this refund request.
          throw new ConflictError("A refund cannot be requested after warehouse packing or shipping has started.");
        }
      }

      // Ask the refund service to create or check the refund request.
      const result = await this.refunds.requestRefund(client, {
        // Associate the refund request with the validated order.
        orderId: id,

        // Store a safe, limited-length reason for the refund request.
        reason: String(reason || "Customer requested a simulated refund").slice(0, 200),

        // Pass the approved return amount when the order was delivered.
        amount: requestedAmount,
      });

      // Write an activity log only when a new refund request was created.
      if (result.requested) {
        // Record the refund request in the E3 activity history.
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

      // Return the refund service result to the caller.
      return result;
    });
  }

  // Approve a pending refund using the appropriate path for the order status.
  // This method continues in Section 2.
  async approveRefundRequest(refundId, { actorId = null } = {}) {



    // Convert the supplied refund ID into a number.
    const id = Number(refundId);

    // Validate that the refund ID is a positive integer.
    if (!Number.isInteger(id) || id <= 0) throw new ValidationError("Valid refund ID is required.");

    // Approval locks the related order and refund, then either processes the
    // delivered-order refund or delegates cancellation and its refund together.
    // Start a database transaction so all approval operations remain consistent.
    return runInTransaction(this.pool, async (client) => {
      // Resolve the order first, then lock order and refund in the same order used
      // by cancellation/rejection. This prevents an approval/rejection race.
      // Find which order is associated with this refund request.
      const target = await client.query(
        `SELECT order_id FROM refunds WHERE refund_id = $1`,
        [id]
      );

      // Stop if the refund request does not exist.
      if (target.rows.length === 0) throw new NotFoundError(`Refund #${id} not found.`);

      // Extract the associated order ID from the database result.
      const orderId = Number(target.rows[0].order_id);

      // Lock the order to prevent conflicting operations during approval.
      const order = await this.repo.lockOrderForUpdate(client, orderId);

      // Stop if the associated order cannot be found.
      if (!order) throw new NotFoundError(`Order #${orderId} not found.`);

      // Retrieve and lock the refund record for safe processing.
      const locked = await client.query(
        `SELECT refund_id, payment_id, order_id, amount, reason, status, refund_ref, created_at
         FROM refunds WHERE refund_id = $1 FOR UPDATE`,
        [id]
      );

      // Read the locked refund record.
      const refund = locked.rows[0];

      // Check whether the refund record exists.
      if (!refund) throw new NotFoundError(`Refund #${id} not found.`);

      // Avoid processing a refund that has already been completed.
      if (refund.status === "COMPLETED") {
        // Return the existing completed result without processing it again.
        return { ok: true, alreadyProcessed: true, refund, order };
      }

      // Only pending refund requests are allowed to be approved.
      if (refund.status !== "PENDING") {
        // Report the current status when approval is not permitted.
        throw new ConflictError(`Only PENDING refund requests can be approved (current status: ${refund.status}).`);
      }

      // Check whether the order has already been delivered.
      if (String(order.status).toUpperCase() === "DELIVERED") {

        // Process the refund directly for a delivered order.
        const refundResult = await this.refunds.processRefund(client, {
          orderId,
          reason: refund.reason || "Refund request approved by staff",
          amount: refund.amount,
        });

        // Verify that the refund service successfully completed the refund.
        if (!refundResult.refund || refundResult.refund.status !== "COMPLETED") {
          // Stop the transaction if the delivered-order refund was unsuccessful.
          throw new ConflictError("The refund could not be completed for this delivered order.");
        }

        // Link the completed refund to the related approved return records.
        await client.query(
          `UPDATE returns SET refund_id = $2, updated_at = CURRENT_TIMESTAMP WHERE order_id = $1 AND status IN ('APPROVED', 'COMPLETED')`,
          [orderId, refundResult.refund.refund_id]
        );

        // Record the successful refund operation in the E3 activity log.
        await this.repo.logActivity(client, {
          engine: "E3",
          action: "REFUND_COMPLETED",
          entityType: "ORDER",
          entityId: orderId,
          actorId,
          message: `Completed refund #${refundResult.refund.refund_id} for delivered Order #${orderId}`,
          metadata: { refundId: refundResult.refund.refund_id, amount: Number(refundResult.refund.amount) },
        });

        // Return the completed refund details and the associated order.
        return { ok: true, alreadyProcessed: false, order, refund: refundResult.refund };
      }

      // For an order that is not delivered, approve the refund through cancellation.
      const result = await this.cancelOrder(
        orderId,
        "Refund request approved by staff",
        { actorId, throwOnBlocked: true, transactionClient: client, preloadedOrder: order }
      );

      // Verify that cancellation produced a completed refund.
      if (!result.refund || result.refund.status !== "COMPLETED") {
        // Reject the operation if cancellation did not complete the refund.
        throw new ConflictError("The order could not be cancelled with a completed refund.");
      }

      // Return the cancellation and refund result with its processing status.
      return { ...result, alreadyProcessed: false };
    });
  }

  // Reject a pending refund request and record the staff decision.
  async rejectRefundRequest(refundId, { actorId = null, reason = "Refund request rejected by staff" } = {}) {
    // Convert the refund ID into a number.
    const id = Number(refundId);

    // Validate that the refund ID is a positive integer.
    if (!Number.isInteger(id) || id <= 0) throw new ValidationError("Valid refund ID is required.");

    // Keep rejection and its audit entry atomic with the related order lock.
    // Start a transaction so rejection and logging happen together.
    return runInTransaction(this.pool, async (client) => {

      // Find the order associated with the requested refund.
      const target = await client.query(
        `SELECT order_id FROM refunds WHERE refund_id = $1`,
        [id]
      );

      // Stop if the refund record does not exist.
      if (target.rows.length === 0) throw new NotFoundError(`Refund #${id} not found.`);

      // Match approval's order-then-refund lock order so staff decisions cannot race.
      // Lock the associated order before rejecting its refund request.
      await this.repo.lockOrderForUpdate(client, Number(target.rows[0].order_id));

      // Update the refund request using the refund service.
      const refund = await this.refunds.rejectRequest(client, id, String(reason).slice(0, 200));

      // Record the rejected refund request in the activity log.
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

      // Return the updated refund record.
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
  // Begin the order placement process using the supplied customer and item details.
  async beginOrderPlacement({
    customerId, // Customer placing the order.
    items: rawItems, // Original list of requested products and quantities.
    regionId = 4, // Default region used when no region ID is supplied.
    tier = "REGULAR", // Default customer membership tier.
    requestId = null, // Optional unique request ID used to prevent duplicate orders.
    paymentMethod = "SIMULATED_UPI", // Default simulated payment method.
    simulatePaymentFailure = false, // Option to simulate a payment failure.
  }) {
    // Convert the customer ID into a number.
    const cid = Number(customerId);

    // Convert the region ID into a number.
    const rid = Number(regionId);

    // Validate that the customer ID is a positive integer.
    if (!Number.isInteger(cid) || cid <= 0) {
      throw new ValidationError("Valid customer_id is required.");
    }

    // Validate that the region ID is a positive integer.
    if (!Number.isInteger(rid) || rid <= 0) {
      throw new ValidationError("Valid region_id is required.");
    }

    // Confirm that the supplied membership tier is supported.
    if (!TIERS.has(tier)) {
      throw new ValidationError("tier must be PLUS or REGULAR.");
    }

    // Normalize the order items to combine duplicates and validate quantities.
    const items = normalizeOrderItems(rawItems);

    // Extract the product IDs needed for inventory lookup and locking.
    const productIds = items.map((i) => i.productId);

    // All database changes for a successful placement share this transaction:
    // failure at a later step rolls back the earlier order, payment, or stock work.
    // Start the transaction that handles the complete order placement workflow.
    const result = await runInTransaction(this.pool, async (client) => {

      // Check whether this request ID has already been used for another order.
      if (requestId) {
        // Search for an order previously created with the same request ID.
        const dup = await this.repo.findOrderByRequestId(client, requestId);

        // Prevent duplicate order creation when the request was already processed.
        if (dup) {
          throw new DuplicateTransactionError(`Duplicate order request (${requestId}) already processed as Order #${dup.order_id}.`);
        }
      }

      // The repository locks inventory rows in a stable order. This prevents
      // competing placements from validating and deducting the same stock at once.
      // Lock the requested products and their inventory records.
      const lockedRows = await this.repo.lockProductsAndInventory(client, productIds);

      // Create a Map for quickly finding locked product records by product ID.
      const productMap = new Map(lockedRows.map((r) => [Number(r.product_id), r]));

      // Initialize the total order amount before calculating product prices.
      let totalAmount = 0;

      // Initialize the total quantity of all products in the order.
      let totalQuantity = 0;

      // Validate the stock and calculate the order totals for every item.
      for (const it of items) {

        // Find the locked product record for the current order item.
        const prod = productMap.get(it.productId);

        // Reject the order if the product is missing or inactive.
        if (!prod || prod.is_active === false) {
          throw new NotFoundError(`Product #${it.productId} not found.`);
        }

        // Read the currently available stock quantity.
        const avail = Number(prod.stock_quantity);

        // Check whether the available stock can satisfy the requested quantity.
        if (avail < it.quantity) {
          // Stop placement when the requested stock is not available.
          throw new InsufficientStockError(
            `Sorry, not enough stock for ${prod.product_name} (requested ${it.quantity}, available ${avail}).`,
            { productId: it.productId, requested: it.quantity, available: avail }
          );
        }

        // Add the current item's price multiplied by its quantity to the order total.
        totalAmount += Number(prod.price) * it.quantity;

        // Add the current item's quantity to the overall order quantity.
        totalQuantity += it.quantity;
      }

      // Persist the order and its line details before payment and inventory work;
      // transaction rollback keeps these records from being left partially applied.
      // Select the first normalized item as the primary product for the order.
      const primary = items[0];

      // Create the main order record in the database.
      const order = await this.repo.createOrder(client, {
        customerId: cid,
        primaryProductId: primary.productId,
        totalQuantity,
        totalAmount: Math.round(totalAmount * 100) / 100,
        orderType: tier,
        regionId: rid,
        requestId,
      });

      // Convert each normalized item into an order-detail record.
      const detailEntries = items.map((it) => ({
        productId: it.productId,
        quantity: it.quantity,
        unitPrice: Number(productMap.get(it.productId).price),
      }));

      // Insert all product lines associated with the newly created order.
      await this.repo.insertOrderDetailsBatch(client, order.order_id, detailEntries);

      // Record the simulated payment using the payment service.
      const { payment } = await this.payments.recordPayment(client, {
        orderId: order.order_id,
        customerId: cid,
        amount: order.total_amount,
        paymentMethod,
        idempotencyKey: requestId ? `pay:${requestId}` : `pay:order:${order.order_id}`,


        // Pass the option that controls whether payment failure should be simulated.
        simulateFailure: simulatePaymentFailure,
      });

      // Check whether the payment service reported a failed payment.
      if (payment.status === "FAILED") {
        // A declined simulated payment is recorded as a failed order. The method
        // returns from the transaction, then reports that result as PaymentError.
        // Update the order status because payment authorization was unsuccessful.
        await client.query(
          "UPDATE orders SET status = 'FAILED', updated_at = CURRENT_TIMESTAMP WHERE order_id = $1",
          [order.order_id]
        );

        // Update the in-memory order object to reflect the failed status.
        order.status = "FAILED";

        // Record the failed payment event in the E3 activity history.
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

        // Return the failed payment details so the caller can handle the failure.
        return { order, items, payment, paymentFailed: true };
      }

      // The repository also conditions each deduction on sufficient stock. The
      // row-count check detects a concurrent change or incomplete deduction.
      // Deduct the requested quantities from inventory in one batch operation.
      const deductedRows = await this.repo.deductInventoryBatch(client, items);

      // Verify that every requested product was successfully deducted.
      if (deductedRows.length !== items.length) {
        // Create a Set containing the IDs of products successfully deducted.
        const deductedSet = new Set(deductedRows.map((r) => Number(r.product_id)));

        // Find the first requested product that was not deducted.
        const failedItem = items.find((it) => !deductedSet.has(it.productId));

        // Retrieve the product name for a clearer error message.
        const failedName = failedItem ? productMap.get(failedItem.productId)?.product_name : "product";

        // Report the stock conflict caused by the concurrent inventory change.
        throw new InsufficientStockError(`Concurrent stock conflict for ${failedName}.`);
      }

      // Map the updated inventory rows using their product IDs.
      const updatedByPid = new Map(deductedRows.map((r) => [Number(r.product_id), r]));

      // Prepare an inventory transaction record for every ordered product.
      const txEntries = items.map((it) => {
        // Retrieve the original product information before stock deduction.
        const prod = productMap.get(it.productId);

        // Retrieve the updated inventory information after stock deduction.
        const updatedInv = updatedByPid.get(it.productId);

        // Return the audit details for this product's stock reservation.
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
      // Save all inventory transaction records as one batch.
      await this.repo.recordInventoryTransactionsBatch(client, txEntries);

      // Create low-stock alerts for products whose remaining stock needs attention.
      await this.repo.createLowStockAlertsBatch(
        client,
        // Build the stock alert information for each ordered product.
        items.map((it) => {
          // Retrieve the original product details.
          const prod = productMap.get(it.productId);

          // Retrieve the latest inventory quantity and threshold.
          const updatedInv = updatedByPid.get(it.productId);

          // Return the information required to create a low-stock alert.
          return {
            productId: it.productId,
            productName: prod.product_name,
            stockQuantity: updatedInv.stock_quantity,
            threshold: updatedInv.low_stock_threshold,
          };
        })
      );

      // Record the successful stock validation and payment in the activity log.
      await this.repo.logActivity(client, {
        engine: "E3",
        action: "ORDER_STOCK_VALIDATED",
        entityType: "ORDER",
        entityId: order.order_id,
        actorId: cid,
        message: `Validated stock & recorded simulated payment (${payment.transaction_ref}) for Order #${order.order_id}`,
        metadata: { tier, regionId: rid, itemCount: items.length, totalQuantity, totalAmount: Number(order.total_amount) },
      });

      // Return the order, normalized items, and payment information.
      return {
        order,
        items,
        payment,
      };
    });

    // Check whether the transaction returned a failed-payment result.
    if (result.paymentFailed) {
      // Convert the failed payment result into a PaymentError for the caller.
      throw new PaymentError("Simulated payment authorization declined.", {
        order: result.order,
        payment: result.payment,
      });
    }

    // Return the successfully processed order placement result.
    return result;
  }

  /**
   * E2 -> E3 integration contract: reserve warehouse stock for a chosen plan.
   */
  // Reserve warehouse inventory according to the allocation plan received from E2.
  async reserve(orderId, plan) {
    // Handle reservation errors so the integration can return a structured result.
    try {
      // Reservation helper performs the warehouse plan operation on the same
      // transaction client; activity logging commits or rolls back with it.
      // Start a transaction for the warehouse stock reservation.
      return await runInTransaction(this.pool, async (client) => {
        // Ask the reservation manager to reserve stock for the selected plan.
        const res = await this.reservations.reservePlan(client, Number(orderId), plan);

        // Return immediately when the reservation manager reports failure.
        if (!res.ok) {
          return res;
        }

        // Record the successful warehouse stock reservation in the activity log.
        await this.repo.logActivity(client, {
          engine: "E3",
          action: "WAREHOUSE_STOCK_RESERVED",
          entityType: "ORDER",
          entityId: orderId,
          message: `Reserved warehouse stock for Order #${orderId} (round ${plan.round || 1}, plan rank ${plan.rank || 1})`,
          metadata: { round: plan.round || 1, rank: plan.rank || 1, idempotent: res.idempotent },
        });

        // Return the reservation result to the caller.
        return res;
      });
    } catch (err) {
      // This integration method reports operational failures using its result shape.
      // Print the reservation error to the server console for debugging.
      console.error("E3 reserve error:", err.message);

      // Return the error in a structured object instead of throwing it further.
      return { ok: false, error: err.message };
    }
  }

  /**
   * E2 -> E3 integration contract: release warehouse stock of a failed/reallocated plan.
   */
  // Release reserved warehouse stock when a plan fails or is reallocated.
  async release(orderId, plan) {
    // Catch operational errors and return them using the integration result format.
    try {
      // Releasing warehouse reservations and recording a release event are atomic.
      // Execute the release operation inside a database transaction.
      return await runInTransaction(this.pool, async (client) => {
        // Ask the reservation manager to release stock for the specified plan.
        const res = await this.reservations.releasePlan(client, Number(orderId), plan);

        // Log the release only when one or more reservations were released.
        if (res.releasedCount > 0) {
          // Record the warehouse stock release in the E3 activity history.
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

        // Return the reservation release result.
        return res;
      });
    } catch (err) {
      // Preserve the E2 integration contract by returning the failure as data.
      // Print the release error to help identify operational problems.
      console.error("E3 release error:", err.message);

      // Return the error as a structured result for the calling service.
      return { ok: false, error: err.message };
    }
  }

  /**
   * Confirm active reservations when a warehouse shipment moves to SHIPPED.
   */
  // Confirm warehouse reservations after shipment processing.
  async confirmShipmentReservation(orderId, warehouseId, { actorId = null } = {}) {
    // Convert the order ID into a number.
    const oid = Number(orderId);

    // Convert the warehouse ID into a number.
    const wid = Number(warehouseId);

    // Validate that both IDs are positive integers.
    if (!Number.isInteger(oid) || oid <= 0 || !Number.isInteger(wid) || wid <= 0) {
      // Reject the request when either ID is invalid.
      throw new ValidationError("Valid orderId and warehouseId are required.");
    }

    // Confirm reservation state and its activity record together.
    // Execute confirmation and activity logging within one transaction.
    return runInTransaction(this.pool, async (client) => {
      // Confirm reservations associated with this order and warehouse.
      const res = await this.reservations.confirmByOrderAndWarehouse(client, oid, wid);

      // Write an activity entry only when reservations were confirmed.
      if (res.confirmedCount > 0) {
        // Record the confirmed warehouse reservations in the activity log.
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

      // Return the confirmation result to the caller.
      return res;
    });
  }

  /**
   * Cancel an order idempotently:
   */

  // Cancel an order and safely restore its reserved inventory and payment.
  async cancelOrder(orderId, reason = "Cancelled", { actorId = null, throwOnBlocked = false, transactionClient = null, preloadedOrder = null } = {}) {
    // Convert the supplied order ID into a number.
    const id = Number(orderId);

    // Verify that the order ID is a positive integer.
    if (!Number.isInteger(id) || id <= 0) {
      throw new ValidationError("Valid orderId is required.");
    }

    // Catch errors so the method can return or throw according to its options.
    try {
      // Reuse a caller's transaction when supplied (for example refund approval);
      // otherwise the cancellation work runs in its own transaction.
      // Define the cancellation workflow so it can use an existing transaction.
      const cancelWithinTransaction = async (client) => {
        // Use the supplied order or lock the order row in the database.
        const order = preloadedOrder || (await this.repo.lockOrderForUpdate(client, id));

        // Stop cancellation if the order does not exist.
        if (!order) {
          throw new NotFoundError(`Order #${id} not found.`);
        }

        // Check whether the order has already been cancelled.
        if (order.status === "CANCELLED") {
          // Retrieve the existing payment for the already-cancelled order.
          const existingPay = await this.payments.getByOrderId(client, id);

          // Return the existing result without restoring stock again.
          return { ok: true, alreadyCancelled: true, order, payment: existingPay };
        }

        // Do not allow cancellation when payment has already failed.
        if (order.status === "FAILED") {
          throw new ConflictError("Cannot cancel an order whose payment failed.");
        }

        // Prevent cancellation after the order has shipped or been delivered.
        if (order.status === "SHIPPED" || order.status === "DELIVERED") {
          throw new ConflictError(`Cannot cancel an order that has already ${order.status.toLowerCase()}.`);
        }

        // Check if any non-failed shipment is already PACKED or SHIPPED
        // Retrieve and lock all active shipment records for this order.
        const shipRes = await client.query(
          `SELECT shipment_id, warehouse_id, status
           FROM shipment
           WHERE order_id = $1 AND status NOT IN ('FAILED', 'CANCELLED')
           FOR UPDATE`,
          [id]
        );

        // Keep only shipments that have reached packing or shipping.
        const lockedShipments = shipRes.rows.filter((s) => s.status === "PACKED" || s.status === "SHIPPED");

        // Reject cancellation when warehouse processing has started and blocking is enabled.
        if (lockedShipments.length > 0 && throwOnBlocked) {
          throw new ConflictError("Cannot cancel order after warehouse packing or shipping has started.");
        }

        // Update the order status and store the cancellation reason.
        await client.query(
          `UPDATE orders
           SET status = 'CANCELLED',
               cancellation_reason = $2,
               updated_at = CURRENT_TIMESTAMP
           WHERE order_id = $1`,
          [id, reason]
        );

        // Batch-cancel active shipments and release their E2 pending workload counts
        // Process shipment cancellation only when active shipment records exist.
        if (shipRes.rows.length > 0) {
          // Extract the shipment IDs that must be cancelled.
          const shipmentIds = shipRes.rows.map((s) => Number(s.shipment_id));

          // Update all selected shipment records to CANCELLED.
          await client.query(
            `UPDATE shipment SET status = 'CANCELLED' WHERE shipment_id = ANY($1::int[])`,
            [shipmentIds]
          );

          // Create a Map to count cancelled shipments for each warehouse.
          const whCounts = new Map();

          // Count the number of affected shipments per warehouse.
          for (const s of shipRes.rows) {
            // Convert the warehouse ID into a number.
            const wid = Number(s.warehouse_id);

            // Increase the cancellation count for this warehouse.
            whCounts.set(wid, (whCounts.get(wid) || 0) + 1);
          }

          // Collect all warehouse IDs that have affected shipments.
          const whIds = [...whCounts.keys()];

          // Collect the corresponding number of workload reductions.
          const whDeltas = whIds.map((wid) => whCounts.get(wid));

          // Reduce the pending order workload for each affected warehouse.
          await client.query(
            `UPDATE e2_workload ew
             SET pending_orders = GREATEST(ew.pending_orders - u.dec_count, 0)
             FROM UNNEST($1::int[], $2::int[]) AS u(warehouse_id, dec_count)
             WHERE ew.warehouse_id = u.warehouse_id`,
            [whIds, whDeltas]
          );
        }

        // Mark active order allocation plans as failed because the order is cancelled.
        await client.query(
          `UPDATE order_allocation
           SET status = 'FAILED'
           WHERE order_id = $1 AND status IN ('PLANNED', 'RESERVED', 'ACTIVE')`,
          [id]
        );

        // 1. Restore any still-active warehouse reservations
        // Restore warehouse stock that was reserved for this order.
        const whRestored = await this.reservations.restoreAllActiveForOrder(client, id);

        // 2. Restore central inventory ONLY if deducted/reserved and not already restored
        // Retrieve the individual product details belonging to this order.
        const details = await this.repo.getOrderDetails(client, id);

        // Use order details when available; otherwise use the order's primary product.
        const lineItems =
          details.length > 0
            ? details
            : order.product_id && order.quantity
              ? [{ product_id: order.product_id, quantity: order.quantity }]
              : [];

        // Extract all product IDs that may need their inventory restored.
        const productIds = lineItems.map((d) => Number(d.product_id));

        // Lock the related inventory records when product IDs are available.
        const invRows = productIds.length ? await this.repo.lockProductsAndInventory(client, productIds) : [];

        // Create a Map for quickly finding inventory records by product ID.
        const invMap = new Map(invRows.map((r) => [Number(r.product_id), r]));

        // Track how many inventory lines are successfully restored.
        let invRestoredCount = 0;

        // Check whether this order previously created a stock reservation transaction.
        const hadPreReserve = await this.repo.hasOrderReserveTransaction(client, id);

        // Restore central inventory only when a reservation or warehouse restoration occurred.
        if (lineItems.length > 0 && (hadPreReserve || whRestored > 0)) {
          // Generate unique idempotency keys for each product restoration.
          const restoreKeys = lineItems.map((it) => `inv_restore:o${id}:p${Number(it.product_id)}`);

          // Retrieve keys that have already been used for inventory restoration.
          const existingKeys = await this.repo.findExistingIdempotencyKeys(client, restoreKeys);

          // Prepare only the product lines that have not already been restored.
          const toRestore = lineItems
            // Convert each order detail into the restoration request format.
            .map((it) => ({
              productId: Number(it.product_id),
              quantity: Number(it.quantity),
              key: `inv_restore:o${id}:p${Number(it.product_id)}`,
            }))
            // Skip records whose restoration key already exists.
            .filter((it) => !existingKeys.has(it.key));

          // Continue only when there are products that still need restoration.
          if (toRestore.length > 0) {
            // Restore all eligible product quantities in the inventory database.
            const restoredInvRows = await this.repo.restoreInventoryBatch(client, toRestore);

            // Map the updated inventory records using their product IDs.
            const restoredMap = new Map(restoredInvRows.map((r) => [Number(r.product_id), r]));

            // Build audit transaction records for the restored products.
            const txEntries = toRestore.map((it) => {
              // Retrieve the inventory record before restoration.
              const currentInv = invMap.get(it.productId);

              // Read the previous stock quantity, or use zero if unavailable.
              const prevStock = currentInv ? Number(currentInv.stock_quantity) : 0;

              // Retrieve the updated inventory record after restoration.
              const updated = restoredMap.get(it.productId);

              // Return the inventory restoration audit information.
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

            // Save the inventory restoration audit records.
            await this.repo.recordInventoryTransactionsBatch(client, txEntries);

            // Store the number of inventory lines restored.
            invRestoredCount = toRestore.length;
          }
        }

        // 3. Process idempotent refund
        // Process the refund while preventing duplicate refund transactions.
        const refundResult = await this.refunds.processRefund(client, { orderId: id, reason });

        // Record the cancellation, stock restoration, and refund in the activity log.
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

        // Return the final cancellation, restoration, and refund details.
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

      // Reuse the provided transaction client or create a new transaction.
      return transactionClient
        ? await cancelWithinTransaction(transactionClient)
        : await runInTransaction(this.pool, cancelWithinTransaction);
    } catch (err) {
      // Validation, missing-order, and conflict errors remain exceptions. Other
      // operational errors are logged and returned unless the caller requested
      // blocked cancellation errors to be thrown.
      // Re-throw errors that must be handled by the calling service.
      if (throwOnBlocked || err instanceof NotFoundError || err instanceof ConflictError || err instanceof ValidationError) {
        throw err;
      }

      // Log unexpected cancellation errors for debugging.
      console.error("E3 cancelOrder error:", err.message);

      // Return a structured failure response for other operational errors.
      return { ok: false, error: err.message };
    }
  }

  /**
   * Staff/Admin stock adjustment or restock on a specific warehouse, keeping central inventory synchronized.
   */



  // Adjust or restock a product's quantity at a specific warehouse.
  // The central inventory total is synchronized with warehouse stock.
  async adjustWarehouseStock({ productId, warehouseId, quantityDelta, actorId = null, note = "Manual stock adjustment", txType = null }) {
    // Convert the product ID into a number.
    const pid = Number(productId);

    // Convert the warehouse ID into a number.
    const wid = Number(warehouseId);

    // Convert the stock change into a number.
    const delta = Number(quantityDelta);

    // Ensure that the product ID is a positive integer.
    if (!Number.isInteger(pid) || pid <= 0) throw new ValidationError("Valid productId is required.");

    // Ensure that the warehouse ID is a positive integer.
    if (!Number.isInteger(wid) || wid <= 0) throw new ValidationError("Valid warehouseId is required.");

    // Ensure that the quantity change is a non-zero integer.
    if (!Number.isInteger(delta) || delta === 0) throw new ValidationError("Non-zero integer quantityDelta is required.");

    // Determine the transaction type from the supplied value or quantity direction.
    // Positive changes are restocks; negative changes are adjustments.
    const resolvedType = txType || (delta > 0 ? "RESTOCK" : "ADJUSTMENT");

    // Run the stock update and related records in one database transaction.
    return runInTransaction(this.pool, async (client) => {
      // Lock the product and its central inventory record.
      const prodRows = await this.repo.lockProductsAndInventory(client, [pid]);

      // Stop if the requested product does not exist.
      if (prodRows.length === 0) throw new NotFoundError(`Product #${pid} not found.`);

      // Select the locked product record.
      const prod = prodRows[0];

      // Check whether the requested warehouse exists.
      const whRes = await client.query(`SELECT warehouse_id, name FROM warehouse WHERE warehouse_id = $1`, [wid]);

      // Stop if the warehouse ID is not found.
      if (whRes.rowCount === 0) throw new NotFoundError(`Warehouse #${wid} not found.`);

      // Lock the stock record for this product and warehouse combination.
      const wsRows = await this.repo.lockWarehouseStockPairs(client, [{ warehouseId: wid, productId: pid }]);

      // Read the current warehouse stock, using zero if no record exists.
      const prevWh = wsRows.length > 0 ? Number(wsRows[0].quantity_available) : 0;

      // Calculate the warehouse stock after applying the requested change.
      const nextWh = prevWh + delta;

      // Prevent a stock adjustment from making warehouse inventory negative.
      if (nextWh < 0) {
        throw new InsufficientStockError(`Warehouse stock cannot become negative (current ${prevWh}, delta ${delta}).`);
      }

      // Insert the warehouse stock record or update it if the pair already exists.
      await client.query(
        `INSERT INTO warehouse_stock (warehouse_id, product_id, quantity_available, reserved_quantity)
         VALUES ($1, $2, $3, 0)
         ON CONFLICT (warehouse_id, product_id)
         DO UPDATE SET quantity_available = $3, updated_at = CURRENT_TIMESTAMP`,
        [wid, pid, nextWh]
      );

      // Recalculate central inventory using the warehouse stock totals.
      const synced = await this.repo.syncInventoryFromWarehouseTotals(client, pid);

      // Save an audit transaction describing the stock adjustment.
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

      // If stock is above its low-stock threshold, resolve existing low-stock alerts.
      if (synced && Number(synced.stock_quantity) > Number(synced.low_stock_threshold)) {
        await this.repo.resolveLowStockAlerts(client, pid, actorId);

      // Otherwise, create or maintain a low-stock alert when inventory is low.
      } else if (synced) {
        await this.repo.createLowStockAlertIfNeeded(client, {
          productId: pid,
          productName: prod.product_name,
          stockQuantity: synced.stock_quantity,
          threshold: synced.low_stock_threshold,
        });
      }

      // Record the stock adjustment in the E3 activity log.
      await this.repo.logActivity(client, {
        engine: "E3",
        action: resolvedType,
        entityType: "PRODUCT",
        entityId: pid,
        actorId,
        message: `${resolvedType}: ${delta > 0 ? "+" : ""}${delta} unit(s) for ${prod.product_name} at ${whRes.rows[0].name}`,
        metadata: { productId: pid, warehouseId: wid, previousWhStock: prevWh, newWhStock: nextWh, totalStock: synced?.stock_quantity },
      });

      // Return the product, warehouse, previous stock, updated stock, and synchronized inventory.
      return {
        productId: pid,
        warehouseId: wid,
        previousWarehouseStock: prevWh,
        newWarehouseStock: nextWh,
        inventory: synced,
      };
    });
  }

  // Retrieve inventory information for all products or for one selected product.
  async getInventoryOverview(productId = null) {
    // Prepare the values used by the optional SQL filter.
    const params = [];

    // Start with no WHERE condition, meaning all products are included.
    let where = "";

    // Add a product filter only when a product ID was supplied.
    if (productId != null) {
      // Add the product ID as a parameter instead of inserting it into SQL text.
      params.push(Number(productId));

      // Filter the results to the selected product.
      where = "WHERE p.product_id = $1";
    }

    // This read combines central totals with per-warehouse stock and exposes
    // whether the central available-stock total matches the warehouse sum.
    // Query product, inventory, and warehouse details from the database.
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

    // Return the inventory overview rows produced by the database query.
    return prodRes.rows;
  }

  // Retrieve the inventory overview for one specific product.
  async getProductInventory(productId) {
    // Convert the supplied product ID into a number.
    const pid = Number(productId);

    // Validate that the product ID is a positive integer.
    if (!Number.isInteger(pid) || pid <= 0) throw new ValidationError("Valid productId is required.");

    // Reuse the inventory overview method with the selected product ID.
    const rows = await this.getInventoryOverview(pid);

    // Report an error if the product has no inventory record.
    if (rows.length === 0) throw new NotFoundError(`Inventory for product #${pid} not found.`);

    // Return the first and only matching product record.
    return rows[0];
  }

  // Retrieve inventory transaction history with optional filters and pagination.
  async getTransactions({ productId = null, orderId = null, txType = null, limit = 100, offset = 0 } = {}) {
    // Store SQL filter conditions separately from their parameter values.
    const conditions = [];

    // Store values that will be safely passed to the SQL query.
    const params = [];

    // Add a product filter when a product ID is provided.
    if (productId) {
      // Add the product ID as a parameter.
      params.push(Number(productId));

      // Create a condition using the position of the latest parameter.
      conditions.push(`t.product_id = $${params.length}`);
    }

    // Add an order filter when an order ID is provided.
    if (orderId) {
      // Add the order ID to the parameter list.
      params.push(Number(orderId));

      // Create the corresponding order filter condition.
      conditions.push(`t.order_id = $${params.length}`);
    }

    // Add a transaction-type filter when a type is provided.
    if (txType) {
      // Normalize the transaction type to uppercase.
      params.push(String(txType).trim().toUpperCase());

      // Create the transaction-type filter condition.
      conditions.push(`t.tx_type = $${params.length}`);
    }

    // Keep the requested page size between 1 and 500 records.
    params.push(Math.min(Math.max(Number(limit) || 100, 1), 500));

    // Remember the parameter position used for the LIMIT value.
    const limitIdx = params.length;

    // Ensure that the offset is not negative.
    params.push(Math.max(Number(offset) || 0, 0));

    // Remember the parameter position used for the OFFSET value.
    const offsetIdx = params.length;

    // Combine all filters, or use an empty string when no filters are supplied.
    const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";

    // Retrieve transaction history together with related product and warehouse names.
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

    // Return the transaction records retrieved from the database.
    return r.rows;
  }

  // Retrieve stock reservation history with optional order and status filters.
  async getReservations({ orderId = null, status = null, limit = 100, offset = 0 } = {}) {
    // Store the SQL filter conditions.
    const conditions = [];

    // Store the values used by the SQL query.
    const params = [];

    // Add an order filter when an order ID is supplied.
    if (orderId) {
      // Add the order ID to the parameter list.
      params.push(Number(orderId));

      // Filter reservations belonging to the selected order.
      conditions.push(`sr.order_id = $${params.length}`);
    }

    // Add a reservation-status filter when a status is supplied.
    if (status) {
      // Normalize the status value to uppercase.
      params.push(String(status).toUpperCase());

      // Filter reservations by their current status.
      conditions.push(`sr.status = $${params.length}`);
    }

    // Restrict the number of returned records to a maximum of 500.
    params.push(Math.min(Math.max(Number(limit) || 100, 1), 500));

    // Store the parameter position for the LIMIT clause.
    const limitIdx = params.length;

    // Prevent the pagination offset from becoming negative.
    params.push(Math.max(Number(offset) || 0, 0));

    // Store the parameter position for the OFFSET clause.
    const offsetIdx = params.length;

    // Build the WHERE clause only when at least one filter exists.
    const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";

    // Retrieve reservation records with their related warehouse and product names.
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

    // Return the matching reservation records.
    return r.rows;
  }

  // Retrieve administrative inventory alerts.
  async getAlerts({ includeResolved = false } = {}) {
    // By default, retrieve only unresolved alerts.
    // If requested, include both resolved and unresolved alerts.
    const where = includeResolved ? "" : "WHERE a.is_resolved = FALSE";

    // Retrieve alert details together with product and warehouse names.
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

    // Return the alert records retrieved from the database.
    return r.rows;
  }

  // Mark a specific administrative alert as resolved.
  async resolveAlert(alertId, actorId = null) {
    // Convert the supplied alert ID into a number.
    const id = Number(alertId);

    // Validate that the alert ID is a positive integer.
    if (!Number.isInteger(id) || id <= 0) throw new ValidationError("Valid alertId is required.");

    // Update the alert and record who resolved it and when.
    const r = await this.pool.query(
      `UPDATE admin_alerts
       SET is_resolved = TRUE, resolved_by = $2, resolved_at = CURRENT_TIMESTAMP
       WHERE alert_id = $1
       RETURNING *`,
      [id, actorId]
    );

    // Report an error when the requested alert does not exist.
    if (r.rowCount === 0) throw new NotFoundError(`Alert #${id} not found.`);

    // Return the updated alert record.
    return r.rows[0];
  }
}

// Export the InventoryService class and the order-item normalization helper
// so other backend modules can import and use them.
module.exports = { InventoryService, normalizeOrderItems };
