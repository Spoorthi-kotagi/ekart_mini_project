
"use strict";

// Enable JavaScript strict mode to catch common programming mistakes
// and prevent accidental use of undeclared variables.

// Import Node.js crypto module to generate secure random transaction references.
const crypto = require("crypto");

// Import ValidationError to report invalid payment input data.
const { ValidationError } = require("./errors");

// Create a Set containing all payment methods supported by this service.
// Set provides efficient membership checking using the has() method.
const PAYMENT_METHODS = new Set([
  "SIMULATED_UPI",
  "SIMULATED_CARD",
  "SIMULATED_COD",
  "SIMULATED_EXCHANGE"
]);

/**
 * Simulated Payment Transaction Module (E3).
 *
 * This service demonstrates payment transaction processing.
 * It does not connect to an external payment gateway.
 *
 * Payment records are stored in PostgreSQL.
 * Idempotency prevents duplicate payment records for repeated requests.
 * Database operations use the supplied client.
 *
 * This module is intended for academic demonstration
 * and payment concurrency testing.
 */

// Define the PaymentService class.
// This class contains methods for recording and retrieving payment information.
class PaymentService {

  // Define an asynchronous method to record a payment transaction.
  // The client parameter represents the database client.
  // The destructured object contains the payment details and optional settings.
  async recordPayment(
    client,
    {
      orderId,                         // Unique identifier of the order being paid for.
      customerId,                      // Unique identifier of the customer making the payment.
      amount,                          // Amount to be recorded for the payment.
      paymentMethod = "SIMULATED_UPI", // Default payment method when none is supplied.
      idempotencyKey = null,           // Optional key used to prevent duplicate payment processing.
      simulateFailure = false          // Optional flag used to simulate a failed payment.
    }
  ) {

    // Check whether orderId represents a valid positive integer.
    // Number() converts the supplied value into a number before validation.
    if (!Number.isInteger(Number(orderId)) || Number(orderId) <= 0) {

      // Stop processing and throw a validation error when the order ID is invalid.
      throw new ValidationError("Valid orderId is required for payment.");
    }

    // Check whether customerId represents a valid positive integer.
    if (!Number.isInteger(Number(customerId)) || Number(customerId) <= 0) {

      // Stop processing and report that the customer ID is invalid.
      throw new ValidationError("Valid customerId is required for payment.");
    }

    // Convert the payment amount into a number.
    // Multiply by 100, round to the nearest integer, and divide by 100
    // to retain two decimal places for the payment amount.
    const numericAmount = Math.round(Number(amount) * 100) / 100;

    // Verify that the amount is a finite number and is not negative.
    if (!Number.isFinite(numericAmount) || numericAmount < 0) {

      // Reject the payment when the amount is invalid or negative.
      throw new ValidationError("Payment amount must be non-negative.");
    }

    // Check whether the supplied payment method belongs to the supported Set.
    if (!PAYMENT_METHODS.has(paymentMethod)) {

      // Reject payment methods that are not supported by this service.
      throw new ValidationError("paymentMethod must be SIMULATED_UPI, SIMULATED_CARD, or SIMULATED_COD.");
    }

    // Use the provided idempotency key when available.
    // Otherwise, generate a default key using the order ID.
    // This helps identify repeated payment requests for the same order.
    const effectiveKey = idempotencyKey || `pay:order:${orderId}`;

    // Generate a unique simulated transaction reference.
    // randomBytes(4) generates four random bytes.
    // toString("hex") converts them into hexadecimal characters.
    // toUpperCase() converts the reference characters to uppercase.
    const txRef = `SIM-PAY-${orderId}-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;

    // Determine the initial payment status.
    // If failure simulation is enabled, mark the payment as FAILED.
    // Otherwise, COD payments remain PENDING until collected.
    // All other supported payment methods are marked as PAID.
    const status = simulateFailure
      ? "FAILED"
      : paymentMethod === "SIMULATED_COD"
        ? "PENDING"
        : "PAID";

    // Execute a single INSERT query to create the payment record.
    // ON CONFLICT DO NOTHING prevents duplicate inserts when a unique constraint conflicts.
    // RETURNING retrieves the newly inserted payment details.
    const inserted = await client.query(
      `INSERT INTO payments (order_id, customer_id, amount, currency, payment_method, status, is_simulated, transaction_ref, idempotency_key)
       VALUES ($1, $2, $3, 'INR', $4, $5, TRUE, $6, $7)
       ON CONFLICT DO NOTHING
       RETURNING payment_id, order_id, customer_id, amount, currency, payment_method, status, is_simulated, transaction_ref, created_at`,

      // Supply the values for the PostgreSQL query placeholders in order.
      [
        orderId,       // $1: Order identifier.
        customerId,    // $2: Customer identifier.
        numericAmount, // $3: Validated payment amount.
        paymentMethod, // $4: Selected payment method.
        status,        // $5: Initial payment status.
        txRef,         // $6: Generated transaction reference.
        effectiveKey   // $7: Idempotency key.
      ]
    );

    // Check whether PostgreSQL successfully inserted a new payment record.
    if (inserted.rows.length > 0) {

      // Return the inserted payment details.
      // idempotent: false indicates that this is a new payment record.
      // The failed property is included only when failure simulation is enabled.
      return {
        payment: inserted.rows[0],
        idempotent: false,
        ...(simulateFailure ? { failed: true } : {})
      };
    }

    // If no row was inserted, a database uniqueness conflict occurred.
    // It may be related to the order ID or the idempotency key.
    // Retrieve the existing payment record instead of creating a duplicate.
    const existing = await client.query(
      `SELECT payment_id, order_id, customer_id, amount, currency, payment_method, status, is_simulated, transaction_ref, created_at
       FROM payments
       WHERE order_id = $1 OR idempotency_key = $2
       LIMIT 1`,

      // Provide the order ID and effective idempotency key to the SELECT query.
      [orderId, effectiveKey]
    );

    // Return the existing payment record.
    // idempotent: true indicates that the request did not create a new record.
    return {
      payment: existing.rows[0],
      idempotent: true
    };
  }

// Define an asynchronous method to mark a Cash on Delivery payment as collected.
// The database client and order ID are supplied as arguments.
  async markCodCollected(client, orderId) {

    // Execute an UPDATE query to change the COD payment status.
    // Only payments currently marked as PENDING are updated.
    // CURRENT_TIMESTAMP records the time when the payment is updated.
    // RETURNING retrieves the updated payment information.
    const r = await client.query(
      `UPDATE payments
       SET status = 'PAID', updated_at = CURRENT_TIMESTAMP
       WHERE order_id = $1 AND payment_method = 'SIMULATED_COD' AND status = 'PENDING'
       RETURNING payment_id, order_id, status, payment_method, amount, transaction_ref, updated_at`,

      // Pass the order ID into the SQL query placeholder.
      [orderId]
    );

    // Return the first updated payment record.
    // If no matching payment was updated, return null.
    return r.rows[0] || null;
  }

  // Define an asynchronous method to retrieve payment information by order ID.
  // The db parameter represents the database connection or client.
  async getByOrderId(db, orderId) {

    // Execute a SELECT query to retrieve payment details.
    // The payments table is given the alias p.
    // The refunds table is given the alias rf.
    // LEFT JOIN includes payment information even when no refund exists.
    // Refund fields are retrieved when a matching order refund is available.
    const r = await db.query(
      `SELECT p.payment_id, p.order_id, p.customer_id, p.amount, p.currency, p.payment_method,
              p.status, p.is_simulated, p.transaction_ref, p.created_at, p.updated_at,
              rf.refund_id, rf.amount AS refund_amount, rf.status AS refund_status, rf.refund_ref,
              rf.reason AS refund_reason, rf.created_at AS refunded_at
       FROM payments p
       LEFT JOIN refunds rf ON rf.order_id = p.order_id
       WHERE p.order_id = $1`,

      // Supply the order ID used to find the matching payment.
      [orderId]
    );

    // Return the first matching payment record.
    // Return null when no payment record exists for the specified order.
    return r.rows[0] || null;
  }
}

// Export the PaymentService class.
// Other E3 modules can import this class and create payment service instances.
module.exports = { PaymentService };
