// Exact native inputs frozen into each signed product's build receipt.
// After timing.patch, ShipIt applies the .patch entries in this order.
const LEGACY_SHIPIT_OVERLAYS = Object.freeze([
  'cleanup.h', 'cleanup.m', 'cleanup.patch',
  'preparation.h', 'preparation.m', 'preparation.patch', 'persistent.h',
  'readiness.h', 'readiness.m',
  'observation.h',
  'retirement.h',
  'admission.h', 'admission.patch',
  'binding.h', 'binding.patch', 'authorization.patch', 'recovery.patch',
  'succession.h', 'metadata.patch',
])
const LEGACY_SHIPIT_PATCH_ORDER = Object.freeze(['timing.patch', ...LEGACY_SHIPIT_OVERLAYS.filter(name => name.endsWith('.patch'))])
const SHIPIT_OVERLAYS = [...LEGACY_SHIPIT_OVERLAYS, 'witness.h']
const SHIPIT_PATCH_ORDER = Object.freeze(['timing.patch', ...SHIPIT_OVERLAYS.filter(name => name.endsWith('.patch'))])
const SHIPIT_RECEIPT_SCHEMA = 3
const PRE_PERSISTENCE_SHIPIT_OVERLAYS = LEGACY_SHIPIT_OVERLAYS.filter(name => name !== 'persistent.h')
const INITIAL_RETIREMENT_OVERLAYS = PRE_PERSISTENCE_SHIPIT_OVERLAYS.filter(name => name !== 'metadata.patch')
const SQUIRREL_OVERLAYS = [
  'readiness.h', 'readiness.m', 'readinesswait.h', 'readiness.patch',
  'observation.h',
  'binding.h', 'binding.patch', 'transfer.patch', 'interaction.patch',
  'successor.h', 'successor.m', 'successor.patch',
]
const INTERACTIVE_SQUIRREL_OVERLAYS = SQUIRREL_OVERLAYS.filter(name => !name.startsWith('successor'))
const INITIAL_SQUIRREL_OVERLAYS = INTERACTIVE_SQUIRREL_OVERLAYS.filter(name => name !== 'interaction.patch')
function validateOverlays(overlays, expected) {
  if (!overlays || Object.keys(overlays).length !== expected.length ||
      expected.some(name => typeof overlays[name] !== 'string' || !/^[a-f0-9]{64}$/.test(overlays[name])))
    throw new Error('missing or invalid frozen native overlays')
}

// Packaging and installed-helper maintenance consume the same frozen formats.
function validateShipItInputs(value, allowLegacy = false) {
  const schema = value?.schema
  const legacy = allowLegacy && (schema === 1 || schema === 2)
  if (!legacy && schema !== SHIPIT_RECEIPT_SCHEMA) throw new Error('missing or invalid frozen ShipIt evidence')
  let overlays = SHIPIT_OVERLAYS
  if (legacy) overlays = LEGACY_SHIPIT_OVERLAYS
  if (schema === 1 && !Object.hasOwn(value.overlays || {}, 'persistent.h'))
    overlays = Object.hasOwn(value.overlays || {}, 'metadata.patch') ? PRE_PERSISTENCE_SHIPIT_OVERLAYS : INITIAL_RETIREMENT_OVERLAYS
  validateOverlays(value.overlays, overlays)
  if (schema === 1) {
    if (value.patchOrder !== undefined) throw new Error('unexpected legacy ShipIt patch order')
    return
  }
  const expected = legacy ? LEGACY_SHIPIT_PATCH_ORDER : SHIPIT_PATCH_ORDER
  const order = value.patchOrder
  if (!Array.isArray(order) || order.length !== expected.length || expected.some((patch, index) => order[index] !== patch))
    throw new Error('missing or invalid frozen ShipIt patch order')
}

function validateSquirrelInputs(overlays, helper) {
  let expected = SQUIRREL_OVERLAYS
  if (helper.schema === 1 && !Object.hasOwn(helper.overlays, 'persistent.h')) {
    if (!Object.hasOwn(helper.overlays, 'metadata.patch')) expected = INITIAL_SQUIRREL_OVERLAYS
    else if (!Object.hasOwn(overlays || {}, 'successor.patch')) expected = INTERACTIVE_SQUIRREL_OVERLAYS
  }
  validateOverlays(overlays, expected)
}
module.exports = { SHIPIT_OVERLAYS, SHIPIT_PATCH_ORDER, SHIPIT_RECEIPT_SCHEMA, LEGACY_SHIPIT_OVERLAYS, LEGACY_SHIPIT_PATCH_ORDER, SQUIRREL_OVERLAYS, validateSquirrelInputs, validateShipItInputs }
