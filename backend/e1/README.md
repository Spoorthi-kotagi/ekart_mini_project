# E1 — Concurrent Order Process Scheduler (OS Engine)

## Purpose
E1 manages incoming customer order requests concurrently using bounded worker slots, priority scheduling (`PLUS` before `REGULAR`, FIFO within each tier), per-product critical-section mutual exclusion, and request-ID deduplication.

## Files
- `config.js` — Worker count (`E1_WORKERS`, default `4`), queue capacity (`E1_QUEUE_CAPACITY`, default `500`), retry limit (`1`), dedupe TTL (`10m`).
- `errors.js` — `ValidationError` (400), `DuplicateError` (409), `QueueFullError` (503), `RetryableError`.
- `priorityQueue.js` — Two-tier ready queue (`PLUS` / `REGULAR`) supporting `takeFirst(canRun)` and `pushFront`.
- `scheduler.js` — `OrderScheduler` implementing worker pool dispatch, `runningKeys` critical-section locks, retry-once, status tracking, and metrics.
- `index.js` — Shared singleton `OrderScheduler` instance.
- `test/scheduler.test.js` — 12 unit & concurrency tests covering 100 simultaneous requests, worker limits, priority ordering, critical sections, deduplication, queue-full 503, and retry behaviour.

## Running Tests
```bash
cd backend
node --test e1/test/*.test.js
```
