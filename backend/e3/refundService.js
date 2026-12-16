
"use strict";

// Enable strict mode to enforce safer JavaScript coding practices.
// It helps detect undeclared variables and other common programming errors.

// Import Node.js crypto module.
// This module is used to generate random transaction reference values for refunds.
const crypto = require("crypto");

// Import ConflictError and NotFoundError from the centralized error module.
// ConflictError represents an operation that cannot proceed because of the current state.
// NotFoundError represents a requested refund record that does not exist.
const { ConflictError, NotFoundError } = require("./errors");

/**
 * Simulated Refund Service (E3).
 *
 * This service manages simulated refund operations for the E3 inventory engine.
 * It supports refund creation, rejection, and processing.
 * It prevents duplicate refund records for the same order.
 * It also checks whether an active exchange exists before allowing a refund.
 */

// Define the RefundService class.
// This class contains methods for handling customer refund operations.
class RefundService {

  // Define an asynchronous helper method to check for an active exchange.
  // client represents the database connection or transaction client.
  // orderId identifies the order whose exchange status must be checked.
  async _hasActiveExchange(client, orderId) {

    // Execute a SELECT query to check whether an exchange record exists.
    // SELECT 1 retrieves a simple existence value instead of all exchange columns.
    // The query checks exchanges belonging to the specified order.
    // Only exchanges in the listed active or completed states are considered.
    // LIMIT 1 stops the search after finding the first matching record.
    const r = await client.query(
      `SELECT 1 FROM exchanges WHERE order_id = $1 AND status IN ('PENDING', 'APPROVED', 'ALLOCATED', 'COMPLETED') LIMIT 1`,

      // Pass the order ID into the SQL query placeholder.
      [orderId]
    );

    // Return true when at least one matching exchange record exists.
    // Return false when no matching exchange record is found.
    return r.rowCount > 0;
  }

  // Define an asynchronous method to create a customer refund request.
  // client is the database client used for executing SQL queries.
  // The object contains the order ID, refund reason, and optional refund amount.
  // A default reason is provided when the caller does not specify one.
  // A null amount means the full payment amount will be considered.
  async requestRefund(client, {
    orderId,
    reason = "Customer requested a refund",
    amount = null
  }) {

    // Retrieve the payment record associated with the specified order.
    // FOR UPDATE locks the selected row until the surrounding transaction ends.
    // This helps prevent conflicting payment updates during refund processing.
    const paymentRes = await client.query(
      `SELECT payment_id, amount, status FROM payments WHERE order_id = $1 FOR UPDATE`,

      // Pass the order ID used to locate the payment record.
      [orderId]
    );

    // Check whether the payment query returned any matching records.
    if (paymentRes.rows.length === 0) {

      // Stop the refund request because the order has no payment record.
      throw new ConflictError("This order has no payment record to refund.");
    }

    // Store the first matching payment record in the payment variable.
    const payment = paymentRes.rows[0];

    // Verify that the payment has been successfully completed.
    if (payment.status !== "PAID") {

      // Reject refund requests for payments that are not in the PAID state.
      // Include the current payment status in the error message.
      throw new ConflictError(`Only PAID orders can request a refund (payment is ${payment.status}).`);
    }

    // Call the helper method to check whether the order has an active exchange.
    const activeExchange = await this._hasActiveExchange(client, orderId);

    // Check the result of the active exchange lookup.
    if (activeExchange) {

      // Prevent creating a refund when an exchange has already been selected.
      throw new ConflictError("An exchange has been chosen for this order; a refund cannot be created.");
    }

    // Search for an existing refund record associated with the order.
    // FOR UPDATE locks the existing refund row when one is found.
    const existing = await client.query(
      `SELECT refund_id, payment_id, order_id, amount, reason, status, refund_ref, created_at
       FROM refunds WHERE order_id = $1 FOR UPDATE`,

      // Pass the order ID to locate its existing refund.
      [orderId]
    );

    // Check whether the order already has a refund record.
    if (existing.rows.length > 0) {

      // Store the existing refund record for further status checks.
      const refund = existing.rows[0];

      // Check whether the existing refund request is still pending.
      if (refund.status === "PENDING") {

        // Do not create another refund request.
        // Return the existing record and indicate that it was already requested.
        return {
          requested: false,
          alreadyRequested: true,
          refund
        };
      }

      // Check whether the refund has already been completed.
      if (refund.status === "COMPLETED") {

        // Prevent another refund request for an already completed refund.
        throw new ConflictError("A refund has already been completed for this order.");
      }

      // If the existing request is not pending or completed,
      // allow the existing FAILED refund record to be retried.
      // Generate a new unique reference for the retry operation.
      const refundRef = `SIM-REF-${orderId}-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;

      // Update the existing refund record instead of inserting another row.
      // Change its status back to PENDING.
      // Update the reason and transaction reference.
      // RETURNING retrieves the updated refund information.
      const retried = await client.query(
        `UPDATE refunds SET status = 'PENDING', reason = $2, refund_ref = $3
         WHERE refund_id = $1
         RETURNING refund_id, payment_id, order_id, amount, reason, status, refund_ref, created_at`,

        // Supply the existing refund ID, new reason, and new refund reference.
        [refund.refund_id, reason, refundRef]
      );

      // Return the updated refund record.
      // requested indicates that the retry request was accepted.
      // retried indicates that an existing refund record was reused.
      return {
        requested: true,
        retried: true,
        refund: retried.rows[0]
      };
    }

    // Convert the original payment amount into a JavaScript number.
    // This represents the maximum amount that can be refunded.
    const maxAmount = Number(payment.amount);

    // Determine the refund amount.
    // If amount is null or undefined, use the full payment amount.
    // Otherwise, convert the requested amount into a number.
    // Math.max prevents a negative refund amount.
    // Math.min prevents a refund greater than the original payment.
    const refundAmount = amount == null
      ? maxAmount
      : Math.min(Math.max(Number(amount), 0), maxAmount);

    // Generate a unique simulated refund reference.
    // Four random bytes are converted into uppercase hexadecimal characters.
    // The order ID is included to make the reference easier to associate with the order.
    const refundRef = `SIM-REF-${orderId}-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;

    // Insert a new refund record into the PostgreSQL refunds table.
    // The new refund starts with PENDING status.
    // ON CONFLICT (order_id) DO NOTHING prevents duplicate refund rows for the same order.
    // RETURNING retrieves the newly created refund information.
    const created = await client.query(
      `INSERT INTO refunds (payment_id, order_id, amount, reason, status, refund_ref)
       VALUES ($1, $2, $3, $4, 'PENDING', $5)
       ON CONFLICT (order_id) DO NOTHING
       RETURNING refund_id, payment_id, order_id, amount, reason, status, refund_ref, created_at`,

      // Supply all values required by the INSERT query.
      [
        payment.payment_id, // $1: Payment record identifier.
        orderId,             // $2: Order identifier.
        refundAmount,        // $3: Calculated refund amount.
        reason,              // $4: Reason for requesting the refund.
        refundRef            // $5: Generated refund reference.
      ]
    );

    // Check whether the INSERT operation failed to create a new refund row.
    // This can happen when another request creates the refund first.
    if (created.rowCount === 0) {

      // Retrieve the refund record that may have been created by the competing request.
      // FOR UPDATE locks the matching record for the current transaction.
      const raced = await client.query(
        `SELECT refund_id, payment_id, order_id, amount, reason, status, refund_ref, created_at
         FROM refunds WHERE order_id = $1 FOR UPDATE`,

        // Search for the refund using the order ID.
        [orderId]
      );

      // Return the existing refund record when available.
      // requested: false indicates that this request did not create a new record.
      // alreadyRequested: true indicates that the order already has a refund request.
      // The null fallback is used if no record is returned.
      return {
        requested: false,
        alreadyRequested: true,
        refund: raced.rows[0] || null
      };
    }

    // Return the newly inserted refund record.
    // requested: true indicates that the request was accepted.
    // alreadyRequested: false indicates that no previous refund record was reused.
    return {
      requested: true,
      alreadyRequested: false,
      refund: created.rows[0]
    };
  }

  // Define an asynchronous method to reject a pending refund request.
  // client is the database connection or transaction client.
  // refundId identifies the refund request to reject.
  // reason contains the rejection explanation.
  // A default rejection reason is provided when none is supplied.
  async rejectRequest(client, refundId, reason = "Refund request rejected by staff") {

    // Retrieve the refund ID, associated order ID, and current refund status.
    // FOR UPDATE locks the matching refund record during the transaction.
    const existing = await client.query(
      `SELECT refund_id, order_id, status FROM refunds WHERE refund_id = $1 FOR UPDATE`,

      // Pass the refund ID into the SQL query.
      [refundId]
    );

    // Check whether the specified refund request exists.
    if (existing.rows.length === 0)

      // Throw NotFoundError when the requested refund record does not exist.
      throw new NotFoundError(`Refund #${refundId} not found.`);

    // Verify that the refund request is currently in the PENDING state.
    if (existing.rows[0].status !== "PENDING") {

      // Reject attempts to reject a refund that is not pending.
      throw new ConflictError("Only PENDING refund requests can be rejected.");
    }

    // Update the refund record to FAILED.
    // Store the supplied rejection reason.
    // RETURNING retrieves the updated refund details.
    const result = await client.query(
      `UPDATE refunds SET status = 'FAILED', reason = $2 WHERE refund_id = $1
       RETURNING refund_id, payment_id, order_id, amount, reason, status, refund_ref, created_at`,

      // Provide the refund ID and rejection reason to the UPDATE query.
      [refundId, reason]
    );

    // Return the updated refund record after rejection.
    return result.rows[0];
  }

  // Define an asynchronous method to process and complete a refund.
  // client is the database client used for the refund transaction.
  // orderId identifies the order being refunded.
  // reason describes why the refund is being processed.
  // amount optionally specifies a partial refund amount.
  async processRefund(client, {
    orderId,
    reason = "Order cancelled",
    amount = null
  }) {

    // Check whether a refund record already exists for this order.
    // This helps prevent duplicate refunds during repeated cancellation requests.
    // FOR UPDATE locks the matching refund record during the transaction.
    const existingRefund = await client.query(
      `SELECT refund_id, payment_id, order_id, amount, reason, status, refund_ref, created_at
       FROM refunds
       WHERE order_id = $1
       FOR UPDATE`,

      // Pass the order ID to identify its refund record.
      [orderId]
    );

    // Store the first existing refund record.
    // If no record exists, assign null.
    const refundRecord = existingRefund.rows[0] || null;

    // Check whether the refund has already been completed.
    // Optional chaining safely accesses the status when a refund record exists.
    if (refundRecord?.status === "COMPLETED") {

      // Do not process a completed refund again.
      // Return the existing record and indicate that no new refund occurred.
      return {
        refunded: false,
        alreadyRefunded: true,
        refund: refundRecord
      };
    }

    // Retrieve the payment record associated with the order.
    // FOR UPDATE locks the payment row to protect it during refund processing.
    const paymentRes = await client.query(
      `SELECT payment_id, amount, status
       FROM payments
       WHERE order_id = $1
       FOR UPDATE`,

      // Supply the order ID used to find the payment.
      [orderId]
    );

    // Check whether a payment record exists for the specified order.
    if (paymentRes.rows.length === 0) {

      // Return without processing a refund when no payment exists.
      // NO_PAYMENT_RECORD identifies the reason for not processing.
      return {
        refunded: false,
        reason: "NO_PAYMENT_RECORD",
        refund: null
      };
    }

    // Store the matching payment record for subsequent validation.
    const payment = paymentRes.rows[0];

    // Check whether the payment has already been marked as REFUNDED.
    if (payment.status === "REFUNDED") {

      // Prevent processing another refund for an already refunded payment.
      return {
        refunded: false,
        alreadyRefunded: true,
        refund: refundRecord
      };
    }

    // Verify that the payment status is PAID.
    if (payment.status !== "PAID") {

      // Do not process refunds for payments that are not PAID.
      // Include the current payment status in the returned reason.
      return {
        refunded: false,
        reason: `PAYMENT_STATUS_${payment.status}`,
        refund: null
      };
    }

    // Check whether an active exchange exists for the same order.
    // Await ensures the exchange lookup finishes before proceeding.
    if (await this._hasActiveExchange(client, orderId)) {

      // Stop refund processing when an exchange is already active.
      return {
        refunded: false,
        reason: "EXCHANGE_ACTIVE",
        refund: null
      };
    }

    // Convert the original payment amount into a numeric value.
    // This value represents the maximum refundable amount.
    const maxAmount = Number(payment.amount);

    // Calculate the amount to refund.
    // Use the full payment amount when no specific amount is provided.
    // Otherwise, restrict the requested amount to the range from zero
    // through the maximum original payment amount.
    const refundAmount = amount == null
      ? maxAmount
      : Math.min(Math.max(Number(amount), 0), maxAmount);

    // Declare a variable to store the final refund record.
    // It will be assigned either the updated or newly inserted refund.
    let refund;

    // Check whether a refund record already exists.
    if (refundRecord) {

      // Update the existing refund record to COMPLETED.
      // Use the newly supplied reason when it is truthy.
      // Otherwise, retain the reason already stored in the existing record.
      // RETURNING retrieves the completed refund information.
      const completed = await client.query(
        `UPDATE refunds SET status = 'COMPLETED', reason = $2 WHERE refund_id = $1
         RETURNING refund_id, payment_id, order_id, amount, reason, status, refund_ref, created_at`,

        // Pass the existing refund ID and the selected refund reason.
        [refundRecord.refund_id, reason || refundRecord.reason]
      );

      // Store the updated refund record in the refund variable.
      refund = completed.rows[0];

    } else {

      // Generate a unique simulated refund reference for a new refund.
      // Four random bytes are converted to uppercase hexadecimal characters.
      const refundRef = `SIM-REF-${orderId}-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;

      // Insert a new refund record directly with COMPLETED status.
      // This path is used when no earlier refund request exists.
      // ON CONFLICT (order_id) DO NOTHING prevents duplicate refund rows.
      // RETURNING retrieves the inserted refund details.
      const refundInsert = await client.query(
        `INSERT INTO refunds (payment_id, order_id, amount, reason, status, refund_ref)
         VALUES ($1, $2, $3, $4, 'COMPLETED', $5)
         ON CONFLICT (order_id) DO NOTHING
         RETURNING refund_id, payment_id, order_id, amount, reason, status, refund_ref, created_at`,

        // Supply the payment ID, order ID, refund amount, reason, and reference.
        [
          payment.payment_id, // $1: Original payment identifier.
          orderId,             // $2: Order identifier.
          refundAmount,        // $3: Calculated refund amount.
          reason,              // $4: Refund reason.
          refundRef            // $5: Generated refund reference.
        ]
      );

      // Check whether the INSERT query created a new refund record.
      if (refundInsert.rowCount === 0) {

        // Retrieve the refund record that may have been created concurrently.
        // FOR UPDATE locks the matching record for this transaction.
        const refetch = await client.query(
          `SELECT refund_id, payment_id, order_id, amount, reason, status, refund_ref, created_at
           FROM refunds WHERE order_id = $1 FOR UPDATE`,

          // Use the order ID to locate the existing refund.
          [orderId]
        );

        // Check whether the refund created by the competing request is completed.
        if (refetch.rows[0]?.status === "COMPLETED") {

          // Return the existing completed refund without creating another refund.
          return {
            refunded: false,
            alreadyRefunded: true,
            refund: refetch.rows[0]
          };
        }

        // Throw a conflict error if the refund record changed unexpectedly
        // while the cancellation and refund operations were being processed.
        throw new ConflictError("The refund record changed while cancellation was being processed.");
      }

      // Store the newly inserted refund record.
      refund = refundInsert.rows[0];
    }

    // Update the original payment record after successful refund processing.
    // Change its payment status to REFUNDED.
    // CURRENT_TIMESTAMP records the update time.
    // The WHERE condition ensures that only the matching payment is updated.
    await client.query(
      `UPDATE payments
       SET status = 'REFUNDED', updated_at = CURRENT_TIMESTAMP
       WHERE payment_id = $1`,

      // Supply the original payment ID to identify the payment record.
      [payment.payment_id]
    );

    // Return the final refund processing result.
    // refunded: true indicates that this operation completed the refund.
    // alreadyRefunded: false indicates that it was not skipped as a duplicate.
    // refund contains the final refund database record.
    return {
      refunded: true,
      alreadyRefunded: false,
      refund
    };
  }
}

// Export the RefundService class.
// Other E3 modules can import this class to create and use refund service instances.
module.exports = { RefundService };
