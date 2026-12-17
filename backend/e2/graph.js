
'use strict';

// Shortest-path algorithms used to calculate warehouse distances.
// Dijkstra is the default; Bellman-Ford is an alternative.

// MinHeap stores elements according to their priority (smallest first).
class MinHeap {
  constructor() {
    this.a = []; // Stores heap elements.
  }

  get size() {
    return this.a.length; // Return the number of elements.
  }

  // Insert an element and maintain heap order.
  push(item, pri) {
    const a = this.a;
    a.push([pri, item]);
    let i = a.length - 1;

    // Move the element upward if its priority is smaller.
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p][0] <= a[i][0]) break;
      [a[p], a[i]] = [a[i], a[p]];
      i = p;
    }
  }

  // Remove and return the element with the smallest priority.
  pop() {
    const a = this.a;
    const top = a[0];
    const last = a.pop();

    if (a.length) {
      a[0] = last;
      let i = 0;

      // Move the root downward to maintain heap order.
      for (;;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;

        if (l < a.length && a[l][0] < a[m][0]) m = l;
        if (r < a.length && a[r][0] < a[m][0]) m = r;
        if (m === i) break;

        [a[m], a[i]] = [a[i], a[m]];
        i = m;
      }
    }

    return top; // Return [priority, item].
  }
}

// Check that every route has a valid positive distance.
function checkRoutes(routes) {
  for (const r of routes) {
    if (!Number.isFinite(r.km) || r.km <= 0)
      throw new Error(`route ${r.from}->${r.to} must have distance_km > 0`);
  }
}

// Convert route data into an adjacency list for graph traversal.
function buildAdjacency(routes, reverse = false) {
  checkRoutes(routes);
  const adj = new Map();

  for (const { from, to, km } of routes) {
    // Reverse the direction when required.
    const [u, v] = reverse ? [to, from] : [from, to];

    if (!adj.has(u)) adj.set(u, []);
    adj.get(u).push([v, km]);
  }

  return adj;
}

// Dijkstra's algorithm finds shortest distances from the source.
function dijkstra(adj, source) {
  const dist = new Map([[source, 0]]);
  const heap = new MinHeap();

  heap.push(source, 0);

  while (heap.size) {
    const [d, u] = heap.pop();

    // Ignore outdated distance entries.
    if (d > (dist.get(u) ?? Infinity)) continue;

    // Check all neighbouring nodes.
    for (const [v, w] of adj.get(u) || []) {
      const nd = d + w;

      // Update distance if a shorter path is found.
      if (nd < (dist.get(v) ?? Infinity)) {
        dist.set(v, nd);
        heap.push(v, nd);
      }
    }
  }

  return dist; // Return shortest distances.
}

// Bellman-Ford calculates shortest distances by relaxing all edges repeatedly.
function bellmanFord(routes, source, reverse = false) {
  checkRoutes(routes);

  // Prepare edges according to the selected direction.
  const edges = routes.map(({ from, to, km }) =>
    reverse ? [to, from, km] : [from, to, km]
  );

  // Collect all graph nodes.
  const nodes = new Set([source]);
  edges.forEach(([u, v]) => {
    nodes.add(u);
    nodes.add(v);
  });

  // Set source distance to zero.
  const dist = new Map([[source, 0]]);

  // Relax edges up to V-1 times.
  for (let i = 0; i < nodes.size - 1; i++) {
    let changed = false;

    for (const [u, v, w] of edges) {
      // Update distance when a shorter path is found.
      if (dist.has(u) && dist.get(u) + w < (dist.get(v) ?? Infinity)) {
        dist.set(v, dist.get(u) + w);
        changed = true;
      }
    }

    // Stop early if no distance changes occur.
    if (!changed) break;
  }

  return dist;
}

// Calculate distances from the customer's region to reachable regions.
function distancesFrom(
  routes,
  customerRegionId,
  direction = 'customer_to_warehouse',
  strategy = 'dijkstra'
) {
  // Reverse routes when warehouse-to-customer direction is selected.
  const reverse = direction === 'warehouse_to_customer';

  // Use Bellman-Ford if selected; otherwise use Dijkstra.
  if (strategy === 'bellman-ford')
    return bellmanFord(routes, customerRegionId, reverse);

  return dijkstra(buildAdjacency(routes, reverse), customerRegionId);
}

// Export graph algorithms for use by other E2 modules.
module.exports = {
  MinHeap,
  buildAdjacency,
  dijkstra,
  bellmanFord,
  distancesFrom
};
