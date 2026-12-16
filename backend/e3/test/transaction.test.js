"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { runInTransaction, isTransientError, errors } = require("../index");
const { createTransactionalMockPool } = require("./helpers");

test("transactionManager commits on success and rolls back cleanly on error", async () => {
  const pool = createTransactionalMockPool();

  const ok = await runInTransaction(pool, async (client) => {
    await client.query(`UPDATE inventory SET stock_quantity = stock_quantity - $1 WHERE product_id = $2`, [2, 1]);
    return "committed";
  });
  assert.equal(ok, "committed");
  assert.equal(pool.getState().inventory[0].stock_quantity, 3);

  await assert.rejects(
    () =>
      runInTransaction(pool, async (client) => {
        await client.query(`UPDATE inventory SET stock_quantity = stock_quantity - $1 WHERE product_id = $2`, [2, 1]);
        throw new Error("Simulated mid-transaction crash");
      }),
    /Simulated mid-transaction crash/
  );
  // Rolled back -> still 3!
  assert.equal(pool.getState().inventory[0].stock_quantity, 3);
});

test("transactionManager handles database connection errors gracefully", async () => {
  const brokenPool = {
    connect: async () => {
      const err = new Error("Connection refused");
      err.code = "ECONNREFUSED";
      throw err;
    },
  };

  await assert.rejects(
    () => runInTransaction(brokenPool, async () => {}),
    (err) => {
      assert.ok(err instanceof errors.TransactionError);
      assert.equal(isTransientError(err), true);
      return true;
    }
  );
});
