
"use strict";

// Import the PostgreSQL connection pool from the database configuration file.
const pool = require("../config/db");

// Import the centralized error definitions used by the E3 inventory module.
const errors = require("./errors");

// Import the transaction helper functions.
// runInTransaction executes database operations safely inside a transaction.
// isTransientError identifies temporary database errors that may be retried.
const { runInTransaction, isTransientError } = require("./transactionManager");

// Import the InventoryRepository class.
// It handles database queries related to inventory records and stock information.
const { InventoryRepository } = require("./inventoryRepository");

// Import the StockReservationManager class.
// It manages stock reservations and prevents inventory from being allocated incorrectly.
const { StockReservationManager } = require("./stockReservation");

// Import the PaymentService class.
// It handles payment-related operations for customer orders.
const { PaymentService } = require("./paymentService");

// Import the RefundService class.
// It handles refund processing when an order is cancelled or returned.
const { RefundService } = require("./refundService");

// Import InventoryService and normalizeOrderItems.
// InventoryService contains the main inventory management business logic.
// normalizeOrderItems standardizes order items before processing.
const { InventoryService, normalizeOrderItems } = require("./inventoryService");

// Import ReturnExchangeService and getReturnWindowDays.
// ReturnExchangeService manages product returns and exchanges.
// getReturnWindowDays provides the allowed return period.
const { ReturnExchangeService, getReturnWindowDays } = require("./returnExchangeService");

// Define a factory function to create an E3 inventory service instance.
// customPool allows a different database connection pool to be supplied.
// deps allows additional dependencies to be injected when creating the service.
function createE3(customPool = pool, deps = {}) {

  // Create the main InventoryService using the selected database pool and dependencies.
  const service = new InventoryService(customPool, deps);

  // Attach the return and exchange service to the main inventory service.
  service.returnExchange = new ReturnExchangeService(
    customPool,             // Database connection pool used for return and exchange operations.
    service.repo,           // Inventory repository used to access order and inventory data.
    service.payments,       // Payment service used for payment-related operations.
    service.refunds,        // Refund service used to process customer refunds.

    // Provide a callback to cancel an order through the existing InventoryService.
    // This keeps order cancellation logic centralized in one service.
    (orderId, reason, opts) => service.cancelOrder(orderId, reason, opts)
  );

  // Return the fully configured inventory service instance.
  return service;
}

// Create the default E3 service instance using the application's database pool.
const defaultInstance = createE3(pool);


// Export the default E3 service instance.
// Other modules can import this file and directly access its main service methods.
module.exports = defaultInstance;

// Export the factory function so additional E3 service instances can be created.
module.exports.createE3 = createE3;

// Export InventoryService for direct use in other modules and testing.
module.exports.InventoryService = InventoryService;

// Export InventoryRepository for inventory database operations.
module.exports.InventoryRepository = InventoryRepository;

// Export StockReservationManager for stock reservation management.
module.exports.StockReservationManager = StockReservationManager;

// Export PaymentService for payment processing operations.
module.exports.PaymentService = PaymentService;

// Export RefundService for refund processing operations.
module.exports.RefundService = RefundService;

// Export ReturnExchangeService for product return and exchange operations.
module.exports.ReturnExchangeService = ReturnExchangeService;

// Export the function that provides the configured return window in days.
module.exports.getReturnWindowDays = getReturnWindowDays;

// Export the transaction helper for safe database transaction execution.
module.exports.runInTransaction = runInTransaction;

// Export the helper that identifies temporary database errors.
module.exports.isTransientError = isTransientError;

// Export the function that normalizes customer order items.
module.exports.normalizeOrderItems = normalizeOrderItems;

// Export centralized E3 error definitions for use by other modules.
module.exports.errors = errors;
