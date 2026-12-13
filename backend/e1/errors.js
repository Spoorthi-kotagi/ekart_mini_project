
'use strict';

// Base error class for all E1 scheduler-related errors.
class SchedulerError extends Error {
  constructor(message, status) {
    super(message);

    // Set the error name to the actual child class name.
    this.name = this.constructor.name;

    // Store the HTTP status code associated with the error.
    this.status = status;
  }
}

// Error for invalid input or request data (HTTP 400).
class ValidationError extends SchedulerError {
  constructor(message) {
    super(message, 400);
  }
}

// Error when a duplicate request is received (HTTP 409).
class DuplicateError extends SchedulerError {
  constructor(message) {
    super(message, 409);
  }
}

// Error when the scheduler queue has reached its capacity (HTTP 503).
class QueueFullError extends SchedulerError {
  constructor(message) {
    super(message, 503);
  }
}

// Use only when no operation has been committed and retrying is safe.
class RetryableError extends Error {
  constructor(message, cause) {
    super(message);

    this.name = 'RetryableError';
    this.cause = cause;
  }
}

// Export all error classes for use by other E1 modules.
module.exports = {
  SchedulerError,
  ValidationError,
  DuplicateError,
  QueueFullError,
  RetryableError,
};
