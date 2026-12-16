# E1 — Concurrent Order Process Scheduler (OS Engine)

## Purpose
E1 manages incoming customer order requests concurrently using a bounded worker pool, priority scheduling (`PLUS` before `REGULAR`, FIFO within each tier), per-product critical-section mutual exclusion, and request-ID deduplication.

## Files
- `config.js` — Worker count (`E1_WORKERS`, default `100`), queue capacity (`E1_QUEUE_CAPACITY`, default `500`), retry limit (`1`), deduplication TTL (`10 minutes`), and deduplication limit (`20,000`).
- `errors.js` — `ValidationError` (400), `DuplicateError` (409), `QueueFullError` (503), and `RetryableError`.
- `priorityQueue.js` — Two-tier priority queue using doubly linked lists (`PLUS` / `REGULAR`), supporting `takeFirst(canRun)` and `pushFront`.
- `scheduler.js` — `OrderScheduler` implementing worker-pool dispatch, `runningKeys` critical-section locks, retry-once, status tracking, and metrics.
- `index.js` — Shared singleton `OrderScheduler` instance.
- `test/scheduler.test.js` — 16 unit and concurrency tests covering simultaneous requests, worker limits, priority ordering, critical sections, deduplication, queue-full handling, retry behaviour, and execution of 100 orders concurrently with 100 workers.

## Running Tests

```bash
cd backend
node --test e1/test/*.test.js
```

## Concurrency Validation

The scheduler has a dedicated test that configures 100 workers and submits 100 independent asynchronous orders.

The test verifies:
- Peak active orders reach 100.
- All 100 orders complete successfully.
- The scheduler records a maximum active count of 100.

The test passed locally with all 16 tests passing and zero failures.

**Note:** The 100-worker setting represents asynchronous task concurrency, not 100 separate operating-system threads. The `E1_WORKERS` environment variable can override the default configuration.
