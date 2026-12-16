
"use strict"; // Enable strict mode to catch common JavaScript mistakes.

// Import the custom error class used for transaction-related failures.
const { TransactionError } = require("./errors");

// Store PostgreSQL and network error codes that indicate temporary failures.
const TRANSIENT_PG_CODES = new Set([
  "40001", // serialization_failure
  "40P01", // deadlock_detected
  "08000", // connection_exception
  "08003", // connection_does_not_exist
  "08006", // connection_failure
  "57P01", // admin_shutdown
  "ETIMEDOUT", // Network connection timed out.
  "ECONNRESET", // Network connection was reset.
  "ECONNREFUSED", // Network connection was refused.
]);

// Determine whether an error belongs to the list of temporary failures.
function isTransientError(err) {
  if (!err) return false; // Return false if no error object is provided.
  if (TRANSIENT_PG_CODES.has(err.code)) return true; // Check the main error code.
  if (err.cause && TRANSIENT_PG_CODES.has(err.cause.code)) return true; // Check the underlying cause.
  return false; // Return false if neither error code is recognized.
}

/**
 * Execute `fn(client)` inside a PostgreSQL BEGIN ... COMMIT / ROLLBACK transaction.
 * If `existingClient` is supplied, reuses that transaction without issuing nested BEGIN/COMMIT.
 *
 * This helper centralizes transaction handling for E3 database operations.
 */
async function runInTransaction(pool, fn, { isolationLevel = null, existingClient = null } = {}) {
  // Reuse an existing client when the caller already has an active transaction.
  if (existingClient) {
    return fn(existingClient); // Execute the operation using the existing client.
  }

  // Ensure that a valid database connection pool is available.
  if (!pool || typeof pool.connect !== "function") {
    throw new TransactionError("Database pool is not available for transaction.");
  }

  let client; // Declare a variable to store the acquired database client.
  try {
    client = await pool.connect(); // Request a database connection from the pool.
  } catch (connErr) {
    // Convert connection acquisition failures into a TransactionError.
    throw new TransactionError(`Could not acquire database connection: ${connErr.message}`, connErr);
  }

  let releaseDestroy = false; // Track whether the connection should be destroyed when released.
  try {
    await client.query("BEGIN"); // Start the PostgreSQL transaction.

    // Apply a custom isolation level only when one has been provided.
    if (isolationLevel) {
      await client.query(`SET TRANSACTION ISOLATION LEVEL ${isolationLevel}`);
    }

    const result = await fn(client); // Run the requested database operation.
    await client.query("COMMIT"); // Commit the transaction after successful execution.
    return result; // Return the operation's result to the caller.
  } catch (err) {
    try {
      await client.query("ROLLBACK"); // Roll back database changes when an error occurs.
    } catch {
      // Destroy potentially broken connection on secondary rollback failure
      releaseDestroy = true; // Mark the connection for destruction during release.
    }
    throw err; // Pass the original error back to the caller.
  } finally {
    client.release(releaseDestroy); // Release the connection or destroy it if necessary.
  }
}

/**
 * Retry a transactional operation when PostgreSQL reports a transient serialization/deadlock/connection error.
 *
 * This helper retries only errors identified by isTransientError().
 */
async function withTransientRetry(fn, { maxRetries = 2, baseDelayMs = 20 } = {}) {
  let attempt = 0; // Initialize the retry counter.
  while (true) { // Continue until success or a non-retryable error occurs.
    try {
      return await fn(); // Execute the operation and return its result.
    } catch (err) {
      // Stop retrying if the retry limit is reached or the error is not transient.
      if (attempt >= maxRetries || !isTransientError(err)) {
        throw err; // Propagate the error to the caller.
      }
      attempt += 1; // Increase the retry counter.
      await new Promise((resolve) => setTimeout(resolve, baseDelayMs * attempt)); // Wait before the next attempt.
    }
  }
}

// Export the transaction utilities for use by other E3 modules.
module.exports = {
  runInTransaction, // Export the transaction execution helper.
  withTransientRetry, // Export the transient-error retry helper.
  isTransientError, // Export the transient-error detection helper.
};
