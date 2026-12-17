'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const sm = require('../stateMachine');

// Test that shipment stages move forward one step at a time.
test('stages only move forward one step at a time', () => {
  assert.equal(sm.checkTransition('ALLOCATED', 'PICKED').ok, true);
  assert.equal(sm.checkTransition('PICKED', 'PACKED').ok, true);
  assert.equal(sm.checkTransition('PACKED', 'SHIPPED').ok, true);

  assert.equal(sm.checkTransition('ALLOCATED', 'PACKED').ok, false); // Skipping a stage
  assert.equal(sm.checkTransition('PACKED', 'PICKED').ok, false);    // Moving backward
  assert.equal(sm.checkTransition('SHIPPED', 'SHIPPED').ok, false);  // Repeating the same stage
});

// Test that failures are allowed only before the PACKED stage.
test('pick/pack failure is only allowed before PACKED', () => {
  assert.equal(sm.failureAllowed('ALLOCATED'), true);
  assert.equal(sm.failureAllowed('PICKED'), true);
  assert.equal(sm.failureAllowed('PACKED'), false);
  assert.equal(sm.failureAllowed('SHIPPED'), false);
});

// Test that reallocation is blocked if any shipment part is PACKED or SHIPPED.
test('reallocation is blocked once any part is packed or shipped', () => {
  assert.equal(sm.canReallocate(['ALLOCATED', 'PICKED']), true);
  assert.equal(sm.canReallocate(['ALLOCATED', 'PACKED']), false);
  assert.equal(sm.canReallocate(['SHIPPED']), false);
});

// Test that the order is marked SHIPPED only when all parts are shipped.
test('order is shipped only when every part has shipped', () => {
  assert.equal(sm.allShipped(['SHIPPED', 'SHIPPED']), true);
  assert.equal(sm.allShipped(['SHIPPED', 'PACKED']), false);
  assert.equal(sm.allShipped([]), false);
});
