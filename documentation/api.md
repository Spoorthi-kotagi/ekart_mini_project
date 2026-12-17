# e-Kart REST API Documentation

All endpoints are served from `backend/server.js` (default `http://localhost:5000`). Protected routes require `Authorization: Bearer <JWT>` (or `E2_TOKEN` for staff/service endpoints).

## Authentication (`/api/auth`)
- `POST /api/auth/register` — Register a new customer (`CUSTOMER` role).
- `POST /api/auth/login` — Authenticate and receive a 4h JWT + customer profile.
- `GET /api/auth/me` — Verify active JWT and return current profile.
- `POST /api/auth/logout` — Acknowledge client logout.

## Products (`/api/products`)
- `GET /api/products?search=&category=` — List active products with central inventory counts.
- `GET /api/products/:id` — Product detail with per-warehouse `warehouse_stock` breakdown.
- `POST /api/products` *(Staff/Admin)* — Create product and seed initial warehouse & central inventory.
- `PUT /api/products/:id` *(Staff/Admin)* — Update product metadata (`sku`, `product_name`, `description`, `price`, `category`, `is_active`, `low_stock_threshold`).

## Cart (`/api/cart`)
- `GET /api/cart` — Fetch authenticated customer's persistent cart.
- `POST /api/cart/items` — Add item `{ product_id, quantity }` with stock check.
- `PUT /api/cart/items/:productId` — Set item `{ quantity }` (`0` removes).
- `DELETE /api/cart/items/:productId` — Remove item.
- `DELETE /api/cart` — Clear cart.

## Orders (`/api/orders`)
- `POST /api/orders` — Submit single or multi-item order through E1 -> E3 -> E2 (`payment_method`, `tier`, `region_id`, `request_id`, optional `simulate_payment_failure`).
- `GET /api/orders/mine` — Authenticated customer's orders with `items`, `shipments`, `payment`, `refund`, `returns`, `exchanges`.
- `GET /api/orders?status=` — Customer's own orders, or all orders for Staff/Admin.
- `GET /api/orders/:id` — Detailed order view (ownership or Staff/Admin checked).
- `POST /api/orders/:id/cancel` — Idempotent cancellation releasing reservations, restoring inventory, and refunding `PAID` payments (never invents refunds for `PENDING` COD).
- `GET /api/orders/status/:requestId` — E1 scheduler status (`QUEUED`, `RUNNING`, `DONE`, `FAILED`, `UNKNOWN`).
- `GET /api/orders/metrics` *(Staff/Admin)* — E1 worker & queue telemetry.

## Payments & Refunds (`/api/payments`, `/api/refunds`)
- `GET /api/payments?orderId=&status=&limit=&offset=` — Customer's own or Staff/Admin payment records.
- `GET /api/refunds` — Customer's own or Staff/Admin refund records.
- `POST /api/refunds/:orderId/request` — Customer requests refund (`PENDING`).
- `POST /api/refunds/:refundId/process` *(Staff/Admin)* — Atomically approve & complete refund, cancel order (if undelivered), and restore stock.
- `POST /api/refunds/:refundId/reject` *(Staff/Admin)* — Reject `PENDING` refund (`FAILED` status).

## Returns & Exchanges (`/api/returns`, `/api/exchanges`)
- `GET /api/returns/config` — Returns `{ returnWindowDays }`.
- `GET /api/returns?status=&orderId=&limit=&offset=` — List returns (scoped by role).
- `POST /api/returns/:orderId/request` — Submit return for delivered order within return window.
- `POST /api/returns/:returnId/approve` *(Staff/Admin)* — Approve return (`APPROVED`; inventory unchanged until physical receipt).
- `POST /api/returns/:returnId/complete` *(Staff/Admin)* — Verify receipt, restore stock (`RETURN_RESTORE`), and complete refund if paid.
- `POST /api/returns/:returnId/reject` *(Staff/Admin)* — Reject return request.
- `GET /api/exchanges?status=&orderId=&limit=&offset=` — List exchanges (scoped by role).
- `POST /api/exchanges/:orderId/request` — Request product exchange for delivered order.
- `POST /api/exchanges/:exchangeId/approve` *(Staff/Admin)* — Reserve replacement stock and allocate via E2 (`e2.allocate`); rolls back cleanly if no warehouse can fulfil.
- `POST /api/exchanges/:exchangeId/complete` *(Staff/Admin)* — Complete exchange and optionally restore original returned item stock.
- `POST /api/exchanges/:exchangeId/reject` *(Staff/Admin)* — Reject `PENDING` exchange.

## Inventory & Fulfilment & Monitoring
- `GET /api/inventory`, `GET /api/inventory/:productId` — Central & per-warehouse stock overview with consistency flag.
- `GET /api/inventory/transactions?productId=&orderId=&txType=&limit=&offset=` *(Staff/Admin)* — E3 stock movement ledger.
- `GET /api/inventory/reservations?orderId=&status=&limit=&offset=` *(Staff/Admin)* — Warehouse reservation records.
- `GET /api/inventory/reservations/mine` — Customer's own reservation records.
- `GET /api/inventory/alerts`, `POST /api/inventory/alerts/:id/resolve` *(Staff/Admin)* — Low-stock alerts.
- `POST /api/inventory/adjust` *(Staff/Admin)* — Synchronized warehouse stock adjustment.
- `GET /api/fulfilment`, `GET /api/fulfilment/:orderId`, `GET /api/fulfilment/metrics` *(Staff/Admin)* — E2 fulfilment data.
- `PUT /api/fulfilment/orders/:id/stage` *(Staff/Admin)* — Advance shipment `PICKED -> PACKED -> SHIPPED` (confirms E3 reservations on `SHIPPED`).
- `POST /api/fulfilment/orders/:id/deliver` *(Staff/Admin)* — Mark `DELIVERED` and optionally set `cod_collected: true`.
- `POST /api/fulfilment/reallocate` *(Staff/Admin)* — Trigger E2 failover reallocation.
- `GET /api/health` — Public E4 database & engine health check (`SELECT 1`, latency, inventory consistency).
- `GET /api/monitoring/health` *(Staff/Admin)* — Detailed E1/E2/E3/E4 + Neon PostgreSQL health telemetry.
- `GET /api/monitoring/summary`, `GET /api/monitoring/warehouses`, `GET /api/monitoring/logs` — Live system telemetry (includes `e4` HTTP latency & error metrics for staff/admin).
