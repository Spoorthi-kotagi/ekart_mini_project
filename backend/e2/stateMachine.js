'use strict';

// Defines the allowed shipment stages and transitions.

// Each stage can move only to the next stage.
const NEXT = {
  ALLOCATED: 'PICKED',
  PICKED: 'PACKED',
  PACKED: 'SHIPPED'
};

// Failure is allowed during picking or packing.
const FAILURE_STAGES = new Set(['ALLOCATED', 'PICKED']);

// Reallocation is blocked after packing or shipping.
const LOCKED = new Set(['PACKED', 'SHIPPED']);

// Check whether the requested stage transition is valid.
function checkTransition(current, requested) {
  if (NEXT[current] === requested) return { ok: true };

  return {
    ok: false,
    error: `invalid stage change ${current} -> ${requested}`
  };
}

// Check whether failure is allowed at the current stage.
const failureAllowed = (current) => FAILURE_STAGES.has(current);

// Check whether reallocation is allowed for all shipment parts.
const canReallocate = (partStages) =>
  !partStages.some((s) => LOCKED.has(s));

// Check whether all shipment parts have been shipped.
const allShipped = (partStages) =>
  partStages.length > 0 && partStages.every((s) => s === 'SHIPPED');

// Export stage machine functions for the E2 service.
module.exports = {
  checkTransition,
  failureAllowed,
  canReallocate,
  allShipped
};
