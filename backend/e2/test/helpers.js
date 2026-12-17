'use strict';

// Test data and mock objects used by E2 test cases.

// Use a speed of 60 km/h for easier ETA calculations.
const cfg = {
  ...require('../config'),
  speedKmph: 60
};

// Define routes between customer region 1 and warehouse regions.
const routes = [
  [1, 2, 10], [2, 1, 10],
  [1, 3, 30], [3, 1, 30],
  [1, 4, 50], [4, 1, 50],
  [2, 3, 5], [3, 2, 5],
].map(([from, to, km]) => ({ from, to, km }));

// Define three warehouses with different distances and processing times.
const warehouses = [
  { id: 1, regionId: 2, processingMin: 20, active: true },
  { id: 2, regionId: 3, processingMin: 10, active: true },
  { id: 3, regionId: 4, processingMin: 5, active: true },
];

// In-memory repository that imitates the PgRepo interface.
class MemoryRepo {
  constructor({ stock, workload = {}, order = null } = {}) {
    this.stock = stock;
    this.workload = { ...workload };
    this.order = order;

    // Store allocation plans, shipments and event logs.
    this.plans = [];
    this.shipments = [];
    this.log = [];

    // Generate unique shipment IDs.
    this.nextShipment = 1;
  }

  // Check whether an order already has an allocation.
  async alreadyAllocated(orderId) {
    return this.plans.some((p) => p.orderId === orderId);
  }

  // Return sample warehouse information.
  async loadWarehouses() {
    return warehouses;
  }

  // Return sample route information.
  async loadRoutes() {
    return routes;
  }

  // Return available stock.
  async loadStock() {
    return this.stock;
  }

  // Return current warehouse workload.
  async loadWorkload() {
    return { ...this.workload };
  }

  // Return order details.
  async loadOrder() {
    return this.order;
  }

  // Save generated allocation plans.
  async savePlans(orderId, round, plans) {
    for (const p of plans) {
      this.plans.push({
        orderId,
        round,
        rank: p.rank,
        status: 'PLANNED',
        score: p.score,
        etaMin: p.etaMin,
        parts: p.parts
      });
    }
  }

  // Fetch all plans belonging to an order.
  async getPlans(orderId) {
    return this.plans.filter((p) => p.orderId === orderId);
  }

  // Update an allocation plan's status.
  async setPlanStatus(orderId, round, rank, status) {
    this.plans.find(
      (p) => p.orderId === orderId &&
        p.round === round &&
        p.rank === rank
    ).status = status;
  }

  // Create shipments for the selected warehouse parts.
  async createShipments(orderId, round, rank) {
    const plan = this.plans.find(
      (p) => p.orderId === orderId &&
        p.round === round &&
        p.rank === rank
    );

    return plan.parts.map((part) => {
      const s = {
        shipmentId: this.nextShipment++,
        orderId,
        round,
        rank,
        warehouseId: part.warehouseId,
        status: 'ALLOCATED'
      };

      this.shipments.push(s);
      return { ...s };
    });
  }

  // Fetch shipments belonging to a particular plan.
  async getShipments(orderId, round, rank) {
    return this.shipments
      .filter((s) =>
        s.orderId === orderId &&
        s.round === round &&
        s.rank === rank
      )
      .map((s) => ({ ...s }));
  }

  // Update a shipment's status.
  async setShipmentStatus(id, status) {
    this.shipments.find((s) => s.shipmentId === id).status = status;
  }

  // Store fulfilment event details.
  async logEvent(e) {
    this.log.push(e);
  }

  // Count how many times an event occurred for a shipment.
  async countEvents(shipmentId, event) {
    return this.log.filter(
      (e) => e.shipmentId === shipmentId && e.event === event
    ).length;
  }

  // Return warehouses where failures occurred.
  async failedWarehouses(orderId) {
    return new Set(
      this.log
        .filter((e) =>
          e.orderId === orderId &&
          e.event === 'FAILED' &&
          e.warehouseId != null
        )
        .map((e) => e.warehouseId)
    );
  }

  // Increase or decrease warehouse workload.
  async adjustWorkload(w, d) {
    this.workload[w] = Math.max(
      0,
      (this.workload[w] || 0) + d
    );
  }

  // Count shipments grouped by their current status.
  async stageCounts() {
    const out = {};

    for (const s of this.shipments) {
      out[s.status] = (out[s.status] || 0) + 1;
    }

    return out;
  }
}

// Create a mock E3 engine for testing stock operations.
function fakeE3({ reserveOk = () => true } = {}) {
  const calls = {
    reserve: [],
    release: [],
    cancel: []
  };

  return {
    calls,

    // Simulate stock reservation and record the call.
    reserve: async (orderId, plan) => {
      calls.reserve.push({
        orderId,
        rank: plan.rank,
        round: plan.round
      });

      return { ok: reserveOk(plan, calls) };
    },

    // Simulate releasing reserved stock.
    release: async (orderId, plan) => {
      calls.release.push({
        orderId,
        rank: plan.rank
      });

      return { ok: true };
    },

    // Simulate order cancellation.
    cancelOrder: async (orderId, reason) => {
      calls.cancel.push({ orderId, reason });
      return { ok: true };
    },
  };
}

// Give all three warehouses sufficient stock for basic tests.
const fullStock = {
  1: { 100: 50 },
  2: { 100: 50 },
  3: { 100: 50 }
};

// Export test configuration, sample data and mock objects.
module.exports = {
  cfg,
  routes,
  warehouses,
  MemoryRepo,
  fakeE3,
  fullStock
};
