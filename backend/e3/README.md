# E3 — Transaction & Inventory Manager (DBMS Engine)

## Purpose
E3 is the central database authority for e-Kart. It enforces ACID transaction safety, PostgreSQL row-level locking (`SELECT ... FOR UPDATE`), overselling prevention, central-to-warehouse stock synchronization, idempotent stock reservations & releases, order cancellation & restoration, simulated payments, idempotent refunds, and full inventory transaction history.

## Synchronization Contract with E2
- `warehouse_stock` holds per-warehouse availability (`quantity_available`, `reserved_quantity`).
- `inventory` holds central catalog totals (`stock_quantity`, `reserved_quantity`) kept synchronized with `warehouse_stock` inside E3 transactions.
- E2 **never** deducts stock directly; it calls E3's `reserve(orderId, plan)`, `release(orderId, plan)`, and `cancelOrder(orderId, reason)`.

## Files
- `errors.js` — Typed E3 errors (`InsufficientStockError`, `DuplicateTransactionError`, `ConflictError`, `NotFoundError`, `PaymentError`, `TransactionError`, `ValidationError`).
- `transactionManager.js` — `runInTransaction(pool, fn)` with `BEGIN` / `COMMIT` / `ROLLBACK` lifecycle and transient error detection.
- `inventoryRepository.js` — Parameterized SQL queries with deterministic `ORDER BY ... FOR UPDATE` locking to prevent deadlocks.
- `stockReservation.js` — `StockReservationManager` handling idempotent `reservePlan`, `releasePlan`, and `restoreAllActiveForOrder`.
- `paymentService.js` — Simulated payment transaction recorder (`is_simulated = TRUE`, `PAID` / `FAILED` / `REFUNDED`).
- `refundService.js` — Idempotent refund processor ensuring one refund per cancelled paid order.
- `inventoryService.js` — Central `InventoryService` orchestrating order validation, reservations, cancellations, restocks, alerts, and reporting.
- `index.js` — Exports default E3 instance and `createE3(pool)`.
- `test/` — `inventory.test.js`, `transaction.test.js`, `reservation.test.js`, `payment.test.js`, `concurrency.test.js`, `rollback.test.js`.

## Simulated Payment Notice
No external payment gateway credentials are configured. `paymentService.js` and `refundService.js` implement a PostgreSQL-backed simulated payment & refund module (`is_simulated = TRUE`) suitable for demonstration and transactional testing.

## Running Tests
```bash
cd backend
node --test e3/test/*.test.js
```
