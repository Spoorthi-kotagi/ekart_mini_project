# e-Kart Architecture Documentation

## System Overview
e-Kart is a full-stack concurrent order-processing, inventory-locking, warehouse-allocation, and monitoring platform composed of four integrated engines:

- **E1 (`backend/e1/`) — Order Scheduling Engine**: Priority queue (`PLUS` before `REGULAR`, FIFO within tier), bounded worker pool (`E1_WORKERS`), per-product critical-section resource locks, `request_id` deduplication, `503` queue-full backpressure, and `RetryableError` retry-once recovery.
- **E2 (`backend/e2/`) — Warehouse Resource Allocation & Fulfilment Engine**: Dijkstra/Bellman-Ford shortest-path routing, multi-warehouse split plans (up to 3 parts), Plus vs Regular scoring, top-3 plan failover, `ALLOCATED -> PICKED -> PACKED -> SHIPPED` state machine, and `e2_workload` tracking.
- **E3 (`backend/e3/`) — Transaction & Inventory Management Engine**:
  - `transactionManager.js`: Atomic `BEGIN / COMMIT / ROLLBACK` lifecycle with connection-destruction on secondary rollback failure and `withTransientRetry` support.
  - `inventoryRepository.js`: Parameterized PostgreSQL repository with deterministic `ORDER BY` `SELECT ... FOR UPDATE` locking and batched `UNNEST(...)` operations.
  - `stockReservation.js`: Atomic warehouse reservation (`reservePlan`), failover release (`releasePlan`), cancellation restoration (`restoreAllActiveForOrder`), and shipment confirmation (`confirmByOrderAndWarehouse`).
  - `paymentService.js`: Single-roundtrip idempotent simulated payment recording (`SIMULATED_UPI`, `SIMULATED_CARD`, `SIMULATED_COD`, `SIMULATED_EXCHANGE`) and COD collection (`markCodCollected`).
  - `refundService.js`: Atomic, idempotent refund request/approval/rejection/completion preventing duplicate refunds and over-refunds.
  - `returnExchangeService.js`: Return window validation (`RETURN_WINDOW_DAYS`, default `7`), staged return approval & receipt-verified stock restoration, and E2-integrated product exchange allocation with full rollback on allocation failure.
- **E4 (`frontend/`) — React + Material UI Portal**: Customer shopping/checkout/order-management portal and Staff/Admin Operations Console.

## Order & Fulfilment Lifecycle (`E4 -> E1 -> E3 -> E2 -> E3 -> E4`)
1. Customer selects payment method on `/place-order` (`PlaceOrderPage.jsx`), sees `"Processing your payment..."` for ~3.5s while `POST /api/orders` runs.
2. E1 deduplicates `request_id`, acquires the product/order lock key, and executes `e3.beginOrderPlacement()`.
3. E3 locks `products` + `inventory` (`FOR UPDATE`), computes totals from DB prices, creates `orders` + `order_details`, records the simulated `payments` row (`PAID` for UPI/Card, `PENDING` for COD, `FAILED` on declined simulation), and atomically deducts `inventory.stock_quantity` while incrementing `inventory.reserved_quantity`.
4. E2 computes top-3 warehouse allocation plans and calls `e3.reserve(orderId, plan)` to lock `warehouse_stock`, deduct `quantity_available`, increment `reserved_quantity`, and insert `stock_reservations`.
5. When E2 marks a shipment `SHIPPED` via `PUT /api/fulfilment/orders/:id/stage`, E3 runs `confirmShipmentReservation` to transition `stock_reservations` from `RESERVED` to `CONFIRMED` and release `reserved_quantity` holds.
6. When staff mark an order `DELIVERED` via `POST /api/fulfilment/orders/:id/deliver` (optionally setting `cod_collected: true`), `delivered_at` is recorded and the return/exchange window begins.
