# E2 — Warehouse Allocation & Order Fulfilment (DAA Engine)

## Purpose

E2 calculates shortest delivery paths across regions, filters feasible warehouses, splits orders across up to 3 warehouses when needed, ranks the top 3 allocation plans, coordinates stock reservations with E3, and tracks `ALLOCATED -> PICKED -> PACKED -> SHIPPED` stage transitions with automatic failover and reallocation.

## Files

- `graph.js` — Road network adjacency builder, MinHeap-based Dijkstra (default), and Bellman-Ford shortest-path strategies.
- `allocator.js` — Feasibility filtering, greedy multi-warehouse coverage split (`maxParts = 3`), ETA calculation, Plus vs Regular weighted scoring, and top-3 plan ranking.
- `config.js` — E2 configuration settings.
- `errors.js` — E2-specific error handling.
- `stateMachine.js` — Fulfilment stage transition rules (`ALLOCATED -> PICKED -> PACKED -> SHIPPED`, with `FAILED` allowed before `PACKED`).
- `service.js` — `E2Service` orchestrating allocation, round-2 re-evaluation, failover, stage updates, and metrics.
- `pgRepo.js` — PostgreSQL repository reading and writing `warehouse`, `route`, `warehouse_stock`, `order_allocation`, `shipment`, `e2_workload`, and `e2_stage_log`.
- `e3Local.js` — Backward-compatible adapter delegating stock reservation, release, and order cancellation to `backend/e3`.
- `index.js` — Shared `E2Service` wired with `PgRepo` and `E3`.
- `test/` — Contains `allocator.test.js`, `graph.test.js`, `helpers.js`, `service.test.js`, and `stateMachine.test.js`, covering allocation, graph algorithms, fulfilment, failover, and state transitions (31 tests).

## Running Tests

```bash
cd backend
node --test e2/test/*.test.js
```

## Test Validation

All 31 E2 tests passed locally with 0 failures.

