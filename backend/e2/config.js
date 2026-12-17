'use strict';

// Default configuration values for E2 allocation.
module.exports = {
  speedKmph: 40,            // Average delivery speed in km/hour.
  workloadMinPerOrder: 2,   // Extra waiting time per pending order.
  costPerKm: 1,             // Delivery cost per kilometre.
  splitPenalty: 50,         // Extra cost for each additional shipment.

  // Weights used to rank Regular customer plans.
  weights: {
    eta: 0.4,
    cost: 0.3,
    workload: 0.3
  },

  maxParts: 3,              // Maximum warehouses used per order.
  topN: 3,                  // Number of allocation plans generated.
  maxRetries: 1,            // Retry failed pick/pack once.
  maxRounds: 2,             // Maximum allocation rounds.

  // Direction used when calculating warehouse routes.
  routeDirection: 'customer_to_warehouse',
};
