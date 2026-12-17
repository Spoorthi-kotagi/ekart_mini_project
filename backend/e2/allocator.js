
'use strict';

// This file contains the warehouse allocation algorithm.
// It uses pure functions, meaning it performs calculations without directly
// accessing the database, files, or external services.

// Import the default configuration containing allocation settings and weights.
const defaults = require('./config');

// Get the available stock quantity of a particular product in a warehouse.
// stock[wid] represents the stock available in warehouse wid.
// If the warehouse or product does not exist, return 0.
const qty = (stock, wid, pid) => (stock[wid] && stock[wid][pid]) || 0;

// Round a number to 4 decimal places.
// Used to keep calculated ranking scores readable and consistent.
const round4 = (x) => Math.round(x * 1e4) / 1e4;

// Combine duplicate products in an order.
// Example: [{productId: 1, quantity: 2}, {productId: 1, quantity: 3}]
// becomes Map { 1 => 5 }.
function mergeItems(items) {
  const m = new Map();

  // Process every product in the order.
  for (const { productId, quantity } of items) {
    // Add the quantity if the product already exists;
    // otherwise, insert it with the given quantity.
    m.set(productId, (m.get(productId) || 0) + quantity);
  }

  // Return the combined product quantities.
  return m;
}

// Calculate the estimated delivery time (ETA) in minutes.
// ETA = travel time + warehouse processing time + queue waiting time.
function warehouseEta(wh, km, pending, cfg) {
  // Convert travel time from hours into minutes.
  // Add processing time and workload-based waiting time.
  return (km / cfg.speedKmph) * 60
    + wh.processingMin
    + pending * cfg.workloadMinPerOrder;
}

// Identify warehouses that are suitable for fulfilling an order.
// A warehouse must be active, not excluded, reachable, and have
// at least one product requested in the order.
function candidates({ warehouses, stock, workload, dist, excluded, wanted, cfg }) {
  return warehouses

    // Remove inactive warehouses and warehouses excluded because of
    // previous failures or allocation attempts.
    .filter((w) => w.active !== false && !excluded.has(w.id) && dist.has(w.regionId))

    // Keep only warehouses that have at least one requested product.
    .filter((w) => [...wanted.keys()].some((pid) => qty(stock, w.id, pid) > 0))

    // Calculate distance, pending workload, and ETA for each candidate.
    .map((w) => {
      // Get the shortest distance to this warehouse's region.
      const km = dist.get(w.regionId);

      // Get the number of orders already pending at this warehouse.
      // If no workload information exists, use 0.
      const pending = workload[w.id] || 0;

      // Return the warehouse details required for allocation.
      return {
        id: w.id,
        km,
        pending,
        eta: warehouseEta(w, km, pending, cfg)
      };
    })

    // Sort warehouses by ETA in ascending order.
    // Warehouses with lower delivery time appear first.
    .sort((a, b) => a.eta - b.eta);
}

// Calculate how many units a candidate warehouse can contribute
// toward the products that are still missing from the order.
function coverage(c, remaining, stock) {
  let total = 0;

  // Check each product that is still required.
  for (const [pid, need] of remaining) {
    // A warehouse can contribute only up to the quantity needed
    // or the quantity available in its stock, whichever is smaller.
    total += Math.min(need, qty(stock, c.id, pid));
  }

  // Return the total number of units this warehouse can supply.
  return total;
}

// Build one allocation plan using a greedy algorithm.
// Start with a seed warehouse and repeatedly select another warehouse
// that covers the largest quantity of the remaining products.
// The maximum number of warehouses is controlled by maxParts.
function greedyPlan(seed, cands, wanted, stock, maxParts) {

  // Create a copy of the requested quantities.
  // This map will be updated as products are allocated.
  const remaining = new Map(wanted);

  // Track warehouse IDs already selected to avoid duplicates.
  const used = new Set();

  // Store the warehouse allocation details.
  const parts = [];

  // Begin allocation using the selected seed warehouse.
  let next = seed;

  // Continue until all products are allocated or maxParts is reached.
  while (next && parts.length < maxParts) {

    // Store the products that this warehouse will supply.
    const take = [];

    // Examine every product that is still required.
    for (const [pid, need] of remaining) {

      // Allocate the smaller of the remaining demand and available stock.
      const q = Math.min(need, qty(stock, next.id, pid));

      // Add the product only if the warehouse has stock available.
      if (q > 0) {
        take.push({ productId: pid, quantity: q });
      }
    }

    // If the selected warehouse cannot supply anything, this plan fails.
    if (!take.length) return null;

    // Reduce the remaining demand using the allocated quantities.
    for (const t of take) {
      remaining.set(
        t.productId,
        remaining.get(t.productId) - t.quantity
      );
    }

    // Mark this warehouse as selected.
    used.add(next.id);

    // Store this warehouse's contribution to the order.
    parts.push({
      warehouseId: next.id,
      items: take,
      km: next.km,
      etaMin: next.eta,
      pending: next.pending
    });

    // If all product quantities have been fulfilled, return the plan.
    if ([...remaining.values()].every((v) => v === 0)) {
      return parts;
    }

    // Find the next warehouse that can cover the largest amount
    // of the remaining product demand.
    let best = null;
    let bestCov = 0;

    // Examine all candidate warehouses.
    for (const c of cands) {

      // Do not select a warehouse that is already part of the plan.
      if (used.has(c.id)) continue;

      // Calculate how many remaining units this warehouse can supply.
      const cov = coverage(c, remaining, stock);

      // Select the warehouse with the highest coverage.
      // If coverage is equal, the first candidate in the ETA-sorted
      // list remains selected, favouring the lower ETA.
      if (cov > bestCov) {
        best = c;
        bestCov = cov;
      }
    }

    // Continue allocation with the selected warehouse.
    next = best;
  }

  // Return null if the complete order cannot be fulfilled
  // within the maximum allowed number of warehouses.
  return null;
}

// Calculate the overall metrics for an allocation plan.
function planMetrics(parts, cfg) {

  // Calculate the total distance travelled by all selected warehouses.
  const km = parts.reduce((s, p) => s + p.km, 0);

  return {

    // Store the individual warehouse allocation details.
    parts,

    // Warehouses fulfil their portions in parallel.
    // Therefore, overall ETA is the maximum ETA among all parts.
    etaMin: Math.max(...parts.map((p) => p.etaMin)),

    // Calculate delivery cost using total distance.
    // Add a penalty when an order is split across multiple warehouses.
    cost: km * cfg.costPerKm + (parts.length - 1) * cfg.splitPenalty,

    // Calculate the average pending workload of selected warehouses.
    workload: parts.reduce((s, p) => s + p.pending, 0) / parts.length
  };
}

// Rank allocation plans based on the customer's membership tier.
function rank(plans, tier, cfg) {

  // PLUS customers receive priority based on delivery speed.
  if (tier === 'PLUS') {

    // Score is not used for PLUS customers.
    plans.forEach((p) => {
      p.score = null;
    });

    // Sort by lowest ETA first.
    // If ETA is equal, prefer fewer warehouses.
    // If both are equal, prefer lower delivery cost.
    return plans.sort(
      (a, b) =>
        a.etaMin - b.etaMin ||
        a.parts.length - b.parts.length ||
        a.cost - b.cost
    );
  }

  // REGULAR customers use normalized weighted scoring.
  // Normalization converts different metrics into a common 0-to-1 range.
  const norm = (key) => {

    // Extract the values of the selected metric from all plans.
    const v = plans.map((p) => p[key]);

    // Find the minimum and maximum values.
    const lo = Math.min(...v);
    const hi = Math.max(...v);

    // Return a function that normalizes a plan's metric.
    // Lower values are better.
    return (p) => (hi === lo ? 0 : (p[key] - lo) / (hi - lo));
  };

  // Create normalization functions for ETA, cost, and workload.
  const nEta = norm('etaMin');
  const nCost = norm('cost');
  const nLoad = norm('workload');

  // Read the configured weights for each metric.
  const w = cfg.weights;

  // Calculate the weighted score for every plan.
  // Lower scores represent better plans.
  plans.forEach((p) => {
    p.score = round4(
      w.eta * nEta(p) +
      w.cost * nCost(p) +
      w.workload * nLoad(p)
    );
  });

  // Sort by lowest weighted score.
  // Use ETA as a tie-breaker.
  return plans.sort(
    (a, b) => a.score - b.score || a.etaMin - b.etaMin
  );
}

/**
 * Main allocation function.
 *
 * order:
 * {
 *   tier: 'PLUS' or 'REGULAR',
 *   items: [{ productId, quantity }]
 * }
 *
 * context:
 * {
 *   warehouses: Warehouse details,
 *   stock: Available product quantities in each warehouse,
 *   workload: Pending order count for each warehouse,
 *   dist: Map containing region IDs and shortest distances
 * }
 *
 * options:
 * {
 *   excluded: Warehouses that must not be selected,
 *   cfg: Allocation configuration
 * }
 *
 * Returns up to cfg.topN ranked allocation plans.
 */
function buildPlans(order, context, { excluded = new Set(), cfg = defaults } = {}) {

  // Combine duplicate products in the order.
  const wanted = mergeItems(order.items);

  // Identify all eligible warehouses and calculate their ETAs.
  const cands = candidates({
    ...context,
    excluded,
    wanted,
    cfg
  });

  // Track warehouse combinations already evaluated.
  // This prevents duplicate allocation plans.
  const seen = new Set();

  // Store all valid allocation plans.
  const plans = [];

  // Try each eligible warehouse as the starting warehouse (seed).
  for (const seed of cands) {

    // Generate a complete allocation plan starting with this warehouse.
    const parts = greedyPlan(
      seed,
      cands,
      wanted,
      context.stock,
      cfg.maxParts
    );

    // Ignore the plan if the complete order cannot be fulfilled.
    if (!parts) continue;

    // Create a unique key using the selected warehouse IDs.
    // Sorting ensures the same warehouse combination is recognized
    // even if the selection order is different.
    const key = parts
      .map((p) => p.warehouseId)
      .sort((a, b) => a - b)
      .join('+');

    // Skip the plan if this warehouse combination was already evaluated.
    if (seen.has(key)) continue;

    // Mark this warehouse combination as evaluated.
    seen.add(key);

    // Calculate ETA, cost, and workload metrics for the plan.
    plans.push(planMetrics(parts, cfg));
  }

  // Rank all valid plans according to the customer's membership tier.
  // Keep only the top cfg.topN plans.
  const ranked = rank(plans, order.tier, cfg).slice(0, cfg.topN);

  // Format the final output and assign ranks starting from 1.
  return ranked.map((p, i) => ({

    // Position of the plan in the final ranking.
    rank: i + 1,

    // Indicates that the allocation plan was successfully generated.
    status: 'PLANNED',

    // Round ETA up to the next whole minute.
    etaMin: Math.ceil(p.etaMin),

    // Return the calculated delivery cost.
    cost: p.cost,

    // Return the weighted score.
    // PLUS customers have a null score.
    score: p.score,

    // Return the selected warehouses and their product contributions.
    parts: p.parts.map(({ warehouseId, items, etaMin, km }) => ({
      warehouseId,
      items,

      // Round each warehouse's ETA up to a whole minute.
      etaMin: Math.ceil(etaMin),

      // Return the distance to that warehouse.
      km
    }))
  }));
}

// Export the functions so that other E2 modules and test files can use them.
module.exports = {
  buildPlans,
  warehouseEta,
  mergeItems
};
