
'use strict';

// Configuration settings for the E1 (OS Engine).
// These values control how the scheduler processes incoming orders.

module.exports = {
  // Number of orders that can be processed simultaneously.
  // Reads E1_WORKERS from environment variables; defaults to 100.
  workers: Number(process.env.E1_WORKERS) || 100,

  // Maximum number of orders allowed to wait in the queue.
  // Reads E1_QUEUE_CAPACITY; defaults to 500.
  queueCapacity: Number(process.env.E1_QUEUE_CAPACITY) || 500,

  // Number of times a failed order can be retried.
  // A RetryableError allows the order to be retried once.
  maxRetries: 1,

  // Time in milliseconds for which a request ID is remembered.
  // 10 minutes = 10 × 60 × 1000 milliseconds.
  dedupeTtlMs: 10 * 60 * 1000,

  // Maximum number of request IDs stored to prevent excessive memory usage.
  dedupeMax: 20000,
};
