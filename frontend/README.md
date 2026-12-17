# E4 — eKart Control & Monitor Dashboard (Web Technology Engine)

React + Vite + Material UI frontend for e-Kart, preserving the navy (`#0f2454`) card-based design while connecting all customer and staff/admin workflows to the live backend APIs.

## Implemented Views
- **Login & Register** (`LoginPage.jsx`, `RegisterPage.jsx`) — JWT authentication with role awareness (`CUSTOMER`, `STAFF`, `ADMIN`).
- **Dashboard** (`DashboardPage.jsx`) — Summary cards, featured products, and live warehouse workload & system health telemetry.
- **Products Catalog** (`ProductsPage.jsx`, `ProductDetailsDialog.jsx`) — Live product listing, search, stock chips, and per-warehouse availability modal.
- **Shopping Cart & Checkout** (`CartPage.jsx`, `PlaceOrderPage.jsx`) — Persistent cart, quantity validation, Plus/Regular delivery selection, delivery area, simulated payment method, and allocation confirmation.
- **My Orders** (`MyOrdersPage.jsx`) — Order history, payment/refund badges, shipment ETA tracking, and pre-packing order cancellation.
- **Operations & Engine Monitor** (`OperationsPage.jsx`) — Role-protected (`STAFF`/`ADMIN`) tabs for E1/E2 metrics, Admin Alerts, E3 Inventory Synchronization & Restock, Product Creation, E2 Fulfilment Stage Controls (`PICKED -> PACKED -> SHIPPED` / `Reallocate`), and Transaction & Activity Logs.

## Scripts
```bash
npm install
npm run dev     # Start Vite dev server (http://localhost:5173)
npm run lint    # Run ESLint
npm run build   # Build production bundle
```
