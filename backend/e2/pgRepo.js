
'use strict';

// PostgreSQL repository for E2 database operations.

// Convert database values to numbers when needed.
const num = (x) => (x == null ? x : Number(x));

class PgRepo {
  // Store the database connection pool.
  constructor(pool) {
    this.pool = pool;
  }

  // Execute an SQL query.
  q(text, params) {
    return this.pool.query(text, params);
  }

  // Check whether an order already has an allocation.
  async alreadyAllocated(orderId) {
    const r = await this.q(
      'SELECT 1 FROM order_allocation WHERE order_id = $1 LIMIT 1',
      [orderId]
    );
    return r.rowCount > 0;
  }

  // Fetch all warehouse details.
  async loadWarehouses() {
    const r = await this.q(
      'SELECT warehouse_id, name, region_id, avg_processing_min, is_active FROM warehouse'
    );

    return r.rows.map((w) => ({
      id: num(w.warehouse_id),
      name: w.name,
      regionId: num(w.region_id),
      processingMin: Number(w.avg_processing_min),
      active: w.is_active !== false,
    }));
  }

  // Fetch road routes and their distances.
  async loadRoutes() {
    const r = await this.q(
      'SELECT from_region_id, to_region_id, distance_km FROM route'
    );

    return r.rows.map((x) => ({
      from: num(x.from_region_id),
      to: num(x.to_region_id),
      km: Number(x.distance_km)
    }));
  }

  // Fetch available stock for the requested products.
  async loadStock(productIds) {
    const r = await this.q(
      'SELECT warehouse_id, product_id, quantity_available FROM warehouse_stock WHERE product_id = ANY($1::bigint[])',
      [productIds]
    );

    const stock = {};

    // Organize stock by warehouse and product.
    for (const row of r.rows) {
      const w = num(row.warehouse_id);
      (stock[w] = stock[w] || {})[num(row.product_id)] =
        Number(row.quantity_available);
    }

    return stock;
  }

  // Fetch the number of pending orders at each warehouse.
  async loadWorkload() {
    const r = await this.q(
      'SELECT warehouse_id, pending_orders FROM e2_workload'
    );

    return Object.fromEntries(
      r.rows.map((x) => [
        num(x.warehouse_id),
        Number(x.pending_orders)
      ])
    );
  }

  // Fetch order details and its requested products.
  async loadOrder(orderId) {
    const o = await this.q(
      'SELECT order_type, shipping_region_id, product_id, quantity FROM orders WHERE order_id = $1',
      [orderId]
    );

    // Return null if the order does not exist.
    if (!o.rowCount) return null;

    // Fetch individual products from order_details.
    const d = await this.q(
      'SELECT product_id, SUM(quantity) AS quantity FROM order_details WHERE order_id = $1 GROUP BY product_id',
      [orderId]
    );

    // Use order_details if available; otherwise use the products in orders.
    const items = d.rowCount > 0
      ? d.rows.map((x) => ({
          productId: num(x.product_id),
          quantity: Number(x.quantity)
        }))
      : o.rows[0].product_id && o.rows[0].quantity
        ? [{
            productId: num(o.rows[0].product_id),
            quantity: Number(o.rows[0].quantity)
          }]
        : [];

    return {
      orderId,
      tier: o.rows[0].order_type,
      regionId: num(o.rows[0].shipping_region_id),
      items,
    };
  }

  // Save generated allocation plans inside a database transaction.
  async savePlans(orderId, round, plans) {
    const c = await this.pool.connect();

    try {
      await c.query('BEGIN');

      // Save each plan, warehouse and product allocation.
      for (const p of plans) {
        for (const part of p.parts) {
          for (const it of part.items) {
            await c.query(
              `INSERT INTO order_allocation (order_id, round_no, plan_rank, warehouse_id, product_id, quantity, eta_min, score, status)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'PLANNED')`,
              [
                orderId, round, p.rank, part.warehouseId,
                it.productId, it.quantity, part.etaMin, p.score
              ]
            );
          }
        }
      }

      // Confirm all database changes.
      await c.query('COMMIT');
    } catch (e) {
      // Undo changes if any operation fails.
      await c.query('ROLLBACK');
      throw e;
    } finally {
      // Release the database connection.
      c.release();
    }
  }

  // Fetch and organize saved allocation plans.
  async getPlans(orderId) {
    const r = await this.q(
      `SELECT round_no, plan_rank, warehouse_id, product_id, quantity, eta_min, score, status
         FROM order_allocation WHERE order_id = $1 ORDER BY round_no, plan_rank, allocation_id`,
      [orderId]
    );

    const plans = new Map();

    for (const row of r.rows) {
      // Group allocations by round and plan rank.
      const key = `${row.round_no}:${row.plan_rank}`;

      if (!plans.has(key)) {
        plans.set(key, {
          round: row.round_no,
          rank: row.plan_rank,
          status: row.status,
          score: row.score == null ? null : Number(row.score),
          etaMin: 0,
          parts: []
        });
      }

      const plan = plans.get(key);
      const w = num(row.warehouse_id);

      // Find or create the warehouse part.
      let part = plan.parts.find((p) => p.warehouseId === w);

      if (!part) {
        part = {
          warehouseId: w,
          items: [],
          etaMin: Number(row.eta_min)
        };
        plan.parts.push(part);
      }

      // Add the allocated product and update the plan ETA.
      part.items.push({
        productId: num(row.product_id),
        quantity: Number(row.quantity)
      });

      plan.etaMin = Math.max(plan.etaMin, Number(row.eta_min));
    }

    return [...plans.values()];
  }

  // Update the status of an allocation plan.
  async setPlanStatus(orderId, round, rank, status) {
    await this.q(
      'UPDATE order_allocation SET status = $4 WHERE order_id = $1 AND round_no = $2 AND plan_rank = $3',
      [orderId, round, rank, status]
    );
  }

  // Create one shipment for each warehouse in the selected plan.
  async createShipments(orderId, round, rank) {
    const r = await this.q(
      `INSERT INTO shipment (order_id, warehouse_id, status, allocation_id)
       SELECT order_id, warehouse_id, 'ALLOCATED', MIN(allocation_id)
         FROM order_allocation WHERE order_id = $1 AND round_no = $2 AND plan_rank = $3
        GROUP BY order_id, warehouse_id
       RETURNING shipment_id, warehouse_id, status`,
      [orderId, round, rank]
    );

    return r.rows.map((x) => ({
      shipmentId: num(x.shipment_id),
      warehouseId: num(x.warehouse_id),
      status: x.status
    }));
  }

  // Fetch shipments belonging to the selected allocation plan.
  async getShipments(orderId, round, rank) {
    const r = await this.q(
      `SELECT shipment_id, warehouse_id, status FROM shipment
        WHERE order_id = $1
          AND allocation_id IN (SELECT allocation_id FROM order_allocation WHERE order_id = $1 AND round_no = $2 AND plan_rank = $3)`,
      [orderId, round, rank]
    );

    return r.rows.map((x) => ({
      shipmentId: num(x.shipment_id),
      warehouseId: num(x.warehouse_id),
      status: x.status
    }));
  }

  // Update shipment status and record shipping time when shipped.
  async setShipmentStatus(shipmentId, status) {
    if (status === 'SHIPPED') {
      await this.q(
        'UPDATE shipment SET status = $2, ship_date = now() WHERE shipment_id = $1',
        [shipmentId, status]
      );
    } else {
      await this.q(
        'UPDATE shipment SET status = $2 WHERE shipment_id = $1',
        [shipmentId, status]
      );
    }
  }

  // Record shipment and fulfilment events in the stage log.
  async logEvent({
    orderId,
    shipmentId = null,
    warehouseId = null,
    event,
    stage = null,
    note = null
  }) {
    await this.q(
      'INSERT INTO e2_stage_log (order_id, shipment_id, warehouse_id, event, stage, note) VALUES ($1,$2,$3,$4,$5,$6)',
      [orderId, shipmentId, warehouseId, event, stage, note]
    );
  }

  // Count how many times a particular event occurred for a shipment.
  async countEvents(shipmentId, event) {
    const r = await this.q(
      'SELECT COUNT(*) AS n FROM e2_stage_log WHERE shipment_id = $1 AND event = $2',
      [shipmentId, event]
    );

    return Number(r.rows[0].n);
  }

  // Get warehouses where an order has previously failed.
  async failedWarehouses(orderId) {
    const r = await this.q(
      "SELECT DISTINCT warehouse_id FROM e2_stage_log WHERE order_id = $1 AND event = 'FAILED' AND warehouse_id IS NOT NULL",
      [orderId]
    );

    return new Set(r.rows.map((x) => num(x.warehouse_id)));
  }

  // Increase or decrease the pending workload of a warehouse.
  async adjustWorkload(warehouseId, delta) {
    await this.q(
      `INSERT INTO e2_workload (warehouse_id, pending_orders) VALUES ($1, GREATEST($2::int, 0))
       ON CONFLICT (warehouse_id) DO UPDATE SET pending_orders = GREATEST(e2_workload.pending_orders + $2::int, 0)`,
      [warehouseId, delta]
    );
  }

  // Count shipments grouped by their current status.
  async stageCounts() {
    const r = await this.q(
      'SELECT status, COUNT(*) AS n FROM shipment GROUP BY status'
    );

    return Object.fromEntries(
      r.rows.map((x) => [x.status, Number(x.n)])
    );
  }

  // Fetch recent shipment details for the fulfilment dashboard.
  async listFulfilmentShipments(limit = 100) {
    const r = await this.q(
      `SELECT s.shipment_id, s.order_id, s.warehouse_id, w.name AS warehouse_name, s.status,
              s.allocation_id, s.ship_date, s.created_at,
              o.status AS order_status, o.order_type, o.customer_id,
              oa.eta_min, oa.round_no, oa.plan_rank
       FROM shipment s
       JOIN orders o ON o.order_id = s.order_id
       JOIN warehouse w ON w.warehouse_id = s.warehouse_id
       LEFT JOIN order_allocation oa ON oa.allocation_id = s.allocation_id
       ORDER BY s.shipment_id DESC
       LIMIT $1`,
      [limit]
    );

    return r.rows;
  }

  // Fetch the fulfilment event history of an order.
  async getStageLogs(orderId) {
    const r = await this.q(
      `SELECT l.log_id, l.order_id, l.shipment_id, l.warehouse_id, w.name AS warehouse_name,
              l.event, l.stage, l.note, l.event_time
       FROM e2_stage_log l
       LEFT JOIN warehouse w ON w.warehouse_id = l.warehouse_id
       WHERE l.order_id = $1
       ORDER BY l.log_id DESC`,
      [orderId]
    );

    return r.rows;
  }
}

// Export PgRepo for use by the E2 service.
module.exports = { PgRepo };
