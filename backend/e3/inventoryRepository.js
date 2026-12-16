"use strict";

/**
 * Parameterized PostgreSQL repository for E3 inventory, reservations, payments, refunds, and logs.
 * Every locking query uses deterministic ORDER BY to prevent deadlocks under concurrent load.
 */
class InventoryRepository {
  constructor(pool) {
    this.pool = pool;
  }

  async lockProductsAndInventory(client, productIds) {
    const sortedIds = [...new Set(productIds.map(Number))].sort((a, b) => a - b);
    const res = await client.query(
      `SELECT
          p.product_id,
          p.product_name,
          p.price,
          p.is_active,
          i.stock_quantity,
          i.reserved_quantity,
          i.low_stock_threshold
       FROM products p
       JOIN inventory i ON i.product_id = p.product_id
       WHERE p.product_id = ANY($1::int[])
       ORDER BY p.product_id ASC
       FOR UPDATE OF i`,
      [sortedIds]
    );
    return res.rows;
  }

  async lockWarehouseStockPairs(client, pairs) {
    if (!Array.isArray(pairs) || pairs.length === 0) return [];
    // Sort deterministically by (warehouseId, productId) to avoid deadlocks across concurrent workers
    const unique = [];
    const seen = new Set();
    const sorted = [...pairs].sort(
      (a, b) => Number(a.warehouseId) - Number(b.warehouseId) || Number(a.productId) - Number(b.productId)
    );
    for (const p of sorted) {
      const key = `${p.warehouseId}:${p.productId}`;
      if (!seen.has(key)) {
        seen.add(key);
        unique.push({ warehouseId: Number(p.warehouseId), productId: Number(p.productId) });
      }
    }

    const whIds = unique.map((u) => u.warehouseId);
    const prodIds = unique.map((u) => u.productId);
    const r = await client.query(
      `SELECT ws.warehouse_id, ws.product_id, ws.quantity_available, ws.reserved_quantity
       FROM warehouse_stock ws
       JOIN UNNEST($1::int[], $2::int[]) AS req(warehouse_id, product_id)
         ON ws.warehouse_id = req.warehouse_id AND ws.product_id = req.product_id
       ORDER BY ws.warehouse_id ASC, ws.product_id ASC
       FOR UPDATE OF ws`,
      [whIds, prodIds]
    );
    return r.rows;
  }

  async deductInventoryStock(client, productId, quantity) {
    const r = await client.query(
      `UPDATE inventory
       SET stock_quantity = stock_quantity - $1,
           reserved_quantity = reserved_quantity + $1,
           updated_at = CURRENT_TIMESTAMP
       WHERE product_id = $2
         AND stock_quantity >= $1
       RETURNING product_id, stock_quantity, reserved_quantity, low_stock_threshold`,
      [quantity, productId]
    );
    return r.rows[0] || null;
  }

  async deductInventoryBatch(client, items) {
    if (!Array.isArray(items) || items.length === 0) return [];
    const productIds = items.map((i) => Number(i.productId));
    const quantities = items.map((i) => Number(i.quantity));
    const r = await client.query(
      `UPDATE inventory i
       SET stock_quantity = i.stock_quantity - u.qty,
           reserved_quantity = i.reserved_quantity + u.qty,
           updated_at = CURRENT_TIMESTAMP
       FROM UNNEST($1::int[], $2::int[]) AS u(product_id, qty)
       WHERE i.product_id = u.product_id
         AND i.stock_quantity >= u.qty
       RETURNING i.product_id, i.stock_quantity, i.reserved_quantity, i.low_stock_threshold`,
      [productIds, quantities]
    );
    return r.rows;
  }

  async restoreInventoryStock(client, productId, quantity) {
    const r = await client.query(
      `UPDATE inventory
       SET stock_quantity = stock_quantity + $1,
           reserved_quantity = GREATEST(reserved_quantity - $1, 0),
           updated_at = CURRENT_TIMESTAMP
       WHERE product_id = $2
       RETURNING product_id, stock_quantity, reserved_quantity, low_stock_threshold`,
      [quantity, productId]
    );
    return r.rows[0] || null;
  }

  async restoreInventoryBatch(client, items) {
    if (!Array.isArray(items) || items.length === 0) return [];
    const productIds = items.map((i) => Number(i.productId));
    const quantities = items.map((i) => Number(i.quantity));
    const r = await client.query(
      `UPDATE inventory i
       SET stock_quantity = i.stock_quantity + u.qty,
           reserved_quantity = GREATEST(i.reserved_quantity - u.qty, 0),
           updated_at = CURRENT_TIMESTAMP
       FROM UNNEST($1::int[], $2::int[]) AS u(product_id, qty)
       WHERE i.product_id = u.product_id
       RETURNING i.product_id, i.stock_quantity, i.reserved_quantity, i.low_stock_threshold`,
      [productIds, quantities]
    );
    return r.rows;
  }

  async decrementInventoryReservedBatch(client, items) {
    if (!Array.isArray(items) || items.length === 0) return [];
    const productIds = items.map((i) => Number(i.productId));
    const quantities = items.map((i) => Number(i.quantity));
    const r = await client.query(
      `UPDATE inventory i
       SET reserved_quantity = GREATEST(i.reserved_quantity - u.qty, 0),
           updated_at = CURRENT_TIMESTAMP
       FROM UNNEST($1::int[], $2::int[]) AS u(product_id, qty)
       WHERE i.product_id = u.product_id
       RETURNING i.product_id, i.stock_quantity, i.reserved_quantity`,
      [productIds, quantities]
    );
    return r.rows;
  }

  async convertOrderReserveToWarehouse(client, productId, quantity) {
    await client.query(
      `UPDATE inventory
       SET reserved_quantity = GREATEST(reserved_quantity - $1, 0),
           updated_at = CURRENT_TIMESTAMP
       WHERE product_id = $2`,
      [quantity, productId]
    );
  }

  async returnWarehouseReserveToOrder(client, productId, quantity) {
    await client.query(
      `UPDATE inventory
       SET reserved_quantity = reserved_quantity + $1,
           updated_at = CURRENT_TIMESTAMP
       WHERE product_id = $2`,
      [quantity, productId]
    );
  }

  async syncInventoryFromWarehouseTotals(client, productId) {
    const r = await client.query(
      `UPDATE inventory i
       SET stock_quantity = COALESCE((
             SELECT SUM(ws.quantity_available)::INT
             FROM warehouse_stock ws
             WHERE ws.product_id = i.product_id
           ), 0),
           reserved_quantity = COALESCE((
             SELECT SUM(ws.reserved_quantity)::INT
             FROM warehouse_stock ws
             WHERE ws.product_id = i.product_id
           ), 0),
           updated_at = CURRENT_TIMESTAMP
       WHERE i.product_id = $1
       RETURNING i.product_id, i.stock_quantity, i.reserved_quantity, i.low_stock_threshold`,
      [productId]
    );
    return r.rows[0] || null;
  }

  async syncInventoryFromWarehouseTotalsBatch(client, productIds) {
    const uniqueIds = [...new Set(productIds.map(Number))];
    if (uniqueIds.length === 0) return [];
    const r = await client.query(
      `UPDATE inventory i
       SET stock_quantity = COALESCE(ws_tot.avail, 0),
           reserved_quantity = COALESCE(ws_tot.resv, 0),
           updated_at = CURRENT_TIMESTAMP
       FROM (
         SELECT p.product_id,
                COALESCE(SUM(ws.quantity_available), 0)::INT AS avail,
                COALESCE(SUM(ws.reserved_quantity), 0)::INT AS resv
         FROM UNNEST($1::int[]) AS p(product_id)
         LEFT JOIN warehouse_stock ws ON ws.product_id = p.product_id
         GROUP BY p.product_id
       ) AS ws_tot
       WHERE i.product_id = ws_tot.product_id
       RETURNING i.product_id, i.stock_quantity, i.reserved_quantity, i.low_stock_threshold`,
      [uniqueIds]
    );
    return r.rows;
  }

  async findOrderByRequestId(client, requestId) {
    if (!requestId) return null;
    const r = await client.query(
      `SELECT order_id, customer_id, product_id, quantity, total_amount, status, order_type, shipping_region_id, request_id, created_at
       FROM orders
       WHERE request_id = $1`,
      [requestId]
    );
    return r.rows[0] || null;
  }

  async createOrder(client, { customerId, primaryProductId, totalQuantity, totalAmount, orderType, regionId, requestId }) {
    const r = await client.query(
      `INSERT INTO orders (
          customer_id, product_id, quantity, total_amount, status, order_type, shipping_region_id, request_id
       )
       VALUES ($1, $2, $3, $4, 'CONFIRMED', $5, $6, $7)
       RETURNING order_id, customer_id, product_id, quantity, total_amount, status, order_type, shipping_region_id, request_id, created_at`,
      [customerId, primaryProductId, totalQuantity, totalAmount, orderType, regionId, requestId || null]
    );
    return r.rows[0];
  }

  async insertOrderDetail(client, { orderId, productId, quantity, unitPrice }) {
    await client.query(
      `INSERT INTO order_details (order_id, product_id, quantity, unit_price)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (order_id, product_id)
       DO UPDATE SET quantity = EXCLUDED.quantity, unit_price = EXCLUDED.unit_price`,
      [orderId, productId, quantity, unitPrice]
    );
  }

  async insertOrderDetailsBatch(client, orderId, items) {
    if (!Array.isArray(items) || items.length === 0) return;
    const productIds = items.map((i) => Number(i.productId));
    const quantities = items.map((i) => Number(i.quantity));
    const unitPrices = items.map((i) => Number(i.unitPrice));
    await client.query(
      `INSERT INTO order_details (order_id, product_id, quantity, unit_price)
       SELECT $1, u.product_id, u.quantity, u.unit_price
       FROM UNNEST($2::int[], $3::int[], $4::numeric[]) AS u(product_id, quantity, unit_price)
       ON CONFLICT (order_id, product_id)
       DO UPDATE SET quantity = EXCLUDED.quantity, unit_price = EXCLUDED.unit_price`,
      [orderId, productIds, quantities, unitPrices]
    );
  }

  async lockOrderForUpdate(client, orderId) {
    const r = await client.query(
      `SELECT order_id, customer_id, product_id, quantity, total_amount, status, order_type, shipping_region_id, request_id, delivered_at
       FROM orders
       WHERE order_id = $1
       FOR UPDATE`,
      [orderId]
    );
    return r.rows[0] || null;
  }

  async getOrderDetails(client, orderId) {
    const r = await client.query(
      `SELECT product_id, quantity, unit_price
       FROM order_details
       WHERE order_id = $1
       ORDER BY product_id ASC`,
      [orderId]
    );
    return r.rows;
  }

  async hasInventoryTransaction(client, idempotencyKey) {
    const r = await client.query(
      `SELECT tx_id FROM inventory_transactions WHERE idempotency_key = $1 LIMIT 1`,
      [idempotencyKey]
    );
    return r.rowCount > 0;
  }

  async findExistingIdempotencyKeys(client, keys) {
    if (!Array.isArray(keys) || keys.length === 0) return new Set();
    const r = await client.query(
      `SELECT idempotency_key FROM inventory_transactions WHERE idempotency_key = ANY($1::varchar[])`,
      [keys]
    );
    return new Set(r.rows.map((row) => row.idempotency_key));
  }

  async hasOrderReserveTransaction(client, orderId) {
    const r = await client.query(
      `SELECT 1 FROM inventory_transactions WHERE order_id = $1 AND tx_type = 'RESERVE' LIMIT 1`,
      [orderId]
    );
    return r.rowCount > 0;
  }

  async recordInventoryTransaction(
    client,
    { orderId = null, productId, warehouseId = null, txType, quantityChange, previousStock, newStock, idempotencyKey = null, actorId = null, note = null }
  ) {
    const r = await client.query(
      `INSERT INTO inventory_transactions (
          order_id, product_id, warehouse_id, tx_type, quantity_change, previous_stock, new_stock, idempotency_key, actor_id, note
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT (idempotency_key) DO NOTHING
       RETURNING tx_id`,
      [orderId, productId, warehouseId, txType, quantityChange, previousStock, newStock, idempotencyKey, actorId, note]
    );
    return r.rows[0] || null;
  }

  async recordInventoryTransactionsBatch(client, entries) {
    if (!Array.isArray(entries) || entries.length === 0) return [];
    const orderIds = entries.map((e) => (e.orderId != null ? Number(e.orderId) : null));
    const productIds = entries.map((e) => Number(e.productId));
    const warehouseIds = entries.map((e) => (e.warehouseId != null ? Number(e.warehouseId) : null));
    const txTypes = entries.map((e) => String(e.txType));
    const qtyChanges = entries.map((e) => Number(e.quantityChange));
    const prevStocks = entries.map((e) => Number(e.previousStock));
    const newStocks = entries.map((e) => Number(e.newStock));
    const keys = entries.map((e) => e.idempotencyKey ?? null);
    const actorIds = entries.map((e) => (e.actorId != null ? Number(e.actorId) : null));
    const notes = entries.map((e) => e.note ?? null);

    const r = await client.query(
      `INSERT INTO inventory_transactions (
          order_id, product_id, warehouse_id, tx_type, quantity_change, previous_stock, new_stock, idempotency_key, actor_id, note
       )
       SELECT u.order_id, u.product_id, u.warehouse_id, u.tx_type, u.quantity_change, u.previous_stock, u.new_stock, u.idempotency_key, u.actor_id, u.note
       FROM UNNEST(
         $1::int[], $2::int[], $3::int[], $4::varchar[], $5::int[],
         $6::int[], $7::int[], $8::varchar[], $9::int[], $10::text[]
       ) AS u(order_id, product_id, warehouse_id, tx_type, quantity_change, previous_stock, new_stock, idempotency_key, actor_id, note)
       ON CONFLICT (idempotency_key) DO NOTHING
       RETURNING tx_id`,
      [orderIds, productIds, warehouseIds, txTypes, qtyChanges, prevStocks, newStocks, keys, actorIds, notes]
    );
    return r.rows;
  }

  async createLowStockAlertIfNeeded(client, { productId, productName, warehouseId = null, stockQuantity, threshold }) {
    if (Number(stockQuantity) > Number(threshold)) return;
    const existing = await client.query(
      `SELECT alert_id FROM admin_alerts
       WHERE alert_type = 'LOW_STOCK'
         AND product_id = $1
         AND COALESCE(warehouse_id, 0) = COALESCE($2, 0)
         AND is_resolved = FALSE
       LIMIT 1`,
      [productId, warehouseId]
    );
    if (existing.rowCount > 0) return;

    const severity = Number(stockQuantity) === 0 ? "CRITICAL" : "WARN";
    const msg =
      Number(stockQuantity) === 0
        ? `${productName} (Product #${productId}) is OUT OF STOCK.`
        : `${productName} (Product #${productId}) is low on stock (${stockQuantity} remaining, threshold ${threshold}).`;
    await client.query(
      `INSERT INTO admin_alerts (alert_type, severity, product_id, warehouse_id, message)
       VALUES ('LOW_STOCK', $1, $2, $3, $4)`,
      [severity, productId, warehouseId, msg]
    );
  }

  async createLowStockAlertsBatch(client, candidates) {
    const lowItems = (candidates || []).filter(
      (c) => Number(c.stockQuantity) <= Number(c.threshold)
    );
    if (lowItems.length === 0) return;

    const productIds = lowItems.map((c) => Number(c.productId));
    const existingRes = await client.query(
      `SELECT product_id, COALESCE(warehouse_id, 0) AS warehouse_id
       FROM admin_alerts
       WHERE alert_type = 'LOW_STOCK'
         AND product_id = ANY($1::int[])
         AND is_resolved = FALSE`,
      [productIds]
    );
    const existingKeys = new Set(
      existingRes.rows.map((r) => `${r.product_id}:${r.warehouse_id}`)
    );

    const toInsert = lowItems.filter(
      (c) => !existingKeys.has(`${c.productId}:${c.warehouseId || 0}`)
    );
    if (toInsert.length === 0) return;

    const severities = toInsert.map((c) => (Number(c.stockQuantity) === 0 ? "CRITICAL" : "WARN"));
    const pIds = toInsert.map((c) => Number(c.productId));
    const whIds = toInsert.map((c) => (c.warehouseId != null ? Number(c.warehouseId) : null));
    const msgs = toInsert.map((c) =>
      Number(c.stockQuantity) === 0
        ? `${c.productName} (Product #${c.productId}) is OUT OF STOCK.`
        : `${c.productName} (Product #${c.productId}) is low on stock (${c.stockQuantity} remaining, threshold ${c.threshold}).`
    );

    await client.query(
      `INSERT INTO admin_alerts (alert_type, severity, product_id, warehouse_id, message)
       SELECT 'LOW_STOCK', u.severity, u.product_id, u.warehouse_id, u.message
       FROM UNNEST($1::varchar[], $2::int[], $3::int[], $4::text[]) AS u(severity, product_id, warehouse_id, message)`,
      [severities, pIds, whIds, msgs]
    );
  }

  async resolveLowStockAlerts(client, productId, actorId = null) {
    await client.query(
      `UPDATE admin_alerts
       SET is_resolved = TRUE,
           resolved_by = $2,
           resolved_at = CURRENT_TIMESTAMP
       WHERE alert_type = 'LOW_STOCK'
         AND product_id = $1
         AND is_resolved = FALSE`,
      [productId, actorId]
    );
  }

  async logActivity(client, { engine = "E3", action, entityType = null, entityId = null, actorId = null, severity = "INFO", message, metadata = {} }) {
    await client.query(
      `INSERT INTO activity_logs (engine, action, entity_type, entity_id, actor_id, severity, message, metadata)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)`,
      [engine, action, entityType, entityId != null ? String(entityId) : null, actorId, severity, message, JSON.stringify(metadata)]
    );
  }
}

module.exports = { InventoryRepository };
