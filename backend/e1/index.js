
'use strict';

// Import the OrderScheduler class.
const { OrderScheduler } = require('./scheduler');

// Create and export one shared scheduler instance.
// All backend modules importing this file use the same instance.
module.exports = new OrderScheduler();
