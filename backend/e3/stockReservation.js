
"use strict";

// Defines the E3 Stock Reservation Manager.
// Handles warehouse stock reservations, releases, and restoration during cancellation.

/**
 * Stock Reservation Manager (E3).
 * Handles atomic warehouse_stock reservations, idempotent releases, and restoration on cancellation.
 */
class StockReservationManager {
  // The caller supplies a transaction client so all database changes can share one transaction.
  // Database errors propagate to the caller so the surrounding transaction can roll back.
  // The repository provides shared inventory operations such as locking and synchronization.
  constructor(repo) {
    // Store the repository instance for reuse by reservation methods.
    this.repo = repo;
  }

  // Convert allocation plan parts into a normalized list of warehouse-product items.
  _flattenPlanItems(plan) {
    // Return an empty list when the plan is missing or has no valid parts array.
    if (!plan || !Array.isArray(plan.parts)) return [];

    // Create a Map to group quantities by warehouse and product.
    const grouped = new Map();

    // Process every warehouse allocation part in the plan.
    for (const part of plan.parts) {
      // Process every product item belonging to the current warehouse.
      for (const item of part.items || []) {
        // Build a unique key for the warehouse and product combination.
        const key = `${part.warehouseId}:${item.productId}`;

        // Look up whether this warehouse-product combination was already processed.
        const prev = grouped.get(key);

        // Add the quantity when the combination already exists.
        if (prev) {
          prev.quantity += Number(item.quantity);
        } else {
          // Otherwise create a new grouped entry with normalized numeric values.
          grouped.set(key, {
            warehouseId: Number(part.warehouseId),
            productId: Number(item.productId),
            quantity: Number(item.quantity),
          });
        }
      }
    }

    // Return grouped items sorted by warehouse ID and then product ID.
    return [...grouped.values()].sort(
      (a, b) => a.warehouseId - b.warehouseId || a.productId - b.productId
    );
  }

  /**
   * Reserve all items of an E2 allocation plan atomically inside `client`.
   * Prevents duplicate deductions using (order_id, round_no, plan_rank, warehouse_id, product_id).
   */
  async reservePlan(client, orderId, plan) {
    // Read the allocation round, using 1 as the default value.
    const roundNo = Number(plan.round || 1);

    // Read the allocation rank, using 1 as the default value.
    const planRank = Number(plan.rank || 1);

    // Normalize and group all allocation plan items.
    const items = this._flattenPlanItems(plan);

    // Stop if the plan does not contain reservable items.
    if (items.length === 0) {
      return { ok: false, reason: "EMPTY_PLAN" };
    }

    // Check idempotency so the same allocation plan does not deduct stock twice.
    // Lock existing reservation rows before deciding whether this is a retry.
    // If all existing rows are active, treat the request as already completed.
    const existingRes = await client.query(
      `SELECT reservation_id, warehouse_id, product_id, quantity, status
       FROM stock_reservations
       WHERE order_id = $1 AND round_no = $2 AND plan_rank = $3
       FOR UPDATE`,
      [orderId, roundNo, planRank]
    );

    // Return success without deducting again when all matching reservations are active.
    if (existingRes.rows.length > 0 && existingRes.rows.every((r) => r.status === "RESERVED" || r.status === "CONFIRMED")) {
      return { ok: true, idempotent: true };
    }

    // Lock warehouse stock rows in deterministic order using one batched repository query.
    const lockedRows = await this.repo.lockWarehouseStockPairs(client, items);

    // Build a Map for quickly finding locked stock by warehouse and product.
    const stockMap = new Map(
      lockedRows.map((r) => [`${r.warehouse_id}:${r.product_id}`, r])
    );

    // Validate every requested warehouse-product pair before changing stock.
    for (const it of items) {
      // Find the locked stock record for the current item.
      const row = stockMap.get(`${it.warehouseId}:${it.productId}`);

      // Return an insufficient-stock result if the row is missing or stock is inadequate.
      if (!row || Number(row.quantity_available) < it.quantity) {
        return {
          ok: false,
          reason: "INSUFFICIENT_WAREHOUSE_STOCK",
          warehouseId: it.warehouseId,
          productId: it.productId,
        };
      }
    }

    // Check whether central inventory was already reserved for this order.
    const orderPreReserved = await this.repo.hasOrderReserveTransaction(client, orderId);

    // Collect warehouse IDs for the batch update.
    const whIds = items.map((i) => i.warehouseId);

    // Collect product IDs for the batch update.
    const prodIds = items.map((i) => i.productId);

    // Collect requested quantities for the batch update.
    const qtys = items.map((i) => i.quantity);

    // Deduct warehouse availability and increase reserved quantities in one database operation.
    await client.query(
      `UPDATE warehouse_stock ws
       SET quantity_available = ws.quantity_available - u.qty,
           reserved_quantity = ws.reserved_quantity + u.qty,
           updated_at = CURRENT_TIMESTAMP
       FROM UNNEST($1::int[], $2::int[], $3::int[]) AS u(warehouse_id, product_id, qty)
       WHERE ws.warehouse_id = u.warehouse_id
         AND ws.product_id = u.product_id
         AND ws.quantity_available >= u.qty`,
      [whIds, prodIds, qtys]
    );

    // Insert one reservation record for each warehouse-product pair.
    // The unique constraint updates an existing matching plan record instead of duplicating it.
    await client.query(
      `INSERT INTO stock_reservations (order_id, warehouse_id, product_id, round_no, plan_rank, quantity, status)
       SELECT $1, u.warehouse_id, u.product_id, $2, $3, u.qty, 'RESERVED'
       FROM UNNEST($4::int[], $5::int[], $6::int[]) AS u(warehouse_id, product_id, qty)
       ON CONFLICT (order_id, round_no, plan_rank, warehouse_id, product_id)
       DO UPDATE SET status = 'RESERVED', quantity = EXCLUDED.quantity, updated_at = CURRENT_TIMESTAMP`,
      [orderId, roundNo, planRank, whIds, prodIds, qtys]
    );

    // Synchronize central inventory only when the order did not already reserve central stock.
    if (!orderPreReserved) {
      // Update central inventory totals from the warehouse stock records.
      await this.repo.syncInventoryFromWarehouseTotalsBatch(client, prodIds);
    }

    // Prepare audit transaction entries using the original locked stock values.
    const txEntries = items.map((it) => {
      // Retrieve the original stock record for this warehouse-product pair.
      const row = stockMap.get(`${it.warehouseId}:${it.productId}`);

      // Convert the previous available stock quantity into a number.
      const prevStock = Number(row.quantity_available);

      // Return the transaction details for this reservation.
      return {
        orderId,
        productId: it.productId,
        warehouseId: it.warehouseId,
        txType: "DEDUCT",
        quantityChange: -it.quantity,
        previousStock: prevStock,
        newStock: prevStock - it.quantity,
        idempotencyKey: `deduct:o${orderId}:r${roundNo}:p${planRank}:w${it.warehouseId}:i${it.productId}`,
        note: `Reserved ${it.quantity} unit(s) at warehouse ${it.warehouseId} for order #${orderId} (round ${roundNo}, rank ${planRank})`,
      };
    });

    // Save all inventory transaction audit entries in one batch.
    await this.repo.recordInventoryTransactionsBatch(client, txEntries);

    // Return success and indicate that a new reservation was performed.
    return { ok: true, idempotent: false };
  }


  /**
   * Release reservations of a failed or reallocated plan back to warehouse_stock.
   * Safe to invoke multiple times because the operation is idempotent.
   */
  async releasePlan(client, orderId, plan) {
    // Read the allocation round, using 1 as the default value.
    const roundNo = Number(plan.round || 1);

    // Read the allocation rank, using 1 as the default value.
    const planRank = Number(plan.rank || 1);

    // Select active reservations for this order, round, and plan rank.
    // Lock the selected rows so another transaction cannot modify them simultaneously.
    const resRows = await client.query(
      `SELECT reservation_id, warehouse_id, product_id, quantity, status
       FROM stock_reservations
       WHERE order_id = $1 AND round_no = $2 AND plan_rank = $3 AND status IN ('RESERVED', 'CONFIRMED')
       ORDER BY warehouse_id ASC, product_id ASC
       FOR UPDATE`,
      [orderId, roundNo, planRank]
    );

    // Stop when no active reservations exist because there is nothing to release.
    if (resRows.rows.length === 0) {
      // Report that the release has already been completed or no reservation existed.
      return { ok: true, releasedCount: 0, idempotent: true };
    }

    // Check whether central inventory was already reserved for this order.
    const orderPreReserved = await this.repo.hasOrderReserveTransaction(client, orderId);

    // Lock the warehouse stock rows associated with the active reservations.
    const locked = await this.repo.lockWarehouseStockPairs(
      client,
      // Convert reservation rows into warehouse-product pairs for the repository.
      resRows.rows.map((r) => ({ warehouseId: r.warehouse_id, productId: r.product_id }))
    );

    // Build a Map for accessing locked stock records using warehouse and product IDs.
    const stockMap = new Map(locked.map((r) => [`${r.warehouse_id}:${r.product_id}`, r]));

    // Collect warehouse IDs from the reservation records.
    const whIds = resRows.rows.map((r) => Number(r.warehouse_id));

    // Collect product IDs from the reservation records.
    const prodIds = resRows.rows.map((r) => Number(r.product_id));

    // Collect the quantities that must be released.
    const qtys = resRows.rows.map((r) => Number(r.quantity));

    // Collect reservation IDs so their statuses can be updated.
    const resIds = resRows.rows.map((r) => Number(r.reservation_id));

    // Restore available warehouse stock and reduce the reserved quantity.
    // GREATEST prevents the reserved quantity from becoming negative.
    await client.query(
      `UPDATE warehouse_stock ws
       SET quantity_available = ws.quantity_available + u.qty,
           reserved_quantity = GREATEST(ws.reserved_quantity - u.qty, 0),
           updated_at = CURRENT_TIMESTAMP
       FROM UNNEST($1::int[], $2::int[], $3::int[]) AS u(warehouse_id, product_id, qty)
       WHERE ws.warehouse_id = u.warehouse_id AND ws.product_id = u.product_id`,
      [whIds, prodIds, qtys]
    );

    // Change the reservation status to RELEASED after returning the stock.
    await client.query(
      `UPDATE stock_reservations
       SET status = 'RELEASED', updated_at = CURRENT_TIMESTAMP
       WHERE reservation_id = ANY($1::bigint[])`,
      [resIds]
    );

    // Synchronize central inventory only when the order did not already reserve central stock.
    if (!orderPreReserved) {
      // Update central inventory totals using the restored warehouse quantities.
      await this.repo.syncInventoryFromWarehouseTotalsBatch(client, prodIds);
    }

    // Prepare audit records for all released reservations.
    const txEntries = resRows.rows.map((r) => {
      // Find the locked warehouse stock record for the current reservation.
      const row = stockMap.get(`${r.warehouse_id}:${r.product_id}`);

      // Read the previous available stock, or use zero if the record is unavailable.
      const prevStock = row ? Number(row.quantity_available) : 0;

      // Convert the released reservation quantity into a number.
      const qty = Number(r.quantity);

      // Return the audit details for this release operation.
      return {
        orderId,
        productId: r.product_id,
        warehouseId: r.warehouse_id,
        txType: "RELEASE",
        quantityChange: qty,
        previousStock: prevStock,
        newStock: prevStock + qty,
        idempotencyKey: `release:o${orderId}:r${roundNo}:p${planRank}:w${r.warehouse_id}:i${r.product_id}`,
        note: `Released ${qty} unit(s) from warehouse ${r.warehouse_id} for order #${orderId}`,
      };
    });

    // Save the release audit records in one batch.
    await this.repo.recordInventoryTransactionsBatch(client, txEntries);

    // Return success and the number of reservation rows released.
    return { ok: true, releasedCount: resRows.rows.length };
  }

  /**
   * Release all active warehouse reservations for a cancelled order.
   */
  async restoreAllActiveForOrder(client, orderId) {
    // Select all active reservations belonging to the cancelled order.
    // Lock the rows to prevent simultaneous changes during restoration.
    const activeRows = await client.query(
      `SELECT reservation_id, warehouse_id, product_id, round_no, plan_rank, quantity
       FROM stock_reservations
       WHERE order_id = $1 AND status IN ('RESERVED', 'CONFIRMED')
       ORDER BY warehouse_id ASC, product_id ASC
       FOR UPDATE`,
      [orderId]
    );

    // Return zero when there are no active reservations to restore.
    if (activeRows.rows.length === 0) return 0;

    // Lock all warehouse stock records connected to the active reservations.
    const locked = await this.repo.lockWarehouseStockPairs(
      client,
      // Convert reservation rows into warehouse-product pairs.
      activeRows.rows.map((r) => ({ warehouseId: r.warehouse_id, productId: r.product_id }))
    );

    // Create a Map for looking up the locked stock records.
    const stockMap = new Map(locked.map((r) => [`${r.warehouse_id}:${r.product_id}`, r]));

    // Collect warehouse IDs from the active reservations.
    const whIds = activeRows.rows.map((r) => Number(r.warehouse_id));

    // Collect product IDs from the active reservations.
    const prodIds = activeRows.rows.map((r) => Number(r.product_id));

    // Collect the quantities that must be restored.
    const qtys = activeRows.rows.map((r) => Number(r.quantity));

    // Collect reservation IDs for updating their statuses.
    const resIds = activeRows.rows.map((r) => Number(r.reservation_id));

    // Restore available warehouse stock and reduce the reserved quantity in one batch.
    await client.query(
      `UPDATE warehouse_stock ws
       SET quantity_available = ws.quantity_available + u.qty,
           reserved_quantity = GREATEST(ws.reserved_quantity - u.qty, 0),
           updated_at = CURRENT_TIMESTAMP
       FROM UNNEST($1::int[], $2::int[], $3::int[]) AS u(warehouse_id, product_id, qty)
       WHERE ws.warehouse_id = u.warehouse_id AND ws.product_id = u.product_id`,
      [whIds, prodIds, qtys]
    );

    // Mark the restored reservations as RESTORED to prevent duplicate restoration.
    await client.query(
      `UPDATE stock_reservations
       SET status = 'RESTORED', updated_at = CURRENT_TIMESTAMP
       WHERE reservation_id = ANY($1::bigint[])`,
      [resIds]
    );

    // Prepare audit records for each restored reservation.
    const txEntries = activeRows.rows.map((r) => {
      // Find the locked warehouse stock record for the current reservation.
      const row = stockMap.get(`${r.warehouse_id}:${r.product_id}`);

      // Read the previous available stock, or use zero if the record is unavailable.
      const prevStock = row ? Number(row.quantity_available) : 0;

      // Convert the reservation quantity into a number.
      const qty = Number(r.quantity);

      // Return the audit details for this restoration.
      return {
        orderId,
        productId: r.product_id,
        warehouseId: r.warehouse_id,
        txType: "RESTORE",
        quantityChange: qty,
        previousStock: prevStock,
        newStock: prevStock + qty,
        idempotencyKey: `wh_restore:o${orderId}:res${r.reservation_id}`,
        note: `Restored ${qty} unit(s) to warehouse ${r.warehouse_id} on cancellation of order #${orderId}`,
      };
    });

    // Save all restoration audit records in one batch.
    await this.repo.recordInventoryTransactionsBatch(client, txEntries);

    // Return the total number of reservation rows restored.
    return activeRows.rows.length;
  }

  /**
   * Confirm active RESERVED stock reservations when a warehouse shipment ships.
   * Changes RESERVED to CONFIRMED and releases the reserved_quantity holds.
   */
  async confirmByOrderAndWarehouse(client, orderId, warehouseId) {
    // Select active RESERVED rows for the specified order and warehouse.
    // Lock the rows before changing their reservation and stock quantities.
    const resRows = await client.query(
      `SELECT reservation_id, warehouse_id, product_id, quantity
       FROM stock_reservations
       WHERE order_id = $1 AND warehouse_id = $2 AND status = 'RESERVED'
       ORDER BY product_id ASC
       FOR UPDATE`,
      [orderId, warehouseId]
    );

    // Stop when no RESERVED rows exist for this order and warehouse.
    if (resRows.rows.length === 0) {
      // Return a successful result with zero confirmed reservations.
      return { ok: true, confirmedCount: 0 };
    }

    // Lock the corresponding warehouse stock rows before updating reserved quantities.
    await this.repo.lockWarehouseStockPairs(
      client,
      // Convert the selected reservation rows into warehouse-product pairs.
      resRows.rows.map((r) => ({ warehouseId: r.warehouse_id, productId: r.product_id }))
    );

    // Collect warehouse IDs from the selected reservation rows.
    const whIds = resRows.rows.map((r) => Number(r.warehouse_id));

    // Collect product IDs from the selected reservation rows.
    const prodIds = resRows.rows.map((r) => Number(r.product_id));

    // Collect reservation quantities for the batch update.
    const qtys = resRows.rows.map((r) => Number(r.quantity));

    // Collect reservation IDs for changing their statuses.
    const resIds = resRows.rows.map((r) => Number(r.reservation_id));

    // Reduce reserved_quantity because shipment confirmation consumes the stock hold.
    // Available stock remains deducted because the stock is being shipped.
    await client.query(
      `UPDATE warehouse_stock ws
       SET reserved_quantity = GREATEST(ws.reserved_quantity - u.qty, 0),
           updated_at = CURRENT_TIMESTAMP
       FROM UNNEST($1::int[], $2::int[], $3::int[]) AS u(warehouse_id, product_id, qty)
       WHERE ws.warehouse_id = u.warehouse_id AND ws.product_id = u.product_id`,
      [whIds, prodIds, qtys]
    );

    // Change the processed reservation records from RESERVED to CONFIRMED.
    await client.query(
      `UPDATE stock_reservations
       SET status = 'CONFIRMED', updated_at = CURRENT_TIMESTAMP
       WHERE reservation_id = ANY($1::bigint[])`,
      [resIds]
    );

    // Create a Map to aggregate reservation quantities by product ID.
    const byProduct = new Map();

    // Process every selected reservation row.
    for (const r of resRows.rows) {
      // Convert the current product ID into a number.
      const pid = Number(r.product_id);

      // Add this reservation quantity to the product's existing total.
      byProduct.set(pid, (byProduct.get(pid) || 0) + Number(r.quantity));
    }

    // Convert the aggregated Map entries into productId and quantity objects.
    const prodItems = [...byProduct.entries()].map(([productId, quantity]) => ({ productId, quantity }));

    // Reduce the central inventory reserved quantity for the confirmed products.
    await this.repo.decrementInventoryReservedBatch(client, prodItems);

    // Return success and the number of reservation rows confirmed.
    return { ok: true, confirmedCount: resRows.rows.length };
  }
}

// Export the StockReservationManager class so other backend modules can use it.
module.exports = { StockReservationManager };
