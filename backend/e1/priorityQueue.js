
'use strict';

// Doubly linked list node for storing a queued order.
class QueueNode {
  constructor(item) {
    this.item = item;
    this.next = null;
    this.prev = null;
  }
}

// Queue supporting O(1) insertion and removal at known positions.
class TierQueue {
  constructor() {
    this.head = null;
    this.tail = null;
    this.length = 0;
  }

  // Add an order at the end.
  push(item) {
    const node = new QueueNode(item);

    if (!this.tail) {
      this.head = node;
      this.tail = node;
    } else {
      node.prev = this.tail;
      this.tail.next = node;
      this.tail = node;
    }

    this.length++;
  }

  // Add an order at the front.
  pushFront(item) {
    const node = new QueueNode(item);

    if (!this.head) {
      this.head = node;
      this.tail = node;
    } else {
      node.next = this.head;
      this.head.prev = node;
      this.head = node;
    }

    this.length++;
  }

  // Remove a node in constant time.
  remove(node) {
    if (node.prev) {
      node.prev.next = node.next;
    } else {
      this.head = node.next;
    }

    if (node.next) {
      node.next.prev = node.prev;
    } else {
      this.tail = node.prev;
    }

    this.length--;
    return node.item;
  }
}

// PLUS orders are served before REGULAR orders.
// FIFO is maintained within each tier.
class ReadyQueue {
  constructor() {
    this.tiers = {
      PLUS: new TierQueue(),
      REGULAR: new TierQueue(),
    };
  }

  // Return the total number of waiting orders.
  get size() {
    return this.tiers.PLUS.length + this.tiers.REGULAR.length;
  }

  // Add an order to the end of its priority tier.
  push(item) {
    this.tiers[item.task.tier].push(item);
  }

  // Add a retried order to the front of its priority tier.
  pushFront(item) {
    this.tiers[item.task.tier].pushFront(item);
  }

  // Find and remove the first eligible order.
  takeFirst(canRun) {
    for (const tier of ['PLUS', 'REGULAR']) {
      const queue = this.tiers[tier];
      let node = queue.head;

      while (node) {
        if (canRun(node.item)) {
          return queue.remove(node);
        }

        node = node.next;
      }
    }

    return null;
  }
}

module.exports = { ReadyQueue };
