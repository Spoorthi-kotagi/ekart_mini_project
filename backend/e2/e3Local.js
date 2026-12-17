'use strict';

// Connect E2 with the dedicated E3 engine.
const { createE3 } = require('../e3');

// Create an E3 adapter using the database connection pool.
function createLocalE3(pool) {

  // Initialize the E3 engine.
  const e3 = createE3(pool);

  return {
    // Reserve warehouse stock for an order.
    reserve: (orderId, plan) => e3.reserve(orderId, plan),

    // Release reserved stock if allocation fails.
    release: (orderId, plan) => e3.release(orderId, plan),

    // Cancel an order through the E3 engine.
    cancelOrder: (orderId, reason) => e3.cancelOrder(orderId, reason),
  };
}

// Export the adapter for use in E2.
module.exports = { createLocalE3 };
