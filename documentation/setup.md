# e-Kart Setup, Execution & Deployment Guide

## 1. Extract the Archive
Extract `eKart_Inventory_Management_OPTIMIZED_FINAL.zip` to a local folder and open it in VS Code.

## 2. Configure Neon PostgreSQL & Backend Environment
1. Create a project in [Neon Console](https://console.neon.tech/) (e.g., `ekart-inventory`) and copy your `DATABASE_URL` connection string (ending in `?sslmode=require`).
2. Copy `backend/.env.example` to `backend/.env` and fill in `DATABASE_URL`, a strong random `JWT_SECRET`, and a strong random `E2_TOKEN`.
3. Open the **Neon SQL Editor** and execute `backend/sql/01_create_users_auth.sql` through `backend/sql/16_e3_optimization_and_consistency.sql` **in numbered order** (see `documentation/DATABASE_SETUP_AND_SQL_REFERENCE.md` for copy-pasteable sections and verification queries, or run `psql "$DATABASE_URL" -f backend/sql/00_master_setup.sql`).

## 3. Install Dependencies & Verify Backend
```bash
cd backend
npm install
node test-db.js   # Verify Neon PostgreSQL connectivity
npm test          # Run 72 automated E1/E2/E3/E4/API unit & integration tests
npm start
```
The backend listens on `http://localhost:5000` by default.

## 4. Install Dependencies & Start Frontend
(Optional) Copy `frontend/.env.example` to `frontend/.env` if your backend URL differs from `http://localhost:5000`.
```bash
cd frontend
npm install
npm run lint
npm run build
npm run dev
```
Open `http://localhost:5173`.

## 5. Reconnecting GitHub & Deploying to Render / Vercel
1. **GitHub:** Initialize or push this folder to a fresh GitHub repository (`git init && git add . && git commit -m "Initial e-Kart setup"`). `.gitignore` excludes `.env*`, `node_modules/`, and `dist/`.
2. **Backend (Render Web Service):**
   - Root Directory: `backend`
   - Build Command: `npm install`
   - Start Command: `npm start`
   - Environment Variables: `DATABASE_URL` (Neon connection string), `PGSSLMODE=require`, `JWT_SECRET`, `E2_TOKEN`, `CORS_ORIGIN=https://<your-frontend-domain>`, `E1_WORKERS=4`, `E1_QUEUE_CAPACITY=500`, `RETURN_WINDOW_DAYS=7`.
   - Health Check Path: `/api/health`.
3. **Frontend (Render Static Site or Vercel):**
   - Root Directory: `frontend`
   - Build Command: `npm install && npm run build`
   - Publish / Output Directory: `dist`
   - Environment Variable: `VITE_API_URL=https://<your-render-backend-domain>`
   - SPA Rewrite Rule: On Vercel, `frontend/vercel.json` is already configured. On Render Static Site, add a **Rewrite** rule: Source `/*` -> Destination `/index.html`.
