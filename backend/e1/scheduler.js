
'use strict';

// E1 - Concurrent Order Process Scheduler.
// Job queue -> Ready queue -> Worker slots -> task.run()
//
// Guarantees:
// 1. Limits simultaneous execution to the configured worker count.
// 2. Prevents orders with the same resource key from running together.
// 3. Rejects duplicate request IDs while they remain in the deduplication map.

const defaults = require('./config');
const { ReadyQueue } = require('./priorityQueue');

const {
  ValidationError,
  DuplicateError,
  QueueFullError,
  RetryableError,
} = require('./errors');

// Supported order priority levels.
const TIERS = new Set(['PLUS', 'REGULAR']);

// Get monotonic time in milliseconds for accurate duration measurements.
const now = () => Number(process.hrtime.bigint() / 1000n) / 1000;

class OrderScheduler {
  constructor(cfg = {}) {
    // Combine default configuration with user-provided settings.
    this.cfg = { ...defaults, ...cfg };

    // Initialize the priority-based ready queue.
    this.queue = new ReadyQueue();

    // Track resource keys currently being processed (critical-section locks).
    this.runningKeys = new Set();

    // Store request IDs and their current processing states.
    this.seen = new Map();

    // Track the number of currently active workers.
    this.active = 0;

    // Initialize scheduler performance and execution counters.
    this.m = {
      submitted: 0,
      completed: 0,
      failed: 0,
      retried: 0,
      duplicates: 0,
      rejectedFull: 0,
      invalid: 0,
      starts: 0,
      totalWaitMs: 0,
      maxWaitMs: 0,
      totalTurnaroundMs: 0,
      maxActive: 0,
    };
  }

  /**
   * Submit an order for processing.
   * Required fields: requestId, tier, key, and run.
   * Returns a Promise containing the task result.
   */
  submit(task) {
    // Validate the request ID.
    if (!task || typeof task.requestId !== 'string' || !task.requestId.trim()) {
      this.m.invalid++;
      throw new ValidationError('requestId is required');
    }

    // Validate the priority tier.
    if (!TIERS.has(task.tier)) {
      this.m.invalid++;
      throw new ValidationError('tier must be PLUS or REGULAR');
    }

    // Validate the resource key.
    if (typeof task.key !== 'string' || !task.key) {
      this.m.invalid++;
      throw new ValidationError('key is required');
    }

    // Ensure the task contains an executable function.
    if (typeof task.run !== 'function') {
      this.m.invalid++;
      throw new ValidationError('run must be a function');
    }

    // Remove expired completed request IDs when cleanup is required.
    this._forgetOld();

    // Reject requests that have already been received.
    if (this.seen.has(task.requestId)) {
      this.m.duplicates++;
      throw new DuplicateError(`request ${task.requestId} was already received`);
    }

    // Reject new orders when the waiting queue is full.
    if (this.queue.size >= this.cfg.queueCapacity) {
      this.m.rejectedFull++;
      throw new QueueFullError('system is busy, please try again shortly');
    }

    // Record the accepted request.
    this.m.submitted++;

    this.seen.set(task.requestId, {
      state: 'QUEUED',
      at: Date.now(),
    });

    // Add the order to the priority queue and start scheduling.
    return new Promise((resolve, reject) => {
      this.queue.push({
        task,
        resolve,
        reject,
        enqueuedAt: now(),
        attempts: 0,
      });

      this._pump();
    });
  }

  // Return the current processing state of a request.
  // Return UNKNOWN if the request ID is not present.
  status(requestId) {
    const status = this.seen.get(requestId);
    return status ? status.state : 'UNKNOWN';
  }

  // Start work while workers are available and eligible orders are waiting.
  _pump() {
    while (this.active < this.cfg.workers) {
      // Select the first order whose resource key is not currently locked.
      const item = this.queue.takeFirst(
        (queuedItem) => !this.runningKeys.has(queuedItem.task.key)
      );

      // Stop if no eligible order is available.
      if (!item) {
        return;
      }

      // Start processing the selected order.
      this._start(item);
    }
  }

  // Execute one order and handle success, retry, or failure.
  async _start(item) {
    const { task } = item;

    // Reserve a worker slot and lock the resource key.
    this.active++;
    this.runningKeys.add(task.key);

    // Update the maximum number of simultaneously active workers.
    this.m.maxActive = Math.max(this.m.maxActive, this.active);

    // Calculate the time spent waiting in the queue.
    const startedAt = now();
    const wait = startedAt - item.enqueuedAt;

    this.m.starts++;
    this.m.totalWaitMs += wait;
    this.m.maxWaitMs = Math.max(this.m.maxWaitMs, wait);

    // Update the request state before executing the task.
    this._mark(task.requestId, 'RUNNING');

    try {
      // Execute the order's asynchronous operation.
      const result = await task.run();

      // Record successful completion and turnaround time.
      this.m.completed++;
      this.m.totalTurnaroundMs += now() - item.enqueuedAt;

      this._mark(task.requestId, 'DONE');

      // Resolve the promise with the task result.
      item.resolve(result);
    } catch (err) {
      // Retry only when the error is retryable and the retry limit is not reached.
      if (err instanceof RetryableError && item.attempts < this.cfg.maxRetries) {
        item.attempts++;
        this.m.retried++;

        // Reset the enqueue time for the next attempt.
        item.enqueuedAt = now();

        // Mark the request as queued again.
        this._mark(task.requestId, 'QUEUED');

        // Put the order at the front of its priority tier.
        this.queue.pushFront(item);
      } else {
        // Record permanent failure.
        this.m.failed++;
        this.m.totalTurnaroundMs += now() - item.enqueuedAt;

        this._mark(task.requestId, 'FAILED');

        // Reject the promise with the encountered error.
        item.reject(err);
      }
    } finally {
      // Release the worker slot and resource lock.
      this.active--;
      this.runningKeys.delete(task.key);

      // Check whether another queued order can now be processed.
      this._pump();
    }
  }

  // Update the state and timestamp of a request.
  _mark(requestId, state) {
    const request = this.seen.get(requestId);

    if (request) {
      request.state = state;
      request.at = Date.now();
    }
  }

  // Forget finished request IDs after the TTL and enforce the memory cap.
  // Queued and running requests are never removed.
  _forgetOld() {
    // Avoid scanning the map when it is below the cleanup threshold.
    if (this.seen.size < this.cfg.dedupeMax / 2) {
      return;
    }

    const cutoff = Date.now() - this.cfg.dedupeTtlMs;

    // Remove expired or excess completed request records.
    for (const [id, request] of this.seen) {
      const isFinished =
        request.state === 'DONE' || request.state === 'FAILED';

      const isExpired = request.at < cutoff;
      const memoryLimitReached = this.seen.size >= this.cfg.dedupeMax;

      if (isFinished && (isExpired || memoryLimitReached)) {
        this.seen.delete(id);
      }
    }
  }

  // Return current scheduler statistics.
  metrics() {
    const metrics = this.m;
    const finished = metrics.completed + metrics.failed;

    // Round metric values to two decimal places.
    const round = (value) => Math.round(value * 100) / 100;

    return {
      workers: this.cfg.workers,
      queueLength: this.queue.size,
      active: this.active,
      maxActive: metrics.maxActive,

      submitted: metrics.submitted,
      completed: metrics.completed,
      failed: metrics.failed,
      retried: metrics.retried,

      duplicatesRejected: metrics.duplicates,
      rejectedQueueFull: metrics.rejectedFull,
      invalid: metrics.invalid,

      avgWaitMs: metrics.starts
        ? round(metrics.totalWaitMs / metrics.starts)
        : 0,

      maxWaitMs: round(metrics.maxWaitMs),

      avgTurnaroundMs: finished
        ? round(metrics.totalTurnaroundMs / finished)
        : 0,
    };
  }
}

// Export OrderScheduler for use by other E1 modules.
module.exports = { OrderScheduler };
