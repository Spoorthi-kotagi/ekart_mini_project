'use strict';
// One shared E2 engine for the whole backend, synchronized with E3 on the same database pool.
const pool = require('../config/db');
const { PgRepo } = require('./pgRepo');
const { E2Service } = require('./service');
const { createE3 } = require('../e3');

module.exports = new E2Service({ repo: new PgRepo(pool), e3: createE3(pool) });
