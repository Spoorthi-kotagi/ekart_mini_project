# e-Kart Database Documentation (Neon PostgreSQL)

## Schema & Migrations (`backend/sql/`)
Execute scripts `01` through `16` in numerical order (or via `psql "$DATABASE_URL" -f backend/sql/00_master_setup.sql`):

1. `01_create_users_auth.sql` — `customers` (`CUSTOMER`, `STAFF`, `ADMIN`)
2. `02_create_products.sql` — `products` catalog (`sku`, `price`, `is_active`)
3. `03_create_inventory.sql` — `inventory` central stock & `reserved_quantity`
4. `04_create_cart.sql` — `cart_items`
5. `05_create_orders.sql` — `orders` & `order_details`
6. `06_create_warehouses.sql` — `warehouse`, `warehouse_stock`, `e2_workload`
7. `07_create_routes.sql` — `route` graph edges for E2 Dijkstra/Bellman-Ford
8. `08_create_order_allocation.sql` — `order_allocation`
9. `09_create_shipments.sql` — `shipment` & `e2_stage_log`
10. `10_create_transactions.sql` — `payments`, `refunds`, `inventory_transactions`
11. `11_create_stock_reservations.sql` — `stock_reservations`
12. `12_create_activity_logs.sql` — `activity_logs`, `admin_alerts`
13. `13_create_dashboard_metrics.sql` — `dashboard_metrics`, `v_inventory_consistency`, `v_order_fulfilment_summary`
14. `14_seed_initial_data.sql` — Initial warehouses, routes, products, stock, and demo users
15. `15_returns_exchanges_migration.sql` — `orders.delivered_at`, `DELIVERED` order status, `RETURN_RESTORE` tx type, `returns` & `exchanges` tables and partial unique indexes
16. `16_e3_optimization_and_consistency.sql` — Performance indexes (`idx_inv_tx_order_type`, `idx_activity_logs_engine_log`, `idx_shipment_order_status`, `idx_order_allocation_order_status`) and non-destructive `inventory.reserved_quantity` sync

## Key Constraints & Safety Guarantees
- **No negative stock**: `CHECK (stock_quantity >= 0)` on `inventory` and `CHECK (quantity_available >= 0)` on `warehouse_stock`, combined with atomic conditional `UPDATE ... WHERE stock_quantity >= qty` and `SELECT ... FOR UPDATE`.
- **Idempotency**: Unique constraints on `orders.request_id`, `payments.order_id`, `payments.idempotency_key`, `refunds.order_id`, `inventory_transactions.idempotency_key`, `stock_reservations(order_id, round_no, plan_rank, warehouse_id, product_id)`, plus partial unique indexes on active `returns` and `exchanges`.
- **Consistency verification**:
  ```sql
  SELECT * FROM v_inventory_consistency ORDER BY product_id;
  ```
