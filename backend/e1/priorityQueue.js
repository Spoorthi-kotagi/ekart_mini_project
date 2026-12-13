
'use strict';

// Ready queue: PLUS orders have priority over REGULAR orders.
// Orders within each tier follow First-Come-First-Served (FIFO).
class ReadyQueue {
  constructor() {
    // Maintain separate queues for each priority tier.
    this.tiers = {
      PLUS: [],
      REGULAR: [],
    };
  }

  // Return the total number of waiting orders across both tiers.
  get size() {
    return this.tiers.PLUS.length + this.tiers.REGULAR.length;
  }

  // Add an order to the end of its priority queue.
  push(item) {
    this.tiers[item.task.tier].push(item);
  }

  // Add an order to the front of its priority queue.
  // This is useful when an order needs to be retried.
  pushFront(item) {
    this.tiers[item.task.tier].unshift(item);
  }

  // Find and remove the first order that is currently allowed to run.
  // PLUS is checked first, followed by REGULAR.
  // Return null if no eligible order is found.
  takeFirst(canRun) {
    for (const tier of ['PLUS', 'REGULAR']) {
      const queue = this.tiers[tier];

      // Find the first eligible order in the current priority tier.
      const index = queue.findIndex(canRun);

      if (index !== -1) {
        // Remove and return the selected order.
        return queue.splice(index, 1)[0];
      }
    }

    return null;
  }
}

// Export ReadyQueue for use by other E1 modules.
module.exports = { ReadyQueue };
