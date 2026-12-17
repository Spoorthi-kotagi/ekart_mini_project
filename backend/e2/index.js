'use strict';

// Create one shared E2 engine using the same database connection as E3.

// Import the database connection pool.
const pool = require('../config/db');

// Import the PostgreSQL repository.
const { PgRepo } = require('./pgRepo');

// Import the E2 service.
const { E2Service } = require('./service');

// Import the E3 engine.
const { createE3 } = require('../e3');

// Create and export the shared E2 service.
// E2 and E3 use the same database pool for consistent operations.
module.exports = new E2Service({
  repo: new PgRepo(pool),
  e3: createE3(pool)
});
