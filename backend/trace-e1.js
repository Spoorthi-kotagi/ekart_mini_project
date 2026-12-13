'use strict';

// Demonstration of the E1 scheduler.
// Scenarios: concurrent workers, priority orders, resource locking,
// and duplicate request detection.

const { OrderScheduler } = require('./e1/scheduler');

// Utility function to introduce an asynchronous delay.
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Create a scheduler with two worker slots.
const scheduler = new OrderScheduler({ workers: 2 });

// Store execution logs for demonstration.
const log = [];

// Submit an order to the scheduler.
const job = (id, tier, key, ms) => {
  return scheduler.submit({
    requestId: id,
    tier,
    key,

    run: async () => {
      // Log the start of order execution.
      log.push(
        `START ${id.padEnd(8)} ${tier.padEnd(7)} ${key}   (active=${scheduler.active}, waiting=${scheduler.queue.size})`
      );

      await sleep(ms);

      // Log the completion of the order.
      log.push(`END   ${id}`);

      return id;
    },
  });
};

// Execute the demonstration asynchronously.
(async () => {
  const jobs = [
    job('reg-A', 'REGULAR', 'product:1', 30),
    job('reg-B', 'REGULAR', 'product:2', 30),

    // Same product as reg-A; must wait until reg-A finishes.
    job('reg-C', 'REGULAR', 'product:1', 10),

    job('reg-D', 'REGULAR', 'product:3', 10),

    // Arrives last but gets priority over waiting REGULAR orders.
    job('plus-E', 'PLUS', 'product:4', 10),
  ];

  // Attempt to submit an already-used request ID.
  try {
    await job('reg-A', 'REGULAR', 'product:1', 1);
  } catch (error) {
    log.push(
      `REJECT reg-A again -> ${error.name} ${error.status}: ${error.message}`
    );
  }

  // Wait until all accepted orders have finished.
  await Promise.all(jobs);

  // Display execution logs.
  console.log(log.join('\n'));

  // Display final scheduler performance metrics.
  console.log('METRICS', JSON.stringify(scheduler.metrics()));
})();
