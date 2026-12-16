"use strict";

/**
 * Transactional in-memory PostgreSQL pool simulator for E3 testing.
 * Supports real BEGIN / COMMIT / ROLLBACK snapshots and async row-level FOR UPDATE locking
 * so concurrency, rollback, overselling, and idempotency tests run deterministically offline.
 */
function cloneState(s) {
  return JSON.parse(JSON.stringify(s));
}

function createTransactionalMockPool(initial = {}) {
  const { extendQuery = null, ...initialState } = initial;
  let state = {
    nextOrderId: 1,
    nextPaymentId: 1,
    nextRefundId: 1,
    nextTxId: 1,
    nextResId: 1,
    nextAlertId: 1,
    nextLogId: 1,
    products: [
      { product_id: 1, sku: "EKT-1", product_name: "Wireless Mouse", category: "Peripherals", price: 899, is_active: true },
      { product_id: 2, sku: "EKT-2", product_name: "USB-C Hub", category: "Accessories", price: 1499, is_active: true },
    ],
    inventory: [
      { product_id: 1, stock_quantity: 5, reserved_quantity: 0, low_stock_threshold: 2, updated_at: new Date().toISOString() },
      { product_id: 2, stock_quantity: 10, reserved_quantity: 0, low_stock_threshold: 2, updated_at: new Date().toISOString() },
    ],
    warehouses: [
      { warehouse_id: 1, name: "Hubballi Warehouse", region_id: 1, avg_processing_min: 20, is_active: true },
      { warehouse_id: 2, name: "Bengaluru Warehouse", region_id: 2, avg_processing_min: 30, is_active: true },
    ],
    warehouseStock: [
      { warehouse_id: 1, product_id: 1, quantity_available: 3, reserved_quantity: 0 },
      { warehouse_id: 2, product_id: 1, quantity_available: 2, reserved_quantity: 0 },
      { warehouse_id: 1, product_id: 2, quantity_available: 6, reserved_quantity: 0 },
      { warehouse_id: 2, product_id: 2, quantity_available: 4, reserved_quantity: 0 },
    ],
    orders: [],
    orderDetails: [],
    shipments: [],
    orderAllocations: [],
    workload: { 1: 0, 2: 0 },
    payments: [],
    refunds: [],
    returns: [],
    exchanges: [],
    nextReturnId: 1,
    nextExchangeId: 1,
    inventoryTransactions: [],
    stockReservations: [],
    adminAlerts: [],
    activityLogs: [],
    ...initialState,
  };

  // Async mutex to serialize transactions touching locked rows (simulates PostgreSQL row lock queue)
  let lockChain = Promise.resolve();
  let injectFailureAfterQuery = null;

  function setInjectFailure(fn) {
    injectFailureAfterQuery = fn;
  }

  function execOnState(st, sql, params = []) {
    const q = sql.replace(/\s+/g, " ").trim();

    if (injectFailureAfterQuery) {
      injectFailureAfterQuery(q, st);
    }

    if (extendQuery) {
      const custom = extendQuery(st, q, params);
      if (custom !== undefined) return custom;
    }

    // Read-only product/inventory validation
    if (q.includes("FROM products p JOIN inventory i ON i.product_id = p.product_id WHERE p.product_id = ANY")) {
      const ids = params[0].map(Number);
      const rows = st.products
        .filter((p) => ids.includes(p.product_id))
        .sort((a, b) => a.product_id - b.product_id)
        .map((p) => {
          const inv = st.inventory.find((i) => i.product_id === p.product_id);
          return { ...p, ...inv };
        });
      return { rows, rowCount: rows.length };
    }

    if (q.includes("FROM warehouse_stock ws JOIN UNNEST($1::int[], $2::int[])")) {
      const whIds = params[0].map(Number);
      const prodIds = params[1].map(Number);
      const rows = [];
      for (let idx = 0; idx < whIds.length; idx++) {
        const row = st.warehouseStock.find((w) => w.warehouse_id === whIds[idx] && w.product_id === prodIds[idx]);
        if (row) rows.push({ ...row });
      }
      rows.sort((a, b) => a.warehouse_id - b.warehouse_id || a.product_id - b.product_id);
      return { rows, rowCount: rows.length };
    }

    if (q.includes("FROM warehouse_stock WHERE warehouse_id = $1 AND product_id = $2 FOR UPDATE")) {
      const row = st.warehouseStock.find(
        (w) => w.warehouse_id === Number(params[0]) && w.product_id === Number(params[1])
      );
      return { rows: row ? [{ ...row }] : [], rowCount: row ? 1 : 0 };
    }

    if (q.startsWith("SELECT warehouse_id, name FROM warehouse WHERE warehouse_id = $1")) {
      const wh = st.warehouses.find((w) => w.warehouse_id === Number(params[0]));
      return { rows: wh ? [{ warehouse_id: wh.warehouse_id, name: wh.name }] : [], rowCount: wh ? 1 : 0 };
    }

    if (q.startsWith("INSERT INTO warehouse_stock")) {
      const [wid, pid, qty] = params.map(Number);
      if (qty < 0) throw new Error("CHECK constraint failed: quantity_available >= 0");
      const existing = st.warehouseStock.find((w) => w.warehouse_id === wid && w.product_id === pid);
      if (existing) existing.quantity_available = qty;
      else st.warehouseStock.push({ warehouse_id: wid, product_id: pid, quantity_available: qty, reserved_quantity: 0 });
      return { rows: [], rowCount: 1 };
    }

    if (q.startsWith("UPDATE warehouse_stock ws SET quantity_available = ws.quantity_available - u.qty")) {
      const whIds = params[0].map(Number);
      const prodIds = params[1].map(Number);
      const qtys = params[2].map(Number);
      for (let idx = 0; idx < whIds.length; idx++) {
        const row = st.warehouseStock.find((w) => w.warehouse_id === whIds[idx] && w.product_id === prodIds[idx]);
        if (row && row.quantity_available >= qtys[idx]) {
          row.quantity_available -= qtys[idx];
          row.reserved_quantity += qtys[idx];
        }
      }
      return { rows: [], rowCount: whIds.length };
    }

    if (q.startsWith("UPDATE warehouse_stock ws SET quantity_available = ws.quantity_available + u.qty")) {
      const whIds = params[0].map(Number);
      const prodIds = params[1].map(Number);
      const qtys = params[2].map(Number);
      for (let idx = 0; idx < whIds.length; idx++) {
        const row = st.warehouseStock.find((w) => w.warehouse_id === whIds[idx] && w.product_id === prodIds[idx]);
        if (row) {
          row.quantity_available += qtys[idx];
          row.reserved_quantity = Math.max(0, row.reserved_quantity - qtys[idx]);
        }
      }
      return { rows: [], rowCount: whIds.length };
    }

    if (q.startsWith("UPDATE warehouse_stock ws SET reserved_quantity = GREATEST(ws.reserved_quantity - u.qty")) {
      const whIds = params[0].map(Number);
      const prodIds = params[1].map(Number);
      const qtys = params[2].map(Number);
      for (let idx = 0; idx < whIds.length; idx++) {
        const row = st.warehouseStock.find((w) => w.warehouse_id === whIds[idx] && w.product_id === prodIds[idx]);
        if (row) row.reserved_quantity = Math.max(0, row.reserved_quantity - qtys[idx]);
      }
      return { rows: [], rowCount: whIds.length };
    }

    if (q.startsWith("UPDATE warehouse_stock SET quantity_available = quantity_available - $1")) {
      const [qty, wid, pid] = params.map(Number);
      const row = st.warehouseStock.find((w) => w.warehouse_id === wid && w.product_id === pid);
      if (!row || row.quantity_available < qty) return { rows: [], rowCount: 0 };
      row.quantity_available -= qty;
      row.reserved_quantity += qty;
      return { rows: [], rowCount: 1 };
    }

    if (q.startsWith("UPDATE warehouse_stock SET quantity_available = quantity_available + $1")) {
      const [qty, wid, pid] = params.map(Number);
      const row = st.warehouseStock.find((w) => w.warehouse_id === wid && w.product_id === pid);
      if (!row) return { rows: [], rowCount: 0 };
      row.quantity_available += qty;
      row.reserved_quantity = Math.max(0, row.reserved_quantity - qty);
      return { rows: [], rowCount: 1 };
    }

    if (q.startsWith("UPDATE inventory i SET stock_quantity = i.stock_quantity - u.qty")) {
      const prodIds = params[0].map(Number);
      const qtys = params[1].map(Number);
      const updated = [];
      for (let idx = 0; idx < prodIds.length; idx++) {
        const inv = st.inventory.find((i) => i.product_id === prodIds[idx]);
        if (inv && inv.stock_quantity >= qtys[idx]) {
          inv.stock_quantity -= qtys[idx];
          inv.reserved_quantity += qtys[idx];
          updated.push({ ...inv });
        }
      }
      return { rows: updated, rowCount: updated.length };
    }

    if (q.startsWith("UPDATE inventory i SET stock_quantity = i.stock_quantity + u.qty")) {
      const prodIds = params[0].map(Number);
      const qtys = params[1].map(Number);
      const updated = [];
      for (let idx = 0; idx < prodIds.length; idx++) {
        const inv = st.inventory.find((i) => i.product_id === prodIds[idx]);
        if (inv) {
          inv.stock_quantity += qtys[idx];
          inv.reserved_quantity = Math.max(0, inv.reserved_quantity - qtys[idx]);
          updated.push({ ...inv });
        }
      }
      return { rows: updated, rowCount: updated.length };
    }

    if (q.startsWith("UPDATE inventory i SET reserved_quantity = GREATEST(i.reserved_quantity - u.qty")) {
      const prodIds = params[0].map(Number);
      const qtys = params[1].map(Number);
      const updated = [];
      for (let idx = 0; idx < prodIds.length; idx++) {
        const inv = st.inventory.find((i) => i.product_id === prodIds[idx]);
        if (inv) {
          inv.reserved_quantity = Math.max(0, inv.reserved_quantity - qtys[idx]);
          updated.push({ ...inv });
        }
      }
      return { rows: updated, rowCount: updated.length };
    }

    if (q.startsWith("UPDATE inventory SET stock_quantity = stock_quantity - $1")) {
      const [qty, pid] = params.map(Number);
      const inv = st.inventory.find((i) => i.product_id === pid);
      if (!inv || inv.stock_quantity < qty) return { rows: [], rowCount: 0 };
      inv.stock_quantity -= qty;
      inv.reserved_quantity += qty;
      return { rows: [{ ...inv }], rowCount: 1 };
    }

    if (q.startsWith("UPDATE inventory SET stock_quantity = stock_quantity + $1")) {
      const [qty, pid] = params.map(Number);
      const inv = st.inventory.find((i) => i.product_id === pid);
      if (!inv) return { rows: [], rowCount: 0 };
      inv.stock_quantity += qty;
      inv.reserved_quantity = Math.max(0, inv.reserved_quantity - qty);
      return { rows: [{ ...inv }], rowCount: 1 };
    }

    if (q.startsWith("UPDATE inventory SET reserved_quantity = GREATEST(reserved_quantity - $1")) {
      const [qty, pid] = params.map(Number);
      const inv = st.inventory.find((i) => i.product_id === pid);
      if (inv) inv.reserved_quantity = Math.max(0, inv.reserved_quantity - qty);
      return { rows: [], rowCount: inv ? 1 : 0 };
    }

    if (q.startsWith("UPDATE inventory SET reserved_quantity = reserved_quantity + $1")) {
      const [qty, pid] = params.map(Number);
      const inv = st.inventory.find((i) => i.product_id === pid);
      if (inv) inv.reserved_quantity += qty;
      return { rows: [], rowCount: inv ? 1 : 0 };
    }

    if (q.startsWith("UPDATE inventory i SET stock_quantity = COALESCE(ws_tot.avail")) {
      const pids = params[0].map(Number);
      const rows = [];
      for (const pid of pids) {
        const inv = st.inventory.find((i) => i.product_id === pid);
        if (!inv) continue;
        inv.stock_quantity = st.warehouseStock.filter((w) => w.product_id === pid).reduce((s, w) => s + w.quantity_available, 0);
        inv.reserved_quantity = st.warehouseStock.filter((w) => w.product_id === pid).reduce((s, w) => s + w.reserved_quantity, 0);
        rows.push({ ...inv });
      }
      return { rows, rowCount: rows.length };
    }

    if (q.startsWith("UPDATE inventory i SET stock_quantity = COALESCE")) {
      const pid = Number(params[0]);
      const inv = st.inventory.find((i) => i.product_id === pid);
      if (!inv) return { rows: [], rowCount: 0 };
      const sumAvail = st.warehouseStock.filter((w) => w.product_id === pid).reduce((s, w) => s + w.quantity_available, 0);
      const sumRes = st.warehouseStock.filter((w) => w.product_id === pid).reduce((s, w) => s + w.reserved_quantity, 0);
      inv.stock_quantity = sumAvail;
      inv.reserved_quantity = sumRes;
      return { rows: [{ ...inv }], rowCount: 1 };
    }

    if (q.includes("FROM orders WHERE request_id = $1")) {
      const ord = st.orders.find((o) => o.request_id === params[0]);
      return { rows: ord ? [{ ...ord }] : [], rowCount: ord ? 1 : 0 };
    }

    if (q.startsWith("INSERT INTO orders")) {
      if (params[6] && st.orders.some((o) => o.request_id === params[6])) {
        const err = new Error("duplicate key value violates unique constraint");
        err.code = "23505";
        throw err;
      }
      const ord = {
        order_id: st.nextOrderId++,
        customer_id: Number(params[0]),
        product_id: Number(params[1]),
        quantity: Number(params[2]),
        total_amount: Number(params[3]),
        status: "CONFIRMED",
        order_type: params[4],
        shipping_region_id: Number(params[5]),
        request_id: params[6],
        cancellation_reason: null,
        created_at: new Date().toISOString(),
      };
      st.orders.push(ord);
      return { rows: [{ ...ord }], rowCount: 1 };
    }

    if (q.startsWith("INSERT INTO order_details (order_id, product_id, quantity, unit_price) SELECT")) {
      const order_id = Number(params[0]);
      const pIds = params[1].map(Number);
      const qtys = params[2].map(Number);
      const prices = params[3].map(Number);
      for (let idx = 0; idx < pIds.length; idx++) {
        const existing = st.orderDetails.find((d) => d.order_id === order_id && d.product_id === pIds[idx]);
        if (existing) {
          existing.quantity = qtys[idx];
          existing.unit_price = prices[idx];
        } else {
          st.orderDetails.push({ order_id, product_id: pIds[idx], quantity: qtys[idx], unit_price: prices[idx] });
        }
      }
      return { rows: [], rowCount: pIds.length };
    }

    if (q.startsWith("INSERT INTO order_details")) {
      const [order_id, product_id, quantity, unit_price] = params.map(Number);
      const existing = st.orderDetails.find((d) => d.order_id === order_id && d.product_id === product_id);
      if (existing) {
        existing.quantity = quantity;
        existing.unit_price = unit_price;
      } else {
        st.orderDetails.push({ order_id, product_id, quantity, unit_price });
      }
      return { rows: [], rowCount: 1 };
    }

    if (q.includes("FROM orders WHERE order_id = $1 FOR UPDATE")) {
      const ord = st.orders.find((o) => o.order_id === Number(params[0]));
      return { rows: ord ? [{ ...ord }] : [], rowCount: ord ? 1 : 0 };
    }

    if (q.startsWith("UPDATE orders SET status = 'CANCELLED'")) {
      const ord = st.orders.find((o) => o.order_id === Number(params[0]));
      if (ord) {
        ord.status = "CANCELLED";
        ord.cancellation_reason = params[1];
      }
      return { rows: [], rowCount: ord ? 1 : 0 };
    }

    if (q.startsWith("UPDATE orders SET status = 'FAILED'")) {
      const ord = st.orders.find((o) => o.order_id === Number(params[0]));
      if (ord) ord.status = "FAILED";
      return { rows: [], rowCount: ord ? 1 : 0 };
    }

    if (q.includes("FROM shipment WHERE order_id = $1 AND status NOT IN")) {
      const rows = st.shipments.filter((s) => s.order_id === Number(params[0]) && !["FAILED", "CANCELLED"].includes(s.status));
      return { rows, rowCount: rows.length };
    }

    if (q.startsWith("UPDATE shipment SET status = 'CANCELLED' WHERE shipment_id = ANY")) {
      const ids = new Set(params[0].map(Number));
      let count = 0;
      for (const s of st.shipments) {
        if (ids.has(s.shipment_id)) {
          s.status = "CANCELLED";
          count++;
        }
      }
      return { rows: [], rowCount: count };
    }

    if (q.startsWith("UPDATE shipment SET status = 'CANCELLED'")) {
      const s = st.shipments.find((sh) => sh.shipment_id === Number(params[0]));
      if (s) s.status = "CANCELLED";
      return { rows: [], rowCount: s ? 1 : 0 };
    }

    if (q.startsWith("UPDATE e2_workload ew SET pending_orders")) {
      const wids = params[0].map(Number);
      const decs = params[1].map(Number);
      for (let idx = 0; idx < wids.length; idx++) {
        st.workload[wids[idx]] = Math.max(0, (st.workload[wids[idx]] || 0) - decs[idx]);
      }
      return { rows: [], rowCount: wids.length };
    }

    if (q.startsWith("UPDATE e2_workload SET pending_orders")) {
      const wid = Number(params[0]);
      st.workload[wid] = Math.max(0, (st.workload[wid] || 0) - 1);
      return { rows: [], rowCount: 1 };
    }

    if (q.startsWith("UPDATE order_allocation SET status = 'FAILED'")) {
      return { rows: [], rowCount: 0 };
    }

    if (q.startsWith("SELECT product_id, quantity, unit_price FROM order_details WHERE order_id = $1")) {
      const rows = st.orderDetails.filter((d) => d.order_id === Number(params[0]));
      return { rows, rowCount: rows.length };
    }

    if (q.includes("FROM stock_reservations WHERE order_id = $1 AND warehouse_id = $2 AND status = 'RESERVED'")) {
      const rows = st.stockReservations.filter(
        (r) => r.order_id === Number(params[0]) && r.warehouse_id === Number(params[1]) && r.status === "RESERVED"
      );
      return { rows: rows.map((r) => ({ ...r })), rowCount: rows.length };
    }

    if (q.includes("FROM stock_reservations WHERE order_id = $1 AND round_no = $2 AND plan_rank = $3 AND status IN")) {
      const rows = st.stockReservations.filter(
        (r) => r.order_id === Number(params[0]) && r.round_no === Number(params[1]) && r.plan_rank === Number(params[2]) && ["RESERVED", "CONFIRMED"].includes(r.status)
      );
      return { rows: rows.map((r) => ({ ...r })), rowCount: rows.length };
    }

    if (q.includes("FROM stock_reservations WHERE order_id = $1 AND round_no = $2 AND plan_rank = $3")) {
      const rows = st.stockReservations.filter(
        (r) => r.order_id === Number(params[0]) && r.round_no === Number(params[1]) && r.plan_rank === Number(params[2])
      );
      return { rows: rows.map((r) => ({ ...r })), rowCount: rows.length };
    }

    if (q.includes("FROM stock_reservations WHERE order_id = $1 AND status IN")) {
      const rows = st.stockReservations.filter(
        (r) => r.order_id === Number(params[0]) && ["RESERVED", "CONFIRMED"].includes(r.status)
      );
      return { rows: rows.map((r) => ({ ...r })), rowCount: rows.length };
    }

    if (q.startsWith("INSERT INTO stock_reservations (order_id, warehouse_id, product_id, round_no, plan_rank, quantity, status) SELECT")) {
      const order_id = Number(params[0]);
      const round_no = Number(params[1]);
      const plan_rank = Number(params[2]);
      const whIds = params[3].map(Number);
      const prodIds = params[4].map(Number);
      const qtys = params[5].map(Number);
      for (let idx = 0; idx < whIds.length; idx++) {
        const existing = st.stockReservations.find(
          (r) => r.order_id === order_id && r.round_no === round_no && r.plan_rank === plan_rank && r.warehouse_id === whIds[idx] && r.product_id === prodIds[idx]
        );
        if (existing) {
          existing.status = "RESERVED";
          existing.quantity = qtys[idx];
        } else {
          st.stockReservations.push({
            reservation_id: st.nextResId++,
            order_id,
            warehouse_id: whIds[idx],
            product_id: prodIds[idx],
            round_no,
            plan_rank,
            quantity: qtys[idx],
            status: "RESERVED",
          });
        }
      }
      return { rows: [], rowCount: whIds.length };
    }

    if (q.startsWith("INSERT INTO stock_reservations")) {
      const [order_id, warehouse_id, product_id, round_no, plan_rank, quantity] = params.map(Number);
      const existing = st.stockReservations.find(
        (r) => r.order_id === order_id && r.round_no === round_no && r.plan_rank === plan_rank && r.warehouse_id === warehouse_id && r.product_id === product_id
      );
      if (existing) {
        existing.status = "RESERVED";
        existing.quantity = quantity;
      } else {
        st.stockReservations.push({
          reservation_id: st.nextResId++,
          order_id,
          warehouse_id,
          product_id,
          round_no,
          plan_rank,
          quantity,
          status: "RESERVED",
        });
      }
      return { rows: [], rowCount: 1 };
    }

    if (q.startsWith("UPDATE stock_reservations SET status = 'RELEASED'") && q.includes("ANY($1")) {
      const ids = new Set(params[0].map(Number));
      let count = 0;
      for (const r of st.stockReservations) {
        if (ids.has(r.reservation_id)) { r.status = "RELEASED"; count++; }
      }
      return { rows: [], rowCount: count };
    }

    if (q.startsWith("UPDATE stock_reservations SET status = 'RESTORED'") && q.includes("ANY($1")) {
      const ids = new Set(params[0].map(Number));
      let count = 0;
      for (const r of st.stockReservations) {
        if (ids.has(r.reservation_id)) { r.status = "RESTORED"; count++; }
      }
      return { rows: [], rowCount: count };
    }

    if (q.startsWith("UPDATE stock_reservations SET status = 'CONFIRMED'") && q.includes("ANY($1")) {
      const ids = new Set(params[0].map(Number));
      let count = 0;
      for (const r of st.stockReservations) {
        if (ids.has(r.reservation_id)) { r.status = "CONFIRMED"; count++; }
      }
      return { rows: [], rowCount: count };
    }

    if (q.startsWith("UPDATE stock_reservations SET status = 'RELEASED'")) {
      const r = st.stockReservations.find((x) => x.reservation_id === Number(params[0]));
      if (r) r.status = "RELEASED";
      return { rows: [], rowCount: r ? 1 : 0 };
    }

    if (q.startsWith("UPDATE stock_reservations SET status = 'RESTORED'")) {
      const r = st.stockReservations.find((x) => x.reservation_id === Number(params[0]));
      if (r) r.status = "RESTORED";
      return { rows: [], rowCount: r ? 1 : 0 };
    }

    if (q.startsWith("SELECT idempotency_key FROM inventory_transactions WHERE idempotency_key = ANY")) {
      const keySet = new Set(params[0]);
      const rows = st.inventoryTransactions
        .filter((t) => t.idempotency_key && keySet.has(t.idempotency_key))
        .map((t) => ({ idempotency_key: t.idempotency_key }));
      return { rows, rowCount: rows.length };
    }

    if (q.startsWith("SELECT tx_id FROM inventory_transactions WHERE idempotency_key = $1")) {
      const row = st.inventoryTransactions.find((t) => t.idempotency_key === params[0]);
      return { rows: row ? [{ tx_id: row.tx_id }] : [], rowCount: row ? 1 : 0 };
    }

    if (q.startsWith("SELECT 1 FROM inventory_transactions WHERE order_id = $1 AND tx_type = 'RESERVE'")) {
      const found = st.inventoryTransactions.some((t) => t.order_id === Number(params[0]) && t.tx_type === "RESERVE");
      return { rows: found ? [{ "?column?": 1 }] : [], rowCount: found ? 1 : 0 };
    }

    if (q.startsWith("INSERT INTO inventory_transactions ( order_id, product_id, warehouse_id, tx_type, quantity_change, previous_stock, new_stock, idempotency_key, actor_id, note ) SELECT")) {
      const [orderIds, productIds, warehouseIds, txTypes, qtyChanges, prevStocks, newStocks, keys, actorIds, notes] = params;
      const inserted = [];
      for (let idx = 0; idx < productIds.length; idx++) {
        const key = keys[idx];
        if (key && st.inventoryTransactions.some((t) => t.idempotency_key === key)) continue;
        const tx = {
          tx_id: st.nextTxId++,
          order_id: orderIds[idx],
          product_id: Number(productIds[idx]),
          warehouse_id: warehouseIds[idx],
          tx_type: txTypes[idx],
          quantity_change: Number(qtyChanges[idx]),
          previous_stock: Number(prevStocks[idx]),
          new_stock: Number(newStocks[idx]),
          idempotency_key: key,
          actor_id: actorIds[idx],
          note: notes[idx],
        };
        st.inventoryTransactions.push(tx);
        inserted.push({ tx_id: tx.tx_id });
      }
      return { rows: inserted, rowCount: inserted.length };
    }

    if (q.startsWith("INSERT INTO inventory_transactions")) {
      if (params[7] && st.inventoryTransactions.some((t) => t.idempotency_key === params[7])) {
        return { rows: [], rowCount: 0 };
      }
      const tx = {
        tx_id: st.nextTxId++,
        order_id: params[0],
        product_id: Number(params[1]),
        warehouse_id: params[2],
        tx_type: params[3],
        quantity_change: Number(params[4]),
        previous_stock: Number(params[5]),
        new_stock: Number(params[6]),
        idempotency_key: params[7],
        actor_id: params[8],
        note: params[9],
      };
      st.inventoryTransactions.push(tx);
      return { rows: [{ tx_id: tx.tx_id }], rowCount: 1 };
    }

    if (q.includes("FROM payments WHERE order_id = $1 OR idempotency_key = $2")) {
      const rows = st.payments.filter((p) => p.order_id === Number(params[0]) || p.idempotency_key === params[1]);
      return { rows: rows.map((r) => ({ ...r })), rowCount: rows.length };
    }

    if (q.includes("FROM payments p LEFT JOIN refunds rf ON rf.order_id = p.order_id WHERE p.order_id = $1")) {
      const p = st.payments.find((py) => py.order_id === Number(params[0]));
      if (!p) return { rows: [], rowCount: 0 };
      const rf = st.refunds.find((r) => r.order_id === Number(params[0]));
      return {
        rows: [{
          ...p,
          refund_id: rf ? rf.refund_id : null,
          refund_amount: rf ? rf.amount : null,
          refund_status: rf ? rf.status : null,
          refund_ref: rf ? rf.refund_ref : null,
          refund_reason: rf ? rf.reason : null,
          refunded_at: rf ? rf.created_at : null,
        }],
        rowCount: 1,
      };
    }

    if (q.startsWith("INSERT INTO payments")) {
      const orderId = Number(params[0]);
      const idempKey = params[6];
      if (st.payments.some((p) => p.order_id === orderId || (idempKey && p.idempotency_key === idempKey))) {
        return { rows: [], rowCount: 0 };
      }
      const status = params[4];
      const pay = {
        payment_id: st.nextPaymentId++,
        order_id: orderId,
        customer_id: Number(params[1]),
        amount: Number(params[2]),
        currency: "INR",
        payment_method: params[3],
        status,
        is_simulated: true,
        transaction_ref: params[5],
        idempotency_key: idempKey,
        created_at: new Date().toISOString(),
      };
      st.payments.push(pay);
      return { rows: [{ ...pay }], rowCount: 1 };
    }

    if (q.includes("FROM refunds WHERE order_id = $1")) {
      const rows = st.refunds.filter((r) => r.order_id === Number(params[0]));
      return { rows: rows.map((r) => ({ ...r })), rowCount: rows.length };
    }

    if (q.includes("FROM refunds WHERE refund_id = $1 FOR UPDATE")) {
      const refund = st.refunds.find((r) => r.refund_id === Number(params[0]));
      return { rows: refund ? [{ ...refund }] : [], rowCount: refund ? 1 : 0 };
    }
    if (q.startsWith("SELECT order_id FROM refunds WHERE refund_id = $1")) {
      const refund = st.refunds.find((r) => r.refund_id === Number(params[0]));
      return { rows: refund ? [{ order_id: refund.order_id }] : [], rowCount: refund ? 1 : 0 };
    }

    if (q.startsWith("SELECT payment_id, amount, status FROM payments WHERE order_id = $1")) {
      const rows = st.payments.filter((p) => p.order_id === Number(params[0]));
      return { rows: rows.map((r) => ({ ...r })), rowCount: rows.length };
    }

    if (q.startsWith("INSERT INTO refunds")) {
      const dup = st.refunds.find((r) => r.order_id === Number(params[1]));
      if (dup) return { rows: [], rowCount: 0 };
      const rf = {
        refund_id: st.nextRefundId++,
        payment_id: Number(params[0]),
        order_id: Number(params[1]),
        amount: Number(params[2]),
        reason: params[3],
        status: q.includes("'PENDING'") ? "PENDING" : "COMPLETED",
        refund_ref: params[4],
        created_at: new Date().toISOString(),
      };
      st.refunds.push(rf);
      return { rows: [{ ...rf }], rowCount: 1 };
    }

    if (q.startsWith("UPDATE refunds SET status = 'PENDING'")) {
      const refund = st.refunds.find((r) => r.refund_id === Number(params[0]));
      if (!refund) return { rows: [], rowCount: 0 };
      refund.status = "PENDING";
      refund.reason = params[1];
      refund.refund_ref = params[2];
      return { rows: [{ ...refund }], rowCount: 1 };
    }

    if (q.startsWith("UPDATE refunds SET status = 'FAILED'")) {
      const refund = st.refunds.find((r) => r.refund_id === Number(params[0]));
      if (!refund) return { rows: [], rowCount: 0 };
      refund.status = "FAILED";
      refund.reason = params[1];
      return { rows: [{ ...refund }], rowCount: 1 };
    }

    if (q.startsWith("UPDATE refunds SET status = 'COMPLETED'")) {
      const refund = st.refunds.find((r) => r.refund_id === Number(params[0]));
      if (!refund) return { rows: [], rowCount: 0 };
      refund.status = "COMPLETED";
      refund.reason = params[1];
      return { rows: [{ ...refund }], rowCount: 1 };
    }

    if (q.startsWith("UPDATE payments SET status = 'REFUNDED'")) {
      const p = st.payments.find((py) => py.payment_id === Number(params[0]));
      if (p) p.status = "REFUNDED";
      return { rows: [], rowCount: p ? 1 : 0 };
    }

    if (q.startsWith("SELECT product_id, COALESCE(warehouse_id, 0) AS warehouse_id FROM admin_alerts")) {
      const ids = new Set(params[0].map(Number));
      const rows = st.adminAlerts
        .filter((a) => !a.is_resolved && ids.has(Number(a.product_id)))
        .map((a) => ({ product_id: a.product_id, warehouse_id: a.warehouse_id || 0 }));
      return { rows, rowCount: rows.length };
    }

    if (q.startsWith("INSERT INTO admin_alerts (alert_type, severity, product_id, warehouse_id, message) SELECT")) {
      const [sevs, pIds, whIds, msgs] = params;
      for (let idx = 0; idx < pIds.length; idx++) {
        st.adminAlerts.push({
          alert_id: st.nextAlertId++,
          alert_type: "LOW_STOCK",
          severity: sevs[idx],
          product_id: pIds[idx],
          warehouse_id: whIds[idx],
          message: msgs[idx],
          is_resolved: false,
        });
      }
      return { rows: [], rowCount: pIds.length };
    }

    if (q.startsWith("SELECT alert_id FROM admin_alerts")) {
      return { rows: [], rowCount: 0 };
    }

    if (q.startsWith("INSERT INTO admin_alerts")) {
      st.adminAlerts.push({ alert_id: st.nextAlertId++, alert_type: "LOW_STOCK", severity: params[0], product_id: params[1], warehouse_id: params[2], message: params[3], is_resolved: false });
      return { rows: [], rowCount: 1 };
    }

    if (q.startsWith("UPDATE admin_alerts SET is_resolved = TRUE")) {
      if (q.includes("WHERE alert_id = $1")) {
        const a = st.adminAlerts.find((al) => al.alert_id === Number(params[0]));
        if (!a) return { rows: [], rowCount: 0 };
        a.is_resolved = true;
        return { rows: [a], rowCount: 1 };
      }
      for (const a of st.adminAlerts) {
        if (a.product_id === Number(params[0])) a.is_resolved = true;
      }
      return { rows: [], rowCount: 1 };
    }

    if (q.startsWith("INSERT INTO activity_logs")) {
      st.activityLogs.push({ log_id: st.nextLogId++, engine: params[0], action: params[1], entity_type: params[2], entity_id: params[3], message: params[6] });
      return { rows: [], rowCount: 1 };
    }

    if (q.startsWith("SELECT 1 FROM exchanges WHERE order_id = $1")) {
      const has = (st.exchanges || []).some((e) => e.order_id === Number(params[0]) && ["PENDING", "APPROVED", "ALLOCATED", "COMPLETED"].includes(e.status));
      return { rows: has ? [{ "?column?": 1 }] : [], rowCount: has ? 1 : 0 };
    }

    if (q.startsWith("SELECT return_id, status FROM returns WHERE order_id = $1")) {
      const rows = (st.returns || []).filter((r) => r.order_id === Number(params[0]) && r.product_id === Number(params[1]) && ["PENDING", "APPROVED", "COMPLETED"].includes(r.status));
      return { rows, rowCount: rows.length };
    }

    if (q.startsWith("SELECT exchange_id, status FROM exchanges WHERE order_id = $1")) {
      const rows = (st.exchanges || []).filter((e) => e.order_id === Number(params[0]) && e.original_product_id === Number(params[1]) && ["PENDING", "APPROVED", "ALLOCATED", "COMPLETED"].includes(e.status));
      return { rows, rowCount: rows.length };
    }

    if (q.startsWith("SELECT refund_id, status FROM refunds WHERE order_id = $1 AND status IN")) {
      const rows = (st.refunds || []).filter((r) => r.order_id === Number(params[0]) && ["PENDING", "COMPLETED"].includes(r.status));
      return { rows, rowCount: rows.length };
    }

    if (q.startsWith("SELECT return_id, refund_amount, status FROM returns WHERE order_id = $1")) {
      const rows = (st.returns || []).filter((r) => r.order_id === Number(params[0]) && ["APPROVED", "COMPLETED"].includes(r.status));
      return { rows, rowCount: rows.length };
    }

    if (q.startsWith("SELECT warehouse_id FROM shipment WHERE order_id = $1")) {
      const rows = st.shipments.filter((s) => s.order_id === Number(params[0]) && !["FAILED", "CANCELLED"].includes(s.status));
      return { rows, rowCount: rows.length };
    }

    if (q.startsWith("SELECT warehouse_id FROM warehouse_stock WHERE product_id = $1")) {
      const rows = st.warehouseStock.filter((w) => w.product_id === Number(params[0]));
      return { rows, rowCount: rows.length };
    }

    if (q.startsWith("SELECT warehouse_id FROM warehouse ORDER BY")) {
      return { rows: st.warehouses.slice(0, 1), rowCount: st.warehouses.length ? 1 : 0 };
    }

    if (q.startsWith("SELECT p.product_id, p.product_name, p.is_active, i.stock_quantity FROM products p JOIN inventory i")) {
      const p = st.products.find((pr) => pr.product_id === Number(params[0]));
      const inv = st.inventory.find((i) => i.product_id === Number(params[0]));
      return { rows: p && inv ? [{ ...p, stock_quantity: inv.stock_quantity }] : [], rowCount: p && inv ? 1 : 0 };
    }

    if (q.startsWith("INSERT INTO returns")) {
      const row = {
        return_id: st.nextReturnId++,
        order_id: Number(params[0]),
        customer_id: Number(params[1]),
        product_id: Number(params[2]),
        quantity: Number(params[3]),
        refund_amount: Number(params[4]),
        reason: params[5],
        staff_note: null,
        status: "PENDING",
        return_ref: params[6],
        stock_restored: false,
        restored_warehouse_id: null,
        refund_id: null,
        created_at: new Date().toISOString(),
      };
      st.returns.push(row);
      return { rows: [{ ...row }], rowCount: 1 };
    }

    if (q.startsWith("SELECT * FROM returns WHERE return_id = $1 FOR UPDATE")) {
      const row = st.returns.find((r) => r.return_id === Number(params[0]));
      return { rows: row ? [{ ...row }] : [], rowCount: row ? 1 : 0 };
    }

    if (q.startsWith("UPDATE returns SET status = 'APPROVED'")) {
      const row = st.returns.find((r) => r.return_id === Number(params[0]));
      if (!row) return { rows: [], rowCount: 0 };
      row.status = "APPROVED";
      row.staff_note = params[1];
      return { rows: [{ ...row }], rowCount: 1 };
    }

    if (q.startsWith("UPDATE returns SET status = 'COMPLETED'")) {
      const row = st.returns.find((r) => r.return_id === Number(params[0]));
      if (!row) return { rows: [], rowCount: 0 };
      row.status = "COMPLETED";
      row.stock_restored = true;
      row.restored_warehouse_id = params[1];
      row.refund_id = params[2] ?? row.refund_id;
      row.staff_note = params[3];
      return { rows: [{ ...row }], rowCount: 1 };
    }

    if (q.startsWith("UPDATE returns SET status = 'REJECTED'")) {
      const row = st.returns.find((r) => r.return_id === Number(params[0]));
      if (!row) return { rows: [], rowCount: 0 };
      row.status = "REJECTED";
      row.staff_note = params[1];
      return { rows: [{ ...row }], rowCount: 1 };
    }

    if (q.startsWith("UPDATE returns SET refund_id = $2")) {
      const rows = st.returns.filter((r) => r.order_id === Number(params[0]) && ["APPROVED", "COMPLETED"].includes(r.status));
      rows.forEach((r) => { r.refund_id = Number(params[1]); });
      return { rows: [], rowCount: rows.length };
    }

    if (q.startsWith("INSERT INTO exchanges")) {
      const row = {
        exchange_id: st.nextExchangeId++,
        order_id: Number(params[0]),
        customer_id: Number(params[1]),
        original_product_id: Number(params[2]),
        replacement_product_id: Number(params[3]),
        quantity: Number(params[4]),
        reason: params[5],
        staff_note: null,
        status: "PENDING",
        exchange_ref: params[6],
        replacement_order_id: null,
        created_at: new Date().toISOString(),
      };
      st.exchanges.push(row);
      return { rows: [{ ...row }], rowCount: 1 };
    }

    if (q.startsWith("SELECT * FROM exchanges WHERE exchange_id = $1 FOR UPDATE")) {
      const row = st.exchanges.find((e) => e.exchange_id === Number(params[0]));
      return { rows: row ? [{ ...row }] : [], rowCount: row ? 1 : 0 };
    }

    if (q.startsWith("UPDATE exchanges SET status = 'APPROVED'")) {
      const row = st.exchanges.find((e) => e.exchange_id === Number(params[0]));
      if (!row) return { rows: [], rowCount: 0 };
      row.status = "APPROVED";
      row.replacement_order_id = Number(params[1]);
      return { rows: [{ ...row }], rowCount: 1 };
    }

    if (q.startsWith("UPDATE exchanges SET status = 'ALLOCATED'")) {
      const row = st.exchanges.find((e) => e.exchange_id === Number(params[0]));
      if (!row) return { rows: [], rowCount: 0 };
      row.status = "ALLOCATED";
      row.staff_note = params[1];
      return { rows: [{ ...row }], rowCount: 1 };
    }

    if (q.startsWith("UPDATE exchanges SET status = 'COMPLETED'")) {
      const row = st.exchanges.find((e) => e.exchange_id === Number(params[0]));
      if (!row) return { rows: [], rowCount: 0 };
      row.status = "COMPLETED";
      row.staff_note = params[1];
      return { rows: [{ ...row }], rowCount: 1 };
    }

    if (q.startsWith("UPDATE exchanges SET status = 'REJECTED'")) {
      const row = st.exchanges.find((e) => e.exchange_id === Number(params[0]));
      if (!row) return { rows: [], rowCount: 0 };
      row.status = "REJECTED";
      row.staff_note = params[1];
      return { rows: [{ ...row }], rowCount: 1 };
    }

    if (q.startsWith("UPDATE exchanges SET status = 'PENDING', replacement_order_id = NULL")) {
      const row = st.exchanges.find((e) => e.exchange_id === Number(params[0]));
      if (!row) return { rows: [], rowCount: 0 };
      row.status = "PENDING";
      row.replacement_order_id = null;
      row.staff_note = params[1];
      return { rows: [{ ...row }], rowCount: 1 };
    }

    if (q.startsWith("UPDATE orders SET status = 'ALLOCATED'")) {
      const row = st.orders.find((o) => o.order_id === Number(params[0]));
      if (row) row.status = "ALLOCATED";
      return { rows: [], rowCount: row ? 1 : 0 };
    }

    if (q.startsWith("SELECT r.*, p.product_name")) {
      const rows = (st.returns || []).filter((r) => !q.includes("r.customer_id") || r.customer_id === Number(params[0]));
      return { rows, rowCount: rows.length };
    }

    if (q.startsWith("SELECT e.*, p1.product_name")) {
      const rows = (st.exchanges || []).filter((e) => !q.includes("e.customer_id") || e.customer_id === Number(params[0]));
      return { rows, rowCount: rows.length };
    }

    throw new Error(`Unhandled E3 mock query: ${q}`);
  }

  return {
    getState: () => state,
    setInjectFailure,
    query: async (sql, params = []) => execOnState(state, sql, params),
    connect: async () => {
      // Acquire exclusive transaction lock (simulates PostgreSQL row-level locking on BEGIN..COMMIT)
      let releaseMutex;
      const prev = lockChain;
      lockChain = new Promise((r) => { releaseMutex = r; });
      await prev;

      let txWorkingState = null;
      let inTx = false;
      let released = false;

      return {
        query: async (sql, params = []) => {
          const q = sql.replace(/\s+/g, " ").trim();
          if (q === "BEGIN") {
            txWorkingState = cloneState(state);
            inTx = true;
            return { rows: [], rowCount: 0 };
          }
          if (q.startsWith("SET TRANSACTION ISOLATION LEVEL")) {
            return { rows: [], rowCount: 0 };
          }
          if (q === "COMMIT") {
            if (inTx) {
              state = txWorkingState;
              txWorkingState = null;
              inTx = false;
            }
            return { rows: [], rowCount: 0 };
          }
          if (q === "ROLLBACK") {
            txWorkingState = null;
            inTx = false;
            return { rows: [], rowCount: 0 };
          }
          const target = inTx ? txWorkingState : state;
          return execOnState(target, sql, params);
        },
        release: () => {
          if (!released) {
            released = true;
            releaseMutex();
          }
        },
      };
    },
  };
}

module.exports = { createTransactionalMockPool };
