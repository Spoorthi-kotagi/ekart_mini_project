"use strict";

const { TransactionError } = require("./errors");

const TRANSIENT_PG_CODES = new Set([
  "40001", // serialization_failure
  "40P01", // deadlock_detected
  "08000", // connection_exception
  "08003", // connection_does_not_exist
  "08006", // connection_failure
  "57P01", // admin_shutdown
  "ETIMEDOUT",
  "ECONNRESET",
  "ECONNREFUSED",
]);

function isTransientError(err) {
  if (!err) return false;
  if (TRANSIENT_PG_CODES.has(err.code)) return true;
  if (err.cause && TRANSIENT_PG_CODES.has(err.cause.code)) return true;
  return false;
}

/**
 * Execute `fn(client)` inside a PostgreSQL BEGIN ... COMMIT / ROLLBACK transaction.
 * If `existingClient` is supplied, reuses that transaction without issuing nested BEGIN/COMMIT.
 */
async function runInTransaction(pool, fn, { isolationLevel = null, existingClient = null } = {}) {
  if (existingClient) {
    return fn(existingClient);
  }

  if (!pool || typeof pool.connect !== "function") {
    throw new TransactionError("Database pool is not available for transaction.");
  }

  let client;
  try {
    client = await pool.connect();
  } catch (connErr) {
    throw new TransactionError(`Could not acquire database connection: ${connErr.message}`, connErr);
  }

  let releaseDestroy = false;
  try {
    await client.query("BEGIN");
    if (isolationLevel) {
      await client.query(`SET TRANSACTION ISOLATION LEVEL ${isolationLevel}`);
    }
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // Destroy potentially broken connection on secondary rollback failure
      releaseDestroy = true;
    }
    throw err;
  } finally {
    client.release(releaseDestroy);
  }
}

/**
 * Retry a transactional operation when PostgreSQL reports a transient serialization/deadlock/connection error.
 */
async function withTransientRetry(fn, { maxRetries = 2, baseDelayMs = 20 } = {}) {
  let attempt = 0;
  while (true) {
    try {
      return await fn();
    } catch (err) {
      if (attempt >= maxRetries || !isTransientError(err)) {
        throw err;
      }
      attempt += 1;
      await new Promise((resolve) => setTimeout(resolve, baseDelayMs * attempt));
    }
  }
}

module.exports = {
  runInTransaction,
  withTransientRetry,
  isTransientError,
};
