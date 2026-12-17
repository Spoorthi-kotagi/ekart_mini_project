# E3 frontend integration notes

## Run / build
```bash
cd frontend
npm install              # (if node_modules came from another OS, delete node_modules first)
# optional: echo "VITE_API_URL=http://localhost:5000" > .env.local
npm run dev              # http://localhost:5173
npm run lint
npm run build            # output: frontend/dist
npm run preview
```
Backend (separate terminal): `cd backend && npm install && node server.js` (needs `backend/.env`; see `.env.example`).

## Deploy (static site)
1. Set `VITE_API_URL` to your deployed backend URL in the host's build environment (it is baked in at build time).
2. Build command `npm run build`, publish directory `dist`.
3. The app uses real URL paths (`/operations`, `/orders`, ...). Configure an SPA fallback so unknown paths serve `index.html`
   (Netlify: `/* /index.html 200` in `public/_redirects`; Vercel: rewrite `/(.*)` to `/index.html`).
4. On the backend set `CORS_ORIGIN` to the deployed frontend origin (comma-separated for several).
5. Admin/staff accounts are provisioned in the database (set `customers.role` to `ADMIN` or `STAFF`); registration only creates CUSTOMERs.

## Which API feeds which screen
| Operations tab | Endpoint(s) |
|---|---|
| System Overview & Alerts | GET /api/monitoring/summary, GET /api/inventory/alerts, POST /api/inventory/alerts/:id/resolve |
| Inventory Management | GET /api/inventory, POST /api/inventory/adjust |
| Stock Reservations | GET /api/inventory/reservations (`?orderId=`) |
| Payment Management | GET /api/payments, GET /api/orders/:id (per-order detail) |
| Refund Management | GET /api/orders (list), GET /api/orders/:id (per-order detail), POST /api/orders/:id/cancel |
| Transaction Monitoring | GET /api/payments, GET /api/inventory/transactions (`?orderId=&limit=`) |
| Fulfilment & Shipments | GET /api/fulfilment, PUT /api/fulfilment/orders/:id/stage, POST /api/fulfilment/reallocate |
| Activity Logs | GET /api/monitoring/logs (`?engine=&limit=`) |

## E3 business rules
* `GET /api/payments` returns up to 500 actual payment rows. Customers see only their own rows; STAFF and ADMIN see all rows.
* Payment records are written by E3 in the same transaction as order placement. UPI and card are simulated as PAID; simulated
  Cash on Delivery remains PENDING. No real payment gateway is connected.
* A customer requests a refund by cancelling an eligible PAID order in My Orders. The existing E3 cancellation transaction
  restores stock and creates one COMPLETED simulated refund. The schema supports PENDING, COMPLETED, and FAILED refunds; there
  is no separate refund approval workflow or REQUESTED / APPROVED / REJECTED state.
* Reservation statuses are RESERVED, CONFIRMED, RELEASED, RESTORED. There is no "consumed" status.
* Inventory transactions have no status or reference field; the `note` text is shown as the reference.
