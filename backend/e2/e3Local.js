'use strict';
// Backward-compatible adapter delegating E2 stock & cancellation calls to the dedicated E3 engine (backend/e3/).
const { createE3 } = require('../e3');

function createLocalE3(pool) {
  const e3 = createE3(pool);
  return {
    reserve: (orderId, plan) => e3.reserve(orderId, plan),
    release: (orderId, plan) => e3.release(orderId, plan),
    cancelOrder: (orderId, reason) => e3.cancelOrder(orderId, reason),
  };
}

module.exports = { createLocalE3 };
