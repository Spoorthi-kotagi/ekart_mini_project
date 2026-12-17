
'use strict';

// E2 business logic for allocation, fulfilment and recovery.
const defaults = require('./config');
const { distancesFrom } = require('./graph');
const { buildPlans } = require('./allocator');
const sm = require('./stateMachine');
const { DuplicateError, NotFoundError, BlockedError, ValidationError } = require('./errors');

class E2Service {
  // Initialize the repository, E3 engine and configuration.
  constructor({ repo, e3, cfg = defaults }) {
    this.repo = repo;
    this.e3 = e3;
    this.cfg = cfg;

    // Store performance and operation counters.
    this.counters = {
      allocations: 0,
      failovers: 0,
      failures: 0,
      cancelled: 0,
      totalLatencyMs: 0
    };
  }

  // ---------- Allocation Service ----------

  // Allocate an order to suitable warehouses.
  async allocate(order) {
    const t0 = Date.now();

    // Prevent duplicate order allocation.
    if (await this.repo.alreadyAllocated(order.orderId)) {
      throw new DuplicateError(`order ${order.orderId} is already allocated`);
    }

    // Generate and save allocation plans.
    const planned = await this._planAndSave(order, 1, new Set());

    // Reserve a plan or cancel the order if no plan exists.
    const result = planned
      ? await this._next(order.orderId, new Set())
      : await this._cancel(order.orderId, 'NO_FEASIBLE_PLAN');

    // Update allocation metrics.
    this.counters.allocations += 1;
    this.counters.totalLatencyMs += Date.now() - t0;

    return result;
  }

  // Generate allocation plans and save them in the database.
  async _planAndSave(order, round, excluded) {
    // Fetch warehouse, route, workload and stock information together.
    const [warehouses, routes, workload, stock] = await Promise.all([
      this.repo.loadWarehouses(),
      this.repo.loadRoutes(),
      this.repo.loadWorkload(),
      this.repo.loadStock([...new Set(order.items.map((i) => i.productId))]),
    ]);

    // Calculate shortest distances from the customer's region.
    const dist = distancesFrom(routes, order.regionId, this.cfg.routeDirection);

    // Generate suitable allocation plans.
    const plans = buildPlans(
      order,
      { warehouses, stock, workload, dist },
      { excluded, cfg: this.cfg }
    );

    // Return false if no valid plan is found.
    if (!plans.length) return false;

    // Save the generated plans.
    await this.repo.savePlans(order.orderId, round, plans);
    return true;
  }

  // Reserve the best available plan and try alternatives if needed.
  async _next(orderId, excluded) {
    const plans = await this.repo.getPlans(orderId);

    // Get the latest allocation round.
    const round = Math.max(1, ...plans.map((p) => p.round));

    // Try reserving a plan from the current round.
    let got = await this._reserveFromRound(orderId, round, excluded);

    // Generate another round if all plans fail.
    if (!got && round < this.cfg.maxRounds) {
      const order = await this.repo.loadOrder(orderId);

      if (order && (await this._planAndSave(order, round + 1, excluded))) {
        got = await this._reserveFromRound(orderId, round + 1, excluded);
      }
    }

    // Return allocation details or cancel the order.
    return got
      ? this._describe(orderId, got)
      : this._cancel(orderId, 'NO_WAREHOUSE_AVAILABLE');
  }

  // Try reserving plans in their ranking order.
  async _reserveFromRound(orderId, round, excluded) {
    const plans = (await this.repo.getPlans(orderId))
      .filter((p) => p.round === round && p.status === 'PLANNED')
      .sort((a, b) => a.rank - b.rank);

    for (const plan of plans) {

      // Skip plans containing excluded warehouses.
      if (plan.parts.some((p) => excluded.has(p.warehouseId))) {
        await this.repo.setPlanStatus(orderId, round, plan.rank, 'FAILED');
        continue;
      }

      // Ask E3 to reserve the required stock.
      const res = await this.e3.reserve(orderId, plan);

      // Mark the plan failed if reservation is unsuccessful.
      if (!res.ok) {
        await this.repo.setPlanStatus(orderId, round, plan.rank, 'FAILED');
        this.counters.failovers += 1;
        continue;
      }

      // Mark the plan as reserved and create shipments.
      await this.repo.setPlanStatus(orderId, round, plan.rank, 'RESERVED');
      const shipments = await this.repo.createShipments(orderId, round, plan.rank);

      // Increase workload for selected warehouses.
      for (const s of shipments) {
        await this.repo.adjustWorkload(s.warehouseId, +1);
      }

      return { plan, shipments };
    }

    return null;
  }

  // Cancel an order through E3.
  async _cancel(orderId, reason) {
    await this.e3.cancelOrder(orderId, reason);
    this.counters.cancelled += 1;

    return { status: 'CANCELLED', orderId, reason };
  }

  // Prepare allocation details for the API response.
  _describe(orderId, { plan, shipments }) {
    const shipmentOf = new Map(
      shipments.map((s) => [s.warehouseId, s.shipmentId])
    );

    return {
      status: 'ALLOCATED',
      orderId,
      round: plan.round,
      planRank: plan.rank,
      etaMin: plan.etaMin,
      split: plan.parts.length > 1,

      // Attach shipment IDs to their warehouse allocations.
      parts: plan.parts.map((p) => ({
        warehouseId: p.warehouseId,
        shipmentId: shipmentOf.get(p.warehouseId),
        items: p.items,
        etaMin: p.etaMin,
      })),
    };
  }

  // ---------- Recovery & Monitoring Service ----------

  // Reallocate an order when a warehouse cannot fulfil it.
  async reallocate({ orderId, warehouseId, reason }) {
    const { plan, shipments } = await this._current(orderId);

    // Check whether reallocation is allowed.
    this._assertCanReallocate(shipments);

    // Record the failed warehouse or all active shipment warehouses.
    if (warehouseId != null) {
      await this.repo.logEvent({
        orderId,
        warehouseId,
        event: 'FAILED',
        stage: null,
        note: reason || 'reallocation requested'
      });
    } else {
      for (const s of shipments) {
        if (s.status !== 'FAILED') {
          await this.repo.logEvent({
            orderId,
            warehouseId: s.warehouseId,
            event: 'FAILED',
            stage: null,
            note: reason || 'reallocation requested'
          });
        }
      }
    }

    return this._failoverFrom(orderId, plan, shipments);
  }

  // Prevent reallocation if a shipment is already packed or shipped.
  _assertCanReallocate(shipments, ignoreShipmentId = null) {
    const stages = shipments
      .filter((s) => s.status !== 'FAILED' && s.shipmentId !== ignoreShipmentId)
      .map((s) => s.status);

    if (!sm.canReallocate(stages)) {
      throw new BlockedError('reallocation blocked: a part is already packed or shipped');
    }
  }

  // Mark the current plan failed and try another allocation plan.
  async _failoverFrom(orderId, plan, shipments) {
    await this.repo.setPlanStatus(orderId, plan.round, plan.rank, 'FAILED');

    // Mark active shipments as failed and reduce warehouse workload.
    for (const s of shipments) {
      if (s.status !== 'FAILED') {
        await this.repo.setShipmentStatus(s.shipmentId, 'FAILED');
        await this.repo.adjustWorkload(s.warehouseId, -1);
      }
    }

    // Release reserved stock through E3.
    await this.e3.release(orderId, plan);

    this.counters.failovers += 1;

    // Try another plan while excluding failed warehouses.
    return this._next(orderId, await this.repo.failedWarehouses(orderId));
  }

  // Fetch the current active allocation and its shipments.
  async _current(orderId) {
    const plan = (await this.repo.getPlans(orderId))
      .find((p) => p.status === 'RESERVED' || p.status === 'ACTIVE');

    if (!plan) {
      throw new NotFoundError(`order ${orderId} has no active allocation`);
    }

    const shipments = await this.repo.getShipments(
      orderId,
      plan.round,
      plan.rank
    );

    return { plan, shipments };
  }

  // ---------- Fulfilment Service ----------

  // Update the fulfilment stage of a warehouse shipment.
  async setStage({ orderId, warehouseId, stage }) {
    const { plan, shipments } = await this._current(orderId);

    // Find the active shipment for the given warehouse.
    const part = shipments.find(
      (s) => s.warehouseId === warehouseId && s.status !== 'FAILED'
    );

    if (!part) {
      throw new NotFoundError(
        `order ${orderId} has no open part at warehouse ${warehouseId}`
      );
    }

    // Handle a failed shipment separately.
    if (stage === 'FAILED') {
      return this._partFailed(orderId, plan, shipments, part);
    }

    // Validate the requested stage transition.
    const t = sm.checkTransition(part.status, stage);
    if (!t.ok) throw new BlockedError(t.error);

    // Update shipment status and record the event.
    await this.repo.setShipmentStatus(part.shipmentId, stage);
    await this.repo.logEvent({
      orderId,
      shipmentId: part.shipmentId,
      warehouseId,
      event: 'STAGE',
      stage,
      note: null
    });

    // Mark the plan active when fulfilment starts.
    if (plan.status === 'RESERVED') {
      await this.repo.setPlanStatus(orderId, plan.round, plan.rank, 'ACTIVE');
    }

    // Reduce workload when the shipment is shipped.
    if (stage === 'SHIPPED') {
      await this.repo.adjustWorkload(warehouseId, -1);
    }

    // Check whether all non-failed shipments are shipped.
    const stages = shipments
      .map((s) => s.shipmentId === part.shipmentId ? stage : s.status)
      .filter((s) => s !== 'FAILED');

    return {
      status: 'OK',
      orderId,
      warehouseId,
      stage,
      orderShipped: sm.allShipped(stages)
    };
  }

  // Retry a failed pick/pack operation once before failover.
  async _partFailed(orderId, plan, shipments, part) {
    if (!sm.failureAllowed(part.status)) {
      throw new BlockedError(`cannot report failure at stage ${part.status}`);
    }

    // Check whether the other shipments allow reallocation.
    this._assertCanReallocate(shipments, part.shipmentId);

    // Count previous retry attempts.
    const retries = await this.repo.countEvents(part.shipmentId, 'RETRY');

    // Allow one retry if the retry limit has not been reached.
    if (retries < this.cfg.maxRetries) {
      await this.repo.logEvent({
        orderId,
        shipmentId: part.shipmentId,
        warehouseId: part.warehouseId,
        event: 'RETRY',
        stage: part.status,
        note: null
      });

      return {
        status: 'RETRY',
        orderId,
        warehouseId: part.warehouseId,
        stage: part.status
      };
    }

    // Mark the shipment as failed after retries are exhausted.
    await this.repo.logEvent({
      orderId,
      shipmentId: part.shipmentId,
      warehouseId: part.warehouseId,
      event: 'FAILED',
      stage: part.status,
      note: 'retry exhausted'
    });

    await this.repo.setShipmentStatus(part.shipmentId, 'FAILED');
    await this.repo.adjustWorkload(part.warehouseId, -1);
    this.counters.failures += 1;

    // Update the shipment list and start failover.
    const refreshed = shipments.map((s) =>
      s.shipmentId === part.shipmentId
        ? { ...s, status: 'FAILED' }
        : s
    );

    return this._failoverFrom(orderId, plan, refreshed);
  }

  // ---------- Metrics (for the E4 dashboard) ----------

  // Return allocation, failure and shipment metrics.
  async metrics() {
    const c = this.counters;

    return {
      allocations: c.allocations,
      failovers: c.failovers,
      partFailures: c.failures,
      cancelled: c.cancelled,

      // Calculate average allocation time.
      avgAllocationLatencyMs: c.allocations
        ? Math.round(c.totalLatencyMs / c.allocations)
        : 0,

      // Include current workload and shipment counts.
      workload: await this.repo.loadWorkload(),
      shipmentsByStage: await this.repo.stageCounts(),
    };
  }
}

// ---------- Request Validation ----------

// Allowed customer membership tiers.
const TIERS = new Set(['PLUS', 'REGULAR']);

// Check whether an ID is a positive integer.
const isId = (x) => Number.isInteger(x) && x > 0;

// Validate order allocation request data.
function validateAllocate(b) {
  if (!b || typeof b !== 'object') {
    throw new ValidationError('body required');
  }

  if (!isId(b.orderId)) {
    throw new ValidationError('orderId must be a positive integer');
  }

  if (!TIERS.has(b.tier)) {
    throw new ValidationError('tier must be PLUS or REGULAR');
  }

  if (!isId(b.regionId)) {
    throw new ValidationError('regionId must be a positive integer');
  }

  if (!Array.isArray(b.items) || !b.items.length) {
    throw new ValidationError('items must be a non-empty array');
  }

  // Validate every product and quantity.
  for (const it of b.items) {
    if (!isId(it && it.productId) || !isId(it && it.quantity)) {
      throw new ValidationError(
        'each item needs positive integer productId and quantity'
      );
    }
  }

  return {
    orderId: b.orderId,
    tier: b.tier,
    regionId: b.regionId,
    items: b.items.map(({ productId, quantity }) => ({
      productId,
      quantity
    }))
  };
}

// Validate a warehouse reallocation request.
function validateReallocate(b) {
  if (!b || !isId(b.orderId)) {
    throw new ValidationError('orderId must be a positive integer');
  }

  if (b.warehouseId != null && !isId(b.warehouseId)) {
    throw new ValidationError('warehouseId must be a positive integer');
  }

  return {
    orderId: b.orderId,
    warehouseId: b.warehouseId,
    reason: typeof b.reason === 'string'
      ? b.reason.slice(0, 200)
      : undefined
  };
}

// Allowed shipment stages.
const STAGES = new Set(['PICKED', 'PACKED', 'SHIPPED', 'FAILED']);

// Validate a shipment stage update request.
function validateStage(orderId, b) {
  if (!isId(orderId)) {
    throw new ValidationError('order id in the path must be a positive integer');
  }

  if (!b || !isId(b.warehouseId)) {
    throw new ValidationError('warehouseId must be a positive integer');
  }

  if (!STAGES.has(b.stage)) {
    throw new ValidationError(
      'stage must be PICKED, PACKED, SHIPPED or FAILED'
    );
  }

  return { orderId, warehouseId: b.warehouseId, stage: b.stage };
}

// Export the service and request validation functions.
module.exports = {
  E2Service,
  validateAllocate,
  validateReallocate,
  validateStage
};
