
"use strict";

/**
 * Parameterized PostgreSQL repository for E3 inventory, reservations, payments, refunds, and logs.
 * Every locking query uses deterministic ORDER BY to prevent deadlocks under concurrent load.
 */
class InventoryRepository {
  // Initialize the repository with the PostgreSQL connection pool.
  constructor(pool) {
    // Store the pool for use by repository methods.
    this.pool = pool;
  }

  // Lock product and inventory records before performing stock operations.
  async lockProductsAndInventory(client, productIds) {
    // Remove duplicate product IDs, convert them to numbers, and sort them.
    const sortedIds = [...new Set(productIds.map(Number))].sort((a, b) => a - b);

    // Retrieve product information and lock the corresponding inventory rows.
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

    // Return the product and inventory records retrieved from PostgreSQL.
    return res.rows;
  }

  // Lock warehouse stock records for the requested warehouse-product pairs.
  async lockWarehouseStockPairs(client, pairs) {
    // Return an empty array if the supplied pairs are invalid or empty.
    if (!Array.isArray(pairs) || pairs.length === 0) return [];

    // Sort deterministically by (warehouseId, productId) to avoid deadlocks across concurrent workers

    // Store unique warehouse-product pairs before executing the query.
    const unique = [];

    // Track previously processed pairs to prevent duplicates.
    const seen = new Set();

    // Sort pairs by warehouse ID and then product ID.
    const sorted = [...pairs].sort(
      (a, b) => Number(a.warehouseId) - Number(b.warehouseId) || Number(a.productId) - Number(b.productId)
    );

    // Process each pair in the sorted order.
    for (const p of sorted) {
      // Build a unique key using the warehouse ID and product ID.
      const key = `${p.warehouseId}:${p.productId}`;

      // Add the pair only if it has not already been processed.
      if (!seen.has(key)) {
        // Mark the current pair as processed.
        seen.add(key);

        // Store the warehouse and product IDs as numbers.
        unique.push({ warehouseId: Number(p.warehouseId), productId: Number(p.productId) });
      }
    }

    // Extract warehouse IDs for the PostgreSQL query.
    const whIds = unique.map((u) => u.warehouseId);

    // Extract corresponding product IDs for the PostgreSQL query.
    const prodIds = unique.map((u) => u.productId);

    // Retrieve and lock the matching warehouse stock records.
    const r = await client.query(
      `SELECT ws.warehouse_id, ws.product_id, ws.quantity_available, ws.reserved_quantity
       FROM warehouse_stock ws
       JOIN UNNEST($1::int[], $2::int[]) AS req(warehouse_id, product_id)
         ON ws.warehouse_id = req.warehouse_id AND ws.product_id = req.product_id
       ORDER BY ws.warehouse_id ASC, ws.product_id ASC
       FOR UPDATE OF ws`,
      [whIds, prodIds]
    );

    // Return all matching warehouse stock records.
    return r.rows;
  }

  // Deduct stock from one product and increase its reserved quantity.
  async deductInventoryStock(client, productId, quantity) {
    // Update inventory only when sufficient stock is available.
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

    // Return the updated inventory record, or null if no row was updated.
    return r.rows[0] || null;
  }

  // Deduct stock for multiple products using one batch database operation.
  async deductInventoryBatch(client, items) {
    // Return an empty array if the supplied item list is empty or invalid.
    if (!Array.isArray(items) || items.length === 0) return [];

    // Extract and convert all product IDs into numbers.
    const productIds = items.map((i) => Number(i.productId));

    // Extract and convert the corresponding quantities into numbers.
    const quantities = items.map((i) => Number(i.quantity));

    // Deduct stock and increase reserved quantities for matching products.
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

    // Return all inventory records successfully updated by the batch query.
    return r.rows;
  }

  // Restore stock for one product and reduce its reserved quantity.
  async restoreInventoryStock(client, productId, quantity) {
    // Increase available stock and prevent reserved stock from becoming negative.
    const r = await client.query(
      `UPDATE inventory
       SET stock_quantity = stock_quantity + $1,
           reserved_quantity = GREATEST(reserved_quantity - $1, 0),
           updated_at = CURRENT_TIMESTAMP
       WHERE product_id = $2
       RETURNING product_id, stock_quantity, reserved_quantity, low_stock_threshold`,
      [quantity, productId]
    );

    // Return the updated inventory record, or null if no record was found.
    return r.rows[0] || null;
  }

  // Restore stock for multiple products in one database operation.
  async restoreInventoryBatch(client, items) {
    // Return an empty array when the supplied item list is empty or invalid.
    if (!Array.isArray(items) || items.length === 0) return [];

    // Extract product IDs that require stock restoration.
    const productIds = items.map((i) => Number(i.productId));

    // Extract the quantities to restore for each product.
    const quantities = items.map((i) => Number(i.quantity));

    // Restore available stock and reduce reserved quantities for matching products.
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

    // Return all inventory records updated by the restoration operation.
    return r.rows;
  }


  // Reduce reserved inventory quantities for multiple products.
  async decrementInventoryReservedBatch(client, items) {
    // Return an empty array if there are no valid items to process.
    if (!Array.isArray(items) || items.length === 0) return [];

    // Extract product IDs and convert them into numbers.
    const productIds = items.map((i) => Number(i.productId));

    // Extract the corresponding quantities and convert them into numbers.
    const quantities = items.map((i) => Number(i.quantity));

    // Reduce reserved quantities for all matching inventory records.
    const r = await client.query(
      `UPDATE inventory i
       SET reserved_quantity = GREATEST(i.reserved_quantity - u.qty, 0),
           updated_at = CURRENT_TIMESTAMP
       FROM UNNEST($1::int[], $2::int[]) AS u(product_id, qty)
       WHERE i.product_id = u.product_id
       RETURNING i.product_id, i.stock_quantity, i.reserved_quantity`,
      [productIds, quantities]
    );

    // Return the updated inventory records.
    return r.rows;
  }

  // Convert an order-level reservation into a warehouse-level reservation.
  async convertOrderReserveToWarehouse(client, productId, quantity) {
    // Reduce the reserved quantity in the main inventory table.
    await client.query(
      `UPDATE inventory
       SET reserved_quantity = GREATEST(reserved_quantity - $1, 0),
           updated_at = CURRENT_TIMESTAMP
       WHERE product_id = $2`,
      [quantity, productId]
    );

    // No return value is produced because this method only performs the update.
  }

  // Return warehouse-reserved stock to the order-level reservation.
  async returnWarehouseReserveToOrder(client, productId, quantity) {
    // Increase the reserved quantity in the main inventory table.
    await client.query(
      `UPDATE inventory
       SET reserved_quantity = reserved_quantity + $1,
           updated_at = CURRENT_TIMESTAMP
       WHERE product_id = $2`,
      [quantity, productId]
    );

    // No return value is produced because this method only performs the update.
  }

  // Synchronize one product's inventory totals using warehouse stock records.
  async syncInventoryFromWarehouseTotals(client, productId) {
    // Calculate warehouse stock totals and update the main inventory record.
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

    // Return the updated inventory record, or null if no record was found.
    return r.rows[0] || null;
  }

  // Synchronize inventory totals for multiple products in one database operation.
  async syncInventoryFromWarehouseTotalsBatch(client, productIds) {
    // Remove duplicate product IDs and convert them into numbers.
    const uniqueIds = [...new Set(productIds.map(Number))];

    // Return an empty array when there are no product IDs to synchronize.
    if (uniqueIds.length === 0) return [];

    // Calculate available and reserved warehouse stock totals for each product.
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

    // Return all inventory records updated by the synchronization.
    return r.rows;
  }

  // Find an existing order using its request ID.
  async findOrderByRequestId(client, requestId) {
    // Return null immediately when no request ID is provided.
    if (!requestId) return null;

    // Retrieve the order matching the supplied request ID.
    const r = await client.query(
      `SELECT order_id, customer_id, product_id, quantity, total_amount, status, order_type, shipping_region_id, request_id, created_at
       FROM orders
       WHERE request_id = $1`,
      [requestId]
    );

    // Return the matching order, or null when no order exists.
    return r.rows[0] || null;
  }

  // Create a new confirmed order in the database.
  async createOrder(client, { customerId, primaryProductId, totalQuantity, totalAmount, orderType, regionId, requestId }) {
    // Insert the order using parameterized values.
    const r = await client.query(
      `INSERT INTO orders (
          customer_id, product_id, quantity, total_amount, status, order_type, shipping_region_id, request_id
       )
       VALUES ($1, $2, $3, $4, 'CONFIRMED', $5, $6, $7)
       RETURNING order_id, customer_id, product_id, quantity, total_amount, status, order_type, shipping_region_id, request_id, created_at`,
      [customerId, primaryProductId, totalQuantity, totalAmount, orderType, regionId, requestId || null]
    );

    // Return the newly created order record.
    return r.rows[0];
  }

  // Insert or update a single product detail for an order.
  async insertOrderDetail(client, { orderId, productId, quantity, unitPrice }) {
    // Insert the order detail or update it if the same order-product pair exists.
    await client.query(
      `INSERT INTO order_details (order_id, product_id, quantity, unit_price)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (order_id, product_id)
       DO UPDATE SET quantity = EXCLUDED.quantity, unit_price = EXCLUDED.unit_price`,
      [orderId, productId, quantity, unitPrice]
    );

    // No return value is produced because this method only performs the insert or update.
  }

  // Insert or update multiple product details for an order.
  async insertOrderDetailsBatch(client, orderId, items) {
    // Stop processing when the supplied item list is empty or invalid.
    if (!Array.isArray(items) || items.length === 0) return;

    // Extract product IDs from the supplied order items.
    const productIds = items.map((i) => Number(i.productId));

    // Extract quantities for each order item.
    const quantities = items.map((i) => Number(i.quantity));

    // Extract unit prices for each order item.
    const unitPrices = items.map((i) => Number(i.unitPrice));

    // Insert all order details and update existing matching order-product records.
    await client.query(
      `INSERT INTO order_details (order_id, product_id, quantity, unit_price)
       SELECT $1, u.product_id, u.quantity, u.unit_price
       FROM UNNEST($2::int[], $3::int[], $4::numeric[]) AS u(product_id, quantity, unit_price)
       ON CONFLICT (order_id, product_id)
       DO UPDATE SET quantity = EXCLUDED.quantity, unit_price = EXCLUDED.unit_price`,
      [orderId, productIds, quantities, unitPrices]
    );

    // No return value is produced because this method only performs the batch insert or update.
  }

  // Lock an order record before performing changes to it.
  async lockOrderForUpdate(client, orderId) {
    // Retrieve the order and lock its database row for the current transaction.
    const r = await client.query(
      `SELECT order_id, customer_id, product_id, quantity, total_amount, status, order_type, shipping_region_id, request_id, delivered_at
       FROM orders
       WHERE order_id = $1
       FOR UPDATE`,
      [orderId]
    );

    // Return the locked order record, or null if the order does not exist.
    return r.rows[0] || null;
  }

  // Retrieve all product details associated with a particular order.
  async getOrderDetails(client, orderId) {
    // Select the order's product details in ascending product ID order.
    const r = await client.query(
      `SELECT product_id, quantity, unit_price
       FROM order_details
       WHERE order_id = $1
       ORDER BY product_id ASC`,
      [orderId]
    );

    // Return the retrieved order detail records.
    return r.rows;
  }


  // Check whether an inventory transaction already exists for an idempotency key.
  async hasInventoryTransaction(client, idempotencyKey) {
    // Search for a transaction matching the supplied idempotency key.
    const r = await client.query(
      `SELECT tx_id FROM inventory_transactions WHERE idempotency_key = $1 LIMIT 1`,
      [idempotencyKey]
    );

    // Return true when a matching transaction exists.
    return r.rowCount > 0;
  }

  // Find all existing idempotency keys from the supplied list.
  async findExistingIdempotencyKeys(client, keys) {
    // Return an empty Set when the input is invalid or empty.
    if (!Array.isArray(keys) || keys.length === 0) return new Set();

    // Retrieve transaction records matching the supplied keys.
    const r = await client.query(
      `SELECT idempotency_key FROM inventory_transactions WHERE idempotency_key = ANY($1::varchar[])`,
      [keys]
    );

    // Return the existing keys in a Set for efficient lookup.
    return new Set(r.rows.map((row) => row.idempotency_key));
  }

  // Check whether an order already has a stock reservation transaction.
  async hasOrderReserveTransaction(client, orderId) {
    // Search for a RESERVE transaction associated with the order.
    const r = await client.query(
      `SELECT 1 FROM inventory_transactions WHERE order_id = $1 AND tx_type = 'RESERVE' LIMIT 1`,
      [orderId]
    );

    // Return true if a reservation transaction is found.
    return r.rowCount > 0;
  }

  // Record one inventory transaction in the database.
  async recordInventoryTransaction(
    client,
    { orderId = null, productId, warehouseId = null, txType, quantityChange, previousStock, newStock, idempotencyKey = null, actorId = null, note = null }
  ) {
    // Insert the transaction while avoiding duplicate idempotency keys.
    const r = await client.query(
      `INSERT INTO inventory_transactions (
          order_id, product_id, warehouse_id, tx_type, quantity_change, previous_stock, new_stock, idempotency_key, actor_id, note
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT (idempotency_key) DO NOTHING
       RETURNING tx_id`,
      [orderId, productId, warehouseId, txType, quantityChange, previousStock, newStock, idempotencyKey, actorId, note]
    );

    // Return the inserted transaction record, or null if it was not inserted.
    return r.rows[0] || null;
  }

  // Record multiple inventory transactions using one batch query.
  async recordInventoryTransactionsBatch(client, entries) {
    // Return an empty array if the supplied entries are invalid or empty.
    if (!Array.isArray(entries) || entries.length === 0) return [];

    // Extract order IDs while preserving null values.
    const orderIds = entries.map((e) => (e.orderId != null ? Number(e.orderId) : null));

    // Extract product IDs and convert them to numbers.
    const productIds = entries.map((e) => Number(e.productId));

    // Extract warehouse IDs while preserving null values.
    const warehouseIds = entries.map((e) => (e.warehouseId != null ? Number(e.warehouseId) : null));

    // Convert transaction types into strings.
    const txTypes = entries.map((e) => String(e.txType));

    // Extract the quantity changes for each transaction.
    const qtyChanges = entries.map((e) => Number(e.quantityChange));

    // Extract stock quantities before each transaction.
    const prevStocks = entries.map((e) => Number(e.previousStock));

    // Extract stock quantities after each transaction.
    const newStocks = entries.map((e) => Number(e.newStock));

    // Extract idempotency keys while preserving null values.
    const keys = entries.map((e) => e.idempotencyKey ?? null);

    // Extract actor IDs while preserving null values.
    const actorIds = entries.map((e) => (e.actorId != null ? Number(e.actorId) : null));

    // Extract optional notes for each transaction.
    const notes = entries.map((e) => e.note ?? null);

    // Insert all transaction records and ignore duplicate idempotency keys.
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

    // Return the transaction IDs inserted by the batch operation.
    return r.rows;
  }


  // Create a low-stock alert when a product reaches or falls below its threshold.
  async createLowStockAlertIfNeeded(client, { productId, productName, warehouseId = null, stockQuantity, threshold }) {
    // Stop when the available stock is above the configured threshold.
    if (Number(stockQuantity) > Number(threshold)) return;

    // Check whether an unresolved low-stock alert already exists.
    const existing = await client.query(
      `SELECT alert_id FROM admin_alerts
       WHERE alert_type = 'LOW_STOCK'
         AND product_id = $1
         AND COALESCE(warehouse_id, 0) = COALESCE($2, 0)
         AND is_resolved = FALSE
       LIMIT 1`,
      [productId, warehouseId]
    );

    // Stop if an unresolved alert already exists.
    if (existing.rowCount > 0) return;

    // Assign CRITICAL severity when stock is zero; otherwise assign WARN.
    const severity = Number(stockQuantity) === 0 ? "CRITICAL" : "WARN";

    // Create the appropriate message for zero stock or low stock.
    const msg =
      Number(stockQuantity) === 0
        ? `${productName} (Product #${productId}) is OUT OF STOCK.`
        : `${productName} (Product #${productId}) is low on stock (${stockQuantity} remaining, threshold ${threshold}).`;

    // Insert the new low-stock alert into the database.
    await client.query(
      `INSERT INTO admin_alerts (alert_type, severity, product_id, warehouse_id, message)
       VALUES ('LOW_STOCK', $1, $2, $3, $4)`,
      [severity, productId, warehouseId, msg]
    );

    // This method creates the alert without returning a database record.
  }

  // Create low-stock alerts for multiple products in one database operation.
  async createLowStockAlertsBatch(client, candidates) {
    // Keep only products whose stock quantity is at or below their threshold.
    const lowItems = (candidates || []).filter(
      (c) => Number(c.stockQuantity) <= Number(c.threshold)
    );

    // Stop if there are no products requiring low-stock alerts.
    if (lowItems.length === 0) return;

    // Extract product IDs from the low-stock products.
    const productIds = lowItems.map((c) => Number(c.productId));

    // Retrieve existing unresolved alerts for the selected products.
    const existingRes = await client.query(
      `SELECT product_id, COALESCE(warehouse_id, 0) AS warehouse_id
       FROM admin_alerts
       WHERE alert_type = 'LOW_STOCK'
         AND product_id = ANY($1::int[])
         AND is_resolved = FALSE`,
      [productIds]
    );

    // Build unique keys to identify existing product-warehouse alerts.
    const existingKeys = new Set(
      existingRes.rows.map((r) => `${r.product_id}:${r.warehouse_id}`)
    );

    // Keep only products that do not already have an unresolved alert.
    const toInsert = lowItems.filter(
      (c) => !existingKeys.has(`${c.productId}:${c.warehouseId || 0}`)
    );

    // Stop if every candidate already has an unresolved alert.
    if (toInsert.length === 0) return;

    // Assign CRITICAL severity for zero stock and WARN for other low-stock products.
    const severities = toInsert.map((c) => (Number(c.stockQuantity) === 0 ? "CRITICAL" : "WARN"));

    // Extract product IDs for the alerts to be inserted.
    const pIds = toInsert.map((c) => Number(c.productId));

    // Extract warehouse IDs while preserving null values.
    const whIds = toInsert.map((c) => (c.warehouseId != null ? Number(c.warehouseId) : null));

    // Generate a suitable alert message for each product.
    const msgs = toInsert.map((c) =>
      Number(c.stockQuantity) === 0
        ? `${c.productName} (Product #${c.productId}) is OUT OF STOCK.`
        : `${c.productName} (Product #${c.productId}) is low on stock (${c.stockQuantity} remaining, threshold ${c.threshold}).`
    );

    // Insert all newly required low-stock alerts in one batch.
    await client.query(
      `INSERT INTO admin_alerts (alert_type, severity, product_id, warehouse_id, message)
       SELECT 'LOW_STOCK', u.severity, u.product_id, u.warehouse_id, u.message
       FROM UNNEST($1::varchar[], $2::int[], $3::int[], $4::text[]) AS u(severity, product_id, warehouse_id, message)`,
      [severities, pIds, whIds, msgs]
    );

    // This method creates alerts without returning database records.
  }

  // Resolve all unresolved low-stock alerts for a particular product.
  async resolveLowStockAlerts(client, productId, actorId = null) {
    // Mark matching alerts as resolved and store the resolver and timestamp.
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

    // This method resolves alerts without returning database records.
  }

  // Record an activity log entry for an E3 operation.
  async logActivity(client, { engine = "E3", action, entityType = null, entityId = null, actorId = null, severity = "INFO", message, metadata = {} }) {
    // Insert the activity details and serialize metadata as JSON.
    await client.query(
      `INSERT INTO activity_logs (engine, action, entity_type, entity_id, actor_id, severity, message, metadata)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)`,
      [engine, action, entityType, entityId != null ? String(entityId) : null, actorId, severity, message, JSON.stringify(metadata)]
    );

    // This method records activity without returning a database record.
  }
}

// Close the InventoryRepository class definition.

// Export the repository class for use by other E3 modules.
module.exports = { InventoryRepository };
