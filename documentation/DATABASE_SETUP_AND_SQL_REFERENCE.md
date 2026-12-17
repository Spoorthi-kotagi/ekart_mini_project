# e-Kart Database Setup & Complete Neon PostgreSQL SQL Reference

This document is the complete, self-contained database architecture and SQL execution guide for **e-Kart Inventory Management** (`E1` + `E2` + `E3` + `E4`). Every table, column, constraint, index, view, seed record, and query below matches the actual backend code in `backend/` and the modular scripts in `backend/sql/01` through `backend/sql/16`.

> **Important:** No external Neon connection is used during code delivery. Execute the SQL sections below **in numbered order** inside your new Neon PostgreSQL SQL Editor (or via `psql`).

---

## 1. Database Architecture & Table Relationships

### Engine-to-Schema Ownership
| Engine | Core Tables & Views |
|---|---|
| **Auth / Users** | `customers` (`CUSTOMER`, `STAFF`, `ADMIN`) |
| **Catalog & Cart** | `products`, `inventory`, `cart_items` |
| **E1 (Order Scheduler)** | Reads/writes `orders.request_id` (unique idempotency) and `orders.order_type` (`PLUS` / `REGULAR`) via `routes/order.js` + `e3` |
| **E2 (Warehouse Allocation & Fulfilment)** | `warehouse`, `warehouse_stock`, `e2_workload`, `route`, `order_allocation`, `shipment`, `e2_stage_log`, `v_order_fulfilment_summary` |
| **E3 (Transaction & Inventory Manager)** | `orders`, `order_details`, `inventory`, `warehouse_stock`, `stock_reservations`, `payments`, `refunds`, `returns`, `exchanges`, `inventory_transactions`, `admin_alerts`, `activity_logs`, `v_inventory_consistency` |
| **E4 (Monitoring & Portal)** | `dashboard_metrics`, `activity_logs`, `admin_alerts`, `v_inventory_consistency`, `v_order_fulfilment_summary` |

### Relational Dependency Order
1. Independent tables: `customers` (`01`), `products` (`02`), `route` (`07`), `dashboard_metrics` (`13`).
2. `products`-dependent: `inventory` (`03`), `warehouse` + `warehouse_stock` + `e2_workload` (`06`).
3. `customers` + `products`-dependent: `cart_items` (`04`), `orders` + `order_details` (`05`).
4. `orders` + `warehouse` + `products`-dependent: `order_allocation` (`08`), `shipment` + `e2_stage_log` (`09`), `payments` + `refunds` + `inventory_transactions` (`10`), `stock_reservations` (`11`), `activity_logs` + `admin_alerts` (`12`).
5. Views & seed & upgrades: views (`13`), seed data (`14`), `orders.delivered_at` + `returns` + `exchanges` (`15`), E3 indexes & `reserved_quantity` sync (`16`).

---

## 2. How to Configure Neon PostgreSQL

1. Sign in to [Neon Console](https://console.neon.tech/) and create a project (e.g., `ekart-inventory`).
2. Select branch `main` and database `neondb`.
3. Click **Connect** -> copy the **Connection String** (ensure it ends with `?sslmode=require`, e.g. `postgresql://USER:PASSWORD@ep-xxxx.region.aws.neon.tech/neondb?sslmode=require`).
4. Open **SQL Editor** in the Neon Console, verify the **Branch** and **Database** dropdowns, and execute **Section 3** below one script at a time in exact order.
5. Configure `backend/.env` from `backend/.env.example`:
   ```env
   DATABASE_URL=postgresql://YOUR_USER:YOUR_PASSWORD@ep-your-project.region.aws.neon.tech/neondb?sslmode=require
   PGSSLMODE=auto
   JWT_SECRET=replace-with-a-long-random-secret
   E2_TOKEN=replace-with-a-long-random-staff-token
   PORT=5000
   E1_WORKERS=4
   E1_QUEUE_CAPACITY=500
   CORS_ORIGIN=http://localhost:5173
   RETURN_WINDOW_DAYS=7
   ```
6. Verify backend connectivity:
   ```bash
   cd backend
   npm install
   node test-db.js
   ```

---

## 3. Complete Executable SQL Setup (Exact Order: 01 through 16)

> You can also run `psql "$DATABASE_URL" -f backend/sql/00_master_setup.sql` from `backend/sql/`, or paste each numbered block below into the Neon SQL Editor in order.

### Step 01 — Users & Authentication (`backend/sql/01_create_users_auth.sql`)
- **Depends on:** None
- **Purpose:** Stores registered customers, warehouse staff, and admins with bcrypt password hashes and role-based access control.

```sql
CREATE TABLE IF NOT EXISTS customers (
    customer_id    SERIAL PRIMARY KEY,
    name           VARCHAR(120) NOT NULL,
    email          VARCHAR(180) NOT NULL UNIQUE,
    password_hash  TEXT NOT NULL,
    role           VARCHAR(20) NOT NULL DEFAULT 'CUSTOMER'
                   CHECK (role IN ('CUSTOMER', 'STAFF', 'ADMIN')),
    created_at     TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at     TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE customers
    ADD COLUMN IF NOT EXISTS role VARCHAR(20) NOT NULL DEFAULT 'CUSTOMER';
ALTER TABLE customers
    ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE customers
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP;

CREATE INDEX IF NOT EXISTS idx_customers_email_lower ON customers (LOWER(email));
CREATE INDEX IF NOT EXISTS idx_customers_role ON customers (role);
```

---

### Step 02 — Product Catalog (`backend/sql/02_create_products.sql`)
- **Depends on:** None
- **Purpose:** Stores active/inactive products, SKUs, descriptions, categories, and pricing.

```sql
CREATE TABLE IF NOT EXISTS products (
    product_id    SERIAL PRIMARY KEY,
    sku           VARCHAR(64) UNIQUE,
    product_name  VARCHAR(180) NOT NULL,
    description   TEXT,
    price         NUMERIC(12, 2) NOT NULL CHECK (price >= 0),
    category      VARCHAR(80) NOT NULL DEFAULT 'Electronics',
    is_active     BOOLEAN NOT NULL DEFAULT TRUE,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE products
    ADD COLUMN IF NOT EXISTS sku VARCHAR(64);
ALTER TABLE products
    ADD COLUMN IF NOT EXISTS category VARCHAR(80) NOT NULL DEFAULT 'Electronics';
ALTER TABLE products
    ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE products
    ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE products
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP;

CREATE UNIQUE INDEX IF NOT EXISTS idx_products_sku_unique ON products (sku);
CREATE INDEX IF NOT EXISTS idx_products_active_name ON products (is_active, product_name);
```

---

### Step 03 — Central Inventory (`backend/sql/03_create_inventory.sql`)
- **Depends on:** `02` (`products`)
- **Purpose:** Central sellable stock summary synchronized with `warehouse_stock` totals by E3, with `CHECK (stock_quantity >= 0)` overselling protection.

```sql
CREATE TABLE IF NOT EXISTS inventory (
    product_id           INT PRIMARY KEY REFERENCES products(product_id) ON DELETE CASCADE,
    stock_quantity       INT NOT NULL DEFAULT 0 CHECK (stock_quantity >= 0),
    reserved_quantity    INT NOT NULL DEFAULT 0 CHECK (reserved_quantity >= 0),
    low_stock_threshold  INT NOT NULL DEFAULT 5 CHECK (low_stock_threshold >= 0),
    updated_at           TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE inventory
    ADD COLUMN IF NOT EXISTS reserved_quantity INT NOT NULL DEFAULT 0;
ALTER TABLE inventory
    ADD COLUMN IF NOT EXISTS low_stock_threshold INT NOT NULL DEFAULT 5;
ALTER TABLE inventory
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP;

CREATE INDEX IF NOT EXISTS idx_inventory_low_stock ON inventory (stock_quantity, low_stock_threshold);
```

---

### Step 04 — Shopping Cart (`backend/sql/04_create_cart.sql`)
- **Depends on:** `01` (`customers`), `02` (`products`)
- **Purpose:** Persistent per-customer shopping cart items.

```sql
CREATE TABLE IF NOT EXISTS cart_items (
    cart_item_id  SERIAL PRIMARY KEY,
    customer_id   INT NOT NULL REFERENCES customers(customer_id) ON DELETE CASCADE,
    product_id    INT NOT NULL REFERENCES products(product_id) ON DELETE CASCADE,
    quantity      INT NOT NULL CHECK (quantity > 0),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (customer_id, product_id)
);

CREATE INDEX IF NOT EXISTS idx_cart_items_customer ON cart_items (customer_id);
CREATE INDEX IF NOT EXISTS idx_cart_items_product ON cart_items (product_id);
```

---

### Step 05 — Orders & Line Items (`backend/sql/05_create_orders.sql`)
- **Depends on:** `01` (`customers`), `02` (`products`)
- **Purpose:** Stores customer orders (with `request_id` idempotency and `PLUS`/`REGULAR` priority tier) and multi-item `order_details`.

```sql
CREATE TABLE IF NOT EXISTS orders (
    order_id             SERIAL PRIMARY KEY,
    customer_id          INT NOT NULL REFERENCES customers(customer_id) ON DELETE RESTRICT,
    product_id           INT REFERENCES products(product_id) ON DELETE RESTRICT,
    quantity             INT CHECK (quantity IS NULL OR quantity > 0),
    total_amount         NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (total_amount >= 0),
    status               VARCHAR(20) NOT NULL DEFAULT 'PENDING'
                         CHECK (status IN ('PENDING', 'CONFIRMED', 'ALLOCATED', 'PICKED', 'PACKED', 'SHIPPED', 'CANCELLED', 'FAILED')),
    order_type           VARCHAR(10) NOT NULL DEFAULT 'REGULAR'
                         CHECK (order_type IN ('REGULAR', 'PLUS')),
    shipping_region_id   INT NOT NULL DEFAULT 4,
    request_id           VARCHAR(120) UNIQUE,
    cancellation_reason  TEXT,
    created_at           TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at           TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE orders
    ADD COLUMN IF NOT EXISTS total_amount NUMERIC(12, 2) NOT NULL DEFAULT 0;
ALTER TABLE orders
    ADD COLUMN IF NOT EXISTS order_type VARCHAR(10) NOT NULL DEFAULT 'REGULAR';
ALTER TABLE orders
    ADD COLUMN IF NOT EXISTS shipping_region_id INT NOT NULL DEFAULT 4;
ALTER TABLE orders
    ADD COLUMN IF NOT EXISTS request_id VARCHAR(120);
ALTER TABLE orders
    ADD COLUMN IF NOT EXISTS cancellation_reason TEXT;
ALTER TABLE orders
    ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE orders
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP;

CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_request_id_unique
    ON orders (request_id) WHERE request_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_orders_customer_created ON orders (customer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders (status);

CREATE TABLE IF NOT EXISTS order_details (
    order_id    INT NOT NULL REFERENCES orders(order_id) ON DELETE CASCADE,
    product_id  INT NOT NULL REFERENCES products(product_id) ON DELETE RESTRICT,
    quantity    INT NOT NULL CHECK (quantity > 0),
    unit_price  NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (unit_price >= 0),
    PRIMARY KEY (order_id, product_id)
);

ALTER TABLE order_details
    ADD COLUMN IF NOT EXISTS unit_price NUMERIC(12, 2) NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_order_details_product ON order_details (product_id);
```

---

### Step 06 — Warehouses, Warehouse Stock & Workload (`backend/sql/06_create_warehouses.sql`)
- **Depends on:** `02` (`products`)
- **Purpose:** E2 warehouses, E3-managed per-warehouse stock, and E2 pending workload counters.

```sql
CREATE TABLE IF NOT EXISTS warehouse (
    warehouse_id        SERIAL PRIMARY KEY,
    name                VARCHAR(100) NOT NULL UNIQUE,
    region_id           INT NOT NULL,
    avg_processing_min  INT NOT NULL DEFAULT 30 CHECK (avg_processing_min >= 0),
    is_active           BOOLEAN NOT NULL DEFAULT TRUE
);

ALTER TABLE warehouse
    ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;

CREATE TABLE IF NOT EXISTS warehouse_stock (
    warehouse_id        INT NOT NULL REFERENCES warehouse(warehouse_id) ON DELETE CASCADE,
    product_id          INT NOT NULL REFERENCES products(product_id) ON DELETE CASCADE,
    quantity_available  INT NOT NULL DEFAULT 0 CHECK (quantity_available >= 0),
    reserved_quantity   INT NOT NULL DEFAULT 0 CHECK (reserved_quantity >= 0),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (warehouse_id, product_id)
);

ALTER TABLE warehouse_stock
    ADD COLUMN IF NOT EXISTS reserved_quantity INT NOT NULL DEFAULT 0;
ALTER TABLE warehouse_stock
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP;

CREATE INDEX IF NOT EXISTS idx_warehouse_stock_product ON warehouse_stock (product_id);

CREATE TABLE IF NOT EXISTS e2_workload (
    warehouse_id    BIGINT PRIMARY KEY REFERENCES warehouse(warehouse_id) ON DELETE CASCADE,
    pending_orders  INT NOT NULL DEFAULT 0 CHECK (pending_orders >= 0)
);
```

---

### Step 07 — Delivery Road Network (`backend/sql/07_create_routes.sql`)
- **Depends on:** None
- **Purpose:** Directed road graph edges used by E2 Dijkstra and Bellman-Ford shortest-path calculations.

```sql
CREATE TABLE IF NOT EXISTS route (
    route_id        BIGSERIAL PRIMARY KEY,
    from_region_id  BIGINT NOT NULL,
    to_region_id    BIGINT NOT NULL,
    distance_km     NUMERIC(10, 2) NOT NULL CHECK (distance_km > 0),
    UNIQUE (from_region_id, to_region_id)
);

CREATE INDEX IF NOT EXISTS idx_route_from ON route (from_region_id);
CREATE INDEX IF NOT EXISTS idx_route_to ON route (to_region_id);
```

---

### Step 08 — E2 Order Allocation Plans (`backend/sql/08_create_order_allocation.sql`)
- **Depends on:** `02` (`products`), `05` (`orders`), `06` (`warehouse`)
- **Purpose:** Stores top-3 candidate allocation plans per planning round for E2 failover.

```sql
CREATE TABLE IF NOT EXISTS order_allocation (
    allocation_id  BIGSERIAL PRIMARY KEY,
    order_id       BIGINT NOT NULL REFERENCES orders(order_id) ON DELETE CASCADE,
    round_no       SMALLINT NOT NULL DEFAULT 1,
    plan_rank      SMALLINT NOT NULL CHECK (plan_rank BETWEEN 1 AND 3),
    warehouse_id   BIGINT NOT NULL REFERENCES warehouse(warehouse_id) ON DELETE RESTRICT,
    product_id     BIGINT NOT NULL REFERENCES products(product_id) ON DELETE RESTRICT,
    quantity       INT NOT NULL CHECK (quantity > 0),
    eta_min        INT NOT NULL CHECK (eta_min >= 0),
    score          NUMERIC(8, 4),
    status         VARCHAR(10) NOT NULL DEFAULT 'PLANNED'
                   CHECK (status IN ('PLANNED', 'RESERVED', 'FAILED', 'ACTIVE')),
    UNIQUE (order_id, round_no, plan_rank, warehouse_id, product_id)
);

CREATE INDEX IF NOT EXISTS idx_order_allocation_order ON order_allocation (order_id);
CREATE INDEX IF NOT EXISTS idx_order_allocation_status ON order_allocation (order_id, status);
```

---

### Step 09 — Shipments & E2 Stage Logs (`backend/sql/09_create_shipments.sql`)
- **Depends on:** `05` (`orders`), `06` (`warehouse`), `08` (`order_allocation`)
- **Purpose:** Tracks per-warehouse shipments (`ALLOCATED -> PICKED -> PACKED -> SHIPPED`) and retry/failure events.

```sql
CREATE TABLE IF NOT EXISTS shipment (
    shipment_id    SERIAL PRIMARY KEY,
    order_id       INT NOT NULL REFERENCES orders(order_id) ON DELETE CASCADE,
    warehouse_id   INT NOT NULL REFERENCES warehouse(warehouse_id) ON DELETE RESTRICT,
    status         VARCHAR(10) NOT NULL DEFAULT 'ALLOCATED'
                   CHECK (status IN ('ALLOCATED', 'PICKED', 'PACKED', 'SHIPPED', 'FAILED', 'CANCELLED')),
    allocation_id  BIGINT REFERENCES order_allocation(allocation_id) ON DELETE SET NULL,
    ship_date      TIMESTAMPTZ,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE shipment
    ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP;

CREATE INDEX IF NOT EXISTS idx_shipment_order ON shipment (order_id);
CREATE INDEX IF NOT EXISTS idx_shipment_warehouse_status ON shipment (warehouse_id, status);

CREATE TABLE IF NOT EXISTS e2_stage_log (
    log_id        BIGSERIAL PRIMARY KEY,
    order_id      BIGINT NOT NULL REFERENCES orders(order_id) ON DELETE CASCADE,
    shipment_id   BIGINT REFERENCES shipment(shipment_id) ON DELETE SET NULL,
    warehouse_id  BIGINT REFERENCES warehouse(warehouse_id) ON DELETE SET NULL,
    event         VARCHAR(10) NOT NULL CHECK (event IN ('STAGE', 'RETRY', 'FAILED')),
    stage         VARCHAR(10),
    note          TEXT,
    event_time    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_e2_stage_log_order ON e2_stage_log (order_id);
CREATE INDEX IF NOT EXISTS idx_e2_stage_log_ship ON e2_stage_log (shipment_id, event);
```

---

### Step 10 — Payments, Refunds & Inventory Transactions (`backend/sql/10_create_transactions.sql`)
- **Depends on:** `01` (`customers`), `02` (`products`), `05` (`orders`), `06` (`warehouse`)
- **Purpose:** E3 simulated payment ledger, idempotent refund ledger, and inventory movement audit ledger.

```sql
CREATE TABLE IF NOT EXISTS payments (
    payment_id       BIGSERIAL PRIMARY KEY,
    order_id         INT NOT NULL UNIQUE REFERENCES orders(order_id) ON DELETE CASCADE,
    customer_id      INT NOT NULL REFERENCES customers(customer_id) ON DELETE RESTRICT,
    amount           NUMERIC(12, 2) NOT NULL CHECK (amount >= 0),
    currency         VARCHAR(10) NOT NULL DEFAULT 'INR',
    payment_method   VARCHAR(30) NOT NULL DEFAULT 'SIMULATED_UPI',
    status           VARCHAR(20) NOT NULL DEFAULT 'PENDING'
                     CHECK (status IN ('PENDING', 'PAID', 'FAILED', 'REFUNDED')),
    is_simulated     BOOLEAN NOT NULL DEFAULT TRUE,
    transaction_ref  VARCHAR(120) NOT NULL UNIQUE,
    idempotency_key  VARCHAR(120) UNIQUE,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_payments_customer ON payments (customer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_payments_status ON payments (status);

CREATE TABLE IF NOT EXISTS refunds (
    refund_id    BIGSERIAL PRIMARY KEY,
    payment_id   BIGINT NOT NULL REFERENCES payments(payment_id) ON DELETE CASCADE,
    order_id     INT NOT NULL UNIQUE REFERENCES orders(order_id) ON DELETE CASCADE,
    amount       NUMERIC(12, 2) NOT NULL CHECK (amount >= 0),
    reason       TEXT,
    status       VARCHAR(20) NOT NULL DEFAULT 'COMPLETED'
                 CHECK (status IN ('PENDING', 'COMPLETED', 'FAILED')),
    refund_ref   VARCHAR(120) NOT NULL UNIQUE,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_refunds_payment ON refunds (payment_id);

CREATE TABLE IF NOT EXISTS inventory_transactions (
    tx_id            BIGSERIAL PRIMARY KEY,
    order_id         INT REFERENCES orders(order_id) ON DELETE SET NULL,
    product_id       INT NOT NULL REFERENCES products(product_id) ON DELETE CASCADE,
    warehouse_id     INT REFERENCES warehouse(warehouse_id) ON DELETE SET NULL,
    tx_type          VARCHAR(20) NOT NULL
                     CHECK (tx_type IN ('RESERVE', 'DEDUCT', 'RELEASE', 'RESTORE', 'RESTOCK', 'ADJUSTMENT')),
    quantity_change  INT NOT NULL,
    previous_stock   INT NOT NULL CHECK (previous_stock >= 0),
    new_stock        INT NOT NULL CHECK (new_stock >= 0),
    idempotency_key  VARCHAR(160) UNIQUE,
    actor_id         INT REFERENCES customers(customer_id) ON DELETE SET NULL,
    note             TEXT,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_inv_tx_product_time ON inventory_transactions (product_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_inv_tx_order ON inventory_transactions (order_id);
CREATE INDEX IF NOT EXISTS idx_inv_tx_type ON inventory_transactions (tx_type);
```

---

### Step 11 — Stock Reservations (`backend/sql/11_create_stock_reservations.sql`)
- **Depends on:** `02` (`products`), `05` (`orders`), `06` (`warehouse`)
- **Purpose:** E3 idempotent warehouse reservation holds with `UNIQUE (order_id, round_no, plan_rank, warehouse_id, product_id)`.

```sql
CREATE TABLE IF NOT EXISTS stock_reservations (
    reservation_id  BIGSERIAL PRIMARY KEY,
    order_id        INT NOT NULL REFERENCES orders(order_id) ON DELETE CASCADE,
    warehouse_id    INT NOT NULL REFERENCES warehouse(warehouse_id) ON DELETE RESTRICT,
    product_id      INT NOT NULL REFERENCES products(product_id) ON DELETE RESTRICT,
    round_no        SMALLINT NOT NULL DEFAULT 1,
    plan_rank       SMALLINT NOT NULL DEFAULT 1,
    quantity        INT NOT NULL CHECK (quantity > 0),
    status          VARCHAR(20) NOT NULL DEFAULT 'RESERVED'
                    CHECK (status IN ('RESERVED', 'CONFIRMED', 'RELEASED', 'RESTORED')),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (order_id, round_no, plan_rank, warehouse_id, product_id)
);

CREATE INDEX IF NOT EXISTS idx_stock_res_order_status ON stock_reservations (order_id, status);
CREATE INDEX IF NOT EXISTS idx_stock_res_wh_prod ON stock_reservations (warehouse_id, product_id, status);
```

---

### Step 12 — Activity Logs & Admin Alerts (`backend/sql/12_create_activity_logs.sql`)
- **Depends on:** `01` (`customers`), `02` (`products`), `05` (`orders`), `06` (`warehouse`)
- **Purpose:** Cross-engine operational audit trail and low-stock/system alerts.

```sql
CREATE TABLE IF NOT EXISTS activity_logs (
    log_id       BIGSERIAL PRIMARY KEY,
    engine       VARCHAR(10) NOT NULL CHECK (engine IN ('E1', 'E2', 'E3', 'E4', 'SYSTEM')),
    action       VARCHAR(80) NOT NULL,
    entity_type  VARCHAR(40),
    entity_id    VARCHAR(60),
    actor_id     INT REFERENCES customers(customer_id) ON DELETE SET NULL,
    severity     VARCHAR(15) NOT NULL DEFAULT 'INFO'
                 CHECK (severity IN ('INFO', 'WARN', 'ERROR', 'CRITICAL')),
    message      TEXT NOT NULL,
    metadata     JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_activity_logs_time ON activity_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_activity_logs_engine ON activity_logs (engine, created_at DESC);

CREATE TABLE IF NOT EXISTS admin_alerts (
    alert_id      BIGSERIAL PRIMARY KEY,
    alert_type    VARCHAR(40) NOT NULL,
    severity      VARCHAR(15) NOT NULL DEFAULT 'WARN'
                  CHECK (severity IN ('INFO', 'WARN', 'ERROR', 'CRITICAL')),
    product_id    INT REFERENCES products(product_id) ON DELETE CASCADE,
    warehouse_id  INT REFERENCES warehouse(warehouse_id) ON DELETE CASCADE,
    order_id      INT REFERENCES orders(order_id) ON DELETE CASCADE,
    message       TEXT NOT NULL,
    is_resolved   BOOLEAN NOT NULL DEFAULT FALSE,
    resolved_by   INT REFERENCES customers(customer_id) ON DELETE SET NULL,
    resolved_at   TIMESTAMPTZ,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_admin_alerts_open ON admin_alerts (is_resolved, created_at DESC);
```

---

### Step 13 — Dashboard Metrics & Consistency Views (`backend/sql/13_create_dashboard_metrics.sql`)
- **Depends on:** `02`, `03`, `05`, `06`, `09`
- **Purpose:** Metric snapshots and real-time consistency views (`v_inventory_consistency`, `v_order_fulfilment_summary`).

```sql
CREATE TABLE IF NOT EXISTS dashboard_metrics (
    metric_key    VARCHAR(80) PRIMARY KEY,
    metric_value  JSONB NOT NULL DEFAULT '{}'::jsonb,
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE OR REPLACE VIEW v_inventory_consistency AS
SELECT
    p.product_id,
    p.sku,
    p.product_name,
    i.stock_quantity AS inventory_stock,
    COALESCE(SUM(ws.quantity_available), 0)::INT AS warehouse_stock_total,
    i.reserved_quantity AS inventory_reserved,
    COALESCE(SUM(ws.reserved_quantity), 0)::INT AS warehouse_reserved_total,
    (i.stock_quantity = COALESCE(SUM(ws.quantity_available), 0)) AS is_consistent
FROM products p
JOIN inventory i ON i.product_id = p.product_id
LEFT JOIN warehouse_stock ws ON ws.product_id = p.product_id
GROUP BY p.product_id, p.sku, p.product_name, i.stock_quantity, i.reserved_quantity;

CREATE OR REPLACE VIEW v_order_fulfilment_summary AS
SELECT
    o.order_id,
    o.customer_id,
    o.status AS order_status,
    o.order_type,
    o.total_amount,
    o.created_at,
    COUNT(s.shipment_id) FILTER (WHERE s.status <> 'FAILED') AS active_shipments,
    COUNT(s.shipment_id) FILTER (WHERE s.status = 'SHIPPED') AS shipped_parts
FROM orders o
LEFT JOIN shipment s ON s.order_id = o.order_id
GROUP BY o.order_id;
```

---

### Step 14 — Seed Initial Data (`backend/sql/14_seed_initial_data.sql`)
- **Depends on:** `01` through `13`
- **Purpose:** Inserts mandatory operational baseline data (warehouses, workload rows, road graph) plus initial sample catalog products, synchronized stock, and demo login accounts (`Admin@123`, `Staff@123`, `Customer@123`).

```sql
-- 1. Warehouses (Regions 1, 2, 3) [Mandatory for E2]
INSERT INTO warehouse (name, region_id, avg_processing_min, is_active)
VALUES
    ('Hubballi Warehouse', 1, 20, TRUE),
    ('Bengaluru Warehouse', 2, 30, TRUE),
    ('Pune Warehouse', 3, 25, TRUE)
ON CONFLICT (name) DO NOTHING;

-- 2. Initialize E2 workload rows for all warehouses [Mandatory for E2]
INSERT INTO e2_workload (warehouse_id, pending_orders)
SELECT warehouse_id, 0
FROM warehouse
ON CONFLICT (warehouse_id) DO NOTHING;

-- 3. Road map (km, one row per direction). Regions 1-3 = warehouses, 4-5 = customer delivery areas. [Mandatory for E2]
INSERT INTO route (from_region_id, to_region_id, distance_km)
VALUES
    (1, 2, 410), (2, 1, 410),
    (1, 3, 420), (3, 1, 420),
    (2, 3, 840), (3, 2, 840),
    (1, 4, 30),  (4, 1, 30),
    (2, 5, 25),  (5, 2, 25),
    (4, 5, 440), (5, 4, 440),
    (3, 4, 450), (4, 3, 450),
    (3, 5, 840), (5, 3, 840)
ON CONFLICT (from_region_id, to_region_id) DO NOTHING;

-- 4. Sample catalog products [Initial Catalog Seed]
INSERT INTO products (sku, product_name, description, price, category, is_active)
VALUES
    ('EKT-1001', 'Wireless Ergonomic Mouse', '2.4GHz silent wireless mouse with adjustable DPI and USB-C rechargeable battery.', 899.00, 'Peripherals', TRUE),
    ('EKT-1002', 'Mechanical Gaming Keyboard', 'Hot-swappable tactile switches, aluminum frame, and per-key white backlight.', 3299.00, 'Peripherals', TRUE),
    ('EKT-1003', 'USB-C 7-in-1 Multiport Hub', '4K HDMI, 100W PD pass-through, Gigabit Ethernet, and dual USB 3.0 ports.', 1699.00, 'Accessories', TRUE),
    ('EKT-1004', 'Noise-Cancelling Headphones', 'Over-ear Bluetooth 5.3 headphones with 40-hour battery life and multipoint pairing.', 4499.00, 'Audio', TRUE),
    ('EKT-1005', '27-inch QHD IPS Monitor', '2560x1440 100Hz anti-glare display with height-adjustable ergonomic stand.', 18999.00, 'Displays', TRUE),
    ('EKT-1006', 'NVMe 1TB External SSD', 'Rugged USB 3.2 Gen 2 portable SSD up to 1050 MB/s read speed.', 6499.00, 'Storage', TRUE)
ON CONFLICT (sku) DO NOTHING;

-- 5. Seed warehouse stock (split across warehouses) ONLY for products without warehouse_stock rows yet
INSERT INTO warehouse_stock (warehouse_id, product_id, quantity_available, reserved_quantity)
SELECT
    w.warehouse_id,
    p.product_id,
    CASE
        WHEN p.sku = 'EKT-1001' THEN CASE w.region_id WHEN 1 THEN 10 WHEN 2 THEN 12 ELSE 8 END
        WHEN p.sku = 'EKT-1002' THEN CASE w.region_id WHEN 1 THEN 6  WHEN 2 THEN 8  ELSE 6 END
        WHEN p.sku = 'EKT-1003' THEN CASE w.region_id WHEN 1 THEN 8  WHEN 2 THEN 10 ELSE 7 END
        WHEN p.sku = 'EKT-1004' THEN CASE w.region_id WHEN 1 THEN 4  WHEN 2 THEN 5  ELSE 3 END
        WHEN p.sku = 'EKT-1005' THEN CASE w.region_id WHEN 1 THEN 2  WHEN 2 THEN 3  ELSE 2 END
        WHEN p.sku = 'EKT-1006' THEN CASE w.region_id WHEN 1 THEN 5  WHEN 2 THEN 6  ELSE 4 END
        ELSE 5
    END,
    0
FROM products p
CROSS JOIN warehouse w
ON CONFLICT (warehouse_id, product_id) DO NOTHING;

-- 6. Synchronize central inventory table so inventory.stock_quantity == SUM(warehouse_stock.quantity_available)
INSERT INTO inventory (product_id, stock_quantity, reserved_quantity, low_stock_threshold)
SELECT
    p.product_id,
    COALESCE(SUM(ws.quantity_available), 0)::INT,
    COALESCE(SUM(ws.reserved_quantity), 0)::INT,
    5
FROM products p
LEFT JOIN warehouse_stock ws ON ws.product_id = p.product_id
GROUP BY p.product_id
ON CONFLICT (product_id) DO UPDATE
SET stock_quantity = EXCLUDED.stock_quantity,
    reserved_quantity = EXCLUDED.reserved_quantity,
    updated_at = CURRENT_TIMESTAMP;

-- 7. Demo user accounts (Passwords: Admin@123, Staff@123, Customer@123)
INSERT INTO customers (name, email, password_hash, role)
VALUES
    ('eKart Admin', 'admin@ekart.local', '$2b$10$UyQ4qUEjWe0Ekrwh1z4FwOYMi5KHlt1tg7tGKqlt/nZL03TwusG0G', 'ADMIN'),
    ('Warehouse Staff', 'staff@ekart.local', '$2b$10$qKVAeMY.tR8r8amFp1XoEOYIDgCuS2rpHCn7o3IWhu.0su2iwTVLO', 'STAFF'),
    ('Demo Customer', 'customer@ekart.local', '$2b$10$75obmEgtnxC4dqA39ot0sOjG4WCRARPGww9dUeZAeSty9iQaVoH9W', 'CUSTOMER')
ON CONFLICT (email) DO UPDATE
SET password_hash = EXCLUDED.password_hash,
    role = EXCLUDED.role,
    updated_at = CURRENT_TIMESTAMP
WHERE customers.email IN ('admin@ekart.local', 'staff@ekart.local', 'customer@ekart.local');

-- 8. Initial dashboard metric snapshot
INSERT INTO dashboard_metrics (metric_key, metric_value)
VALUES ('seed_status', '{"initialized": true, "source": "14_seed_initial_data.sql"}'::jsonb)
ON CONFLICT (metric_key) DO UPDATE
SET metric_value = EXCLUDED.metric_value,
    updated_at = CURRENT_TIMESTAMP;
```

---

### Step 15 — Returns, Exchanges & Delivery Migration (`backend/sql/15_returns_exchanges_migration.sql`)
- **Depends on:** `01`, `02`, `05`, `06`, `10`
- **Purpose:** Adds `DELIVERED` order status & `delivered_at`, `RETURN_RESTORE` transaction type, `refunds.updated_at`, and `returns` + `exchanges` tables.

```sql
-- 1. Delivery timestamp and DELIVERED status support on orders
ALTER TABLE orders
    ADD COLUMN IF NOT EXISTS delivered_at TIMESTAMPTZ;

ALTER TABLE orders
    DROP CONSTRAINT IF EXISTS orders_status_check;

ALTER TABLE orders
    ADD CONSTRAINT orders_status_check
    CHECK (status IN ('PENDING', 'CONFIRMED', 'ALLOCATED', 'PICKED', 'PACKED', 'SHIPPED', 'DELIVERED', 'CANCELLED', 'FAILED'));

-- 2. Returned stock transaction type on inventory_transactions
ALTER TABLE inventory_transactions
    DROP CONSTRAINT IF EXISTS inventory_transactions_tx_type_check;

ALTER TABLE inventory_transactions
    ADD CONSTRAINT inventory_transactions_tx_type_check
    CHECK (tx_type IN ('RESERVE', 'DEDUCT', 'RELEASE', 'RESTORE', 'RESTOCK', 'ADJUSTMENT', 'RETURN_RESTORE'));

-- 3. Refunds updated_at timestamp and query indexes
ALTER TABLE refunds
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP;

CREATE INDEX IF NOT EXISTS idx_refunds_status ON refunds (status);
CREATE INDEX IF NOT EXISTS idx_refunds_created ON refunds (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_payments_created ON payments (created_at DESC);

-- 4. Product return requests
CREATE TABLE IF NOT EXISTS returns (
    return_id             BIGSERIAL PRIMARY KEY,
    order_id              INT NOT NULL REFERENCES orders(order_id) ON DELETE CASCADE,
    customer_id           INT NOT NULL REFERENCES customers(customer_id) ON DELETE RESTRICT,
    product_id            INT NOT NULL REFERENCES products(product_id) ON DELETE RESTRICT,
    quantity              INT NOT NULL CHECK (quantity > 0),
    refund_amount         NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (refund_amount >= 0),
    reason                TEXT NOT NULL,
    staff_note            TEXT,
    status                VARCHAR(20) NOT NULL DEFAULT 'PENDING'
                          CHECK (status IN ('PENDING', 'APPROVED', 'COMPLETED', 'REJECTED')),
    return_ref            VARCHAR(120) NOT NULL UNIQUE,
    stock_restored        BOOLEAN NOT NULL DEFAULT FALSE,
    restored_warehouse_id INT REFERENCES warehouse(warehouse_id) ON DELETE SET NULL,
    refund_id             BIGINT REFERENCES refunds(refund_id) ON DELETE SET NULL,
    reviewed_by           INT REFERENCES customers(customer_id) ON DELETE SET NULL,
    created_at            TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at            TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_returns_active_order_product
    ON returns (order_id, product_id)
    WHERE status IN ('PENDING', 'APPROVED', 'COMPLETED');
CREATE INDEX IF NOT EXISTS idx_returns_customer ON returns (customer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_returns_status ON returns (status);
CREATE INDEX IF NOT EXISTS idx_returns_order ON returns (order_id);

-- 5. Product exchange requests
CREATE TABLE IF NOT EXISTS exchanges (
    exchange_id            BIGSERIAL PRIMARY KEY,
    order_id               INT NOT NULL REFERENCES orders(order_id) ON DELETE CASCADE,
    customer_id            INT NOT NULL REFERENCES customers(customer_id) ON DELETE RESTRICT,
    original_product_id    INT NOT NULL REFERENCES products(product_id) ON DELETE RESTRICT,
    replacement_product_id INT NOT NULL REFERENCES products(product_id) ON DELETE RESTRICT,
    quantity               INT NOT NULL CHECK (quantity > 0),
    reason                 TEXT NOT NULL,
    staff_note             TEXT,
    status                 VARCHAR(20) NOT NULL DEFAULT 'PENDING'
                           CHECK (status IN ('PENDING', 'APPROVED', 'ALLOCATED', 'COMPLETED', 'REJECTED')),
    exchange_ref           VARCHAR(120) NOT NULL UNIQUE,
    replacement_order_id   INT REFERENCES orders(order_id) ON DELETE SET NULL,
    reviewed_by            INT REFERENCES customers(customer_id) ON DELETE SET NULL,
    created_at             TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at             TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_exchanges_active_order_product
    ON exchanges (order_id, original_product_id)
    WHERE status IN ('PENDING', 'APPROVED', 'ALLOCATED', 'COMPLETED');
CREATE INDEX IF NOT EXISTS idx_exchanges_customer ON exchanges (customer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_exchanges_status ON exchanges (status);
CREATE INDEX IF NOT EXISTS idx_exchanges_order ON exchanges (order_id);
```

---

### Step 16 — E3 Indexes & Reserved Quantity Consistency (`backend/sql/16_e3_optimization_and_consistency.sql`)
- **Depends on:** `01` through `15`
- **Purpose:** Adds composite query indexes used by E3/E4 and synchronizes `inventory.reserved_quantity` non-destructively.

```sql
CREATE INDEX IF NOT EXISTS idx_inv_tx_order_type
    ON inventory_transactions (order_id, tx_type)
    WHERE order_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_activity_logs_engine_log
    ON activity_logs (engine, log_id DESC);

CREATE INDEX IF NOT EXISTS idx_shipment_order_status
    ON shipment (order_id, status);

CREATE INDEX IF NOT EXISTS idx_order_allocation_order_status
    ON order_allocation (order_id, status);

UPDATE inventory i
SET reserved_quantity = COALESCE((
        SELECT SUM(ws.reserved_quantity)::INT
        FROM warehouse_stock ws
        WHERE ws.product_id = i.product_id
    ), 0) + COALESCE((
        SELECT SUM(od.quantity)::INT
        FROM order_details od
        JOIN orders o ON o.order_id = od.order_id
        WHERE od.product_id = i.product_id
          AND o.status = 'CONFIRMED'
          AND NOT EXISTS (
              SELECT 1 FROM stock_reservations sr
              WHERE sr.order_id = o.order_id
                AND sr.product_id = od.product_id
                AND sr.status IN ('RESERVED', 'CONFIRMED')
          )
    ), 0),
    updated_at = CURRENT_TIMESTAMP
WHERE i.reserved_quantity <> COALESCE((
        SELECT SUM(ws.reserved_quantity)::INT
        FROM warehouse_stock ws
        WHERE ws.product_id = i.product_id
    ), 0) + COALESCE((
        SELECT SUM(od.quantity)::INT
        FROM order_details od
        JOIN orders o ON o.order_id = od.order_id
        WHERE od.product_id = i.product_id
          AND o.status = 'CONFIRMED'
          AND NOT EXISTS (
              SELECT 1 FROM stock_reservations sr
              WHERE sr.order_id = o.order_id
                AND sr.product_id = od.product_id
                AND sr.status IN ('RESERVED', 'CONFIRMED')
          )
    ), 0);
```

---

## 4. PostgreSQL Functions & Triggers Note
The optimized e-Kart backend manages all multi-table mutations, concurrency locks (`SELECT ... FOR UPDATE`), and timestamp updates (`updated_at = CURRENT_TIMESTAMP`) inside parameterized `BEGIN ... COMMIT / ROLLBACK` transactions in `backend/e3/` (`transactionManager.js`, `inventoryRepository.js`, `inventoryService.js`, `stockReservation.js`, `paymentService.js`, `refundService.js`, `returnExchangeService.js`). No custom PL/pgSQL triggers or stored procedures are required by the application code.

---

## 5. Key Transactional & Concurrency Queries (Reference)

These are the core parameterized patterns executed by the backend (do not run manually as setup):
- **Row-level deterministic lock (`E3`):**
  `SELECT p.product_id, p.product_name, p.price, p.is_active, i.stock_quantity, i.reserved_quantity, i.low_stock_threshold FROM products p JOIN inventory i ON i.product_id = p.product_id WHERE p.product_id = ANY($1::int[]) ORDER BY p.product_id ASC FOR UPDATE OF i;`
- **Atomic overselling-safe batch deduction (`E3`):**
  `UPDATE inventory i SET stock_quantity = i.stock_quantity - u.qty, reserved_quantity = i.reserved_quantity + u.qty, updated_at = CURRENT_TIMESTAMP FROM UNNEST($1::int[], $2::int[]) AS u(product_id, qty) WHERE i.product_id = u.product_id AND i.stock_quantity >= u.qty RETURNING ...;`
- **Warehouse pair locking (`E3` / `E2`):**
  `SELECT ws.warehouse_id, ws.product_id, ws.quantity_available, ws.reserved_quantity FROM warehouse_stock ws JOIN UNNEST($1::int[], $2::int[]) AS req(warehouse_id, product_id) ON ws.warehouse_id = req.warehouse_id AND ws.product_id = req.product_id ORDER BY ws.warehouse_id ASC, ws.product_id ASC FOR UPDATE OF ws;`

---

## 6. Post-Setup Verification Queries

Run these `SELECT` queries in the Neon SQL Editor after running Steps 01–16:

```sql
-- 1. Verify all 22 tables exist
SELECT table_name
FROM information_schema.tables
WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
ORDER BY table_name;

-- 2. Verify all views exist
SELECT table_name
FROM information_schema.views
WHERE table_schema = 'public'
ORDER BY table_name;

-- 3. Verify central inventory matches warehouse_stock totals (all rows must have is_consistent = true)
SELECT * FROM v_inventory_consistency ORDER BY product_id;

-- 4. Verify warehouses, routes, products, and demo accounts
SELECT warehouse_id, name, region_id, avg_processing_min, is_active FROM warehouse ORDER BY warehouse_id;
SELECT COUNT(*) AS route_count FROM route;
SELECT product_id, sku, product_name, price, category, is_active FROM products ORDER BY product_id;
SELECT customer_id, name, email, role FROM customers ORDER BY customer_id;

-- 5. Verify foreign-key relationships
SELECT
    tc.table_name,
    kcu.column_name,
    ccu.table_name AS references_table,
    ccu.column_name AS references_column
FROM information_schema.table_constraints AS tc
JOIN information_schema.key_column_usage AS kcu
  ON tc.constraint_name = kcu.constraint_name
JOIN information_schema.constraint_column_usage AS ccu
  ON ccu.constraint_name = tc.constraint_name
WHERE tc.constraint_type = 'FOREIGN KEY'
  AND tc.table_schema = 'public'
ORDER BY tc.table_name, kcu.column_name;
```
