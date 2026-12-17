'use strict';

// Base class for application errors.
class AppError extends Error {
  constructor(message, status) {
    super(message);
    this.name = this.constructor.name; // Set the error class name.
    this.status = status;              // Store the HTTP status code.
  }
}

// Error for invalid input (400).
class ValidationError extends AppError {
  constructor(m) {
    super(m, 400);
  }
}

// Error when a requested resource is not found (404).
class NotFoundError extends AppError {
  constructor(m) {
    super(m, 404);
  }
}

// Error when a duplicate operation is attempted (409).
class DuplicateError extends AppError {
  constructor(m) {
    super(m, 409);
  }
}

// Error when an operation is blocked (409).
class BlockedError extends AppError {
  constructor(m) {
    super(m, 409);
  }
}

// Export all custom error classes.
module.exports = {
  AppError,
  ValidationError,
  NotFoundError,
  DuplicateError,
  BlockedError
};
