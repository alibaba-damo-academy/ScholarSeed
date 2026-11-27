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
// Schema 2 first recorded this sequence, with persistent.h already in its inputs.
const LEGACY_SHIPIT_PATCH_ORDER = Object.freeze([
  'timing.patch', 'cleanup.patch', 'preparation.patch', 'admission.patch',
  'binding.patch', 'authorization.patch', 'recovery.patch', 'metadata.patch',
])
const SHIPIT_OVERLAYS = Object.freeze([...LEGACY_SHIPIT_OVERLAYS, 'witness.h'])
const SHIPIT_PATCH_ORDER = Object.freeze(['timing.patch', ...SHIPIT_OVERLAYS.filter(name => name.endsWith('.patch'))])
const SHIPIT_RECEIPT_SCHEMA = 3
const PRE_PERSISTENCE_SHIPIT_OVERLAYS = Object.freeze(LEGACY_SHIPIT_OVERLAYS.filter(name => name !== 'persistent.h'))
const INITIAL_RETIREMENT_OVERLAYS = Object.freeze(PRE_PERSISTENCE_SHIPIT_OVERLAYS.filter(name => name !== 'metadata.patch'))
const INITIAL_SQUIRREL_OVERLAYS = Object.freeze([
  'readiness.h', 'readiness.m', 'readinesswait.h', 'readiness.patch',
  'observation.h',
  'binding.h', 'binding.patch', 'transfer.patch',
])
const INTERACTIVE_SQUIRREL_OVERLAYS = Object.freeze([...INITIAL_SQUIRREL_OVERLAYS, 'interaction.patch'])
const SUCCESSOR_SQUIRREL_OVERLAYS = Object.freeze([
  ...INTERACTIVE_SQUIRREL_OVERLAYS,
  'successor.h', 'successor.m', 'successor.patch',
])
const SQUIRREL_OVERLAYS = SUCCESSOR_SQUIRREL_OVERLAYS
const SQUIRREL_PATCH_ORDER = Object.freeze(['handoff.patch', ...SQUIRREL_OVERLAYS.filter(name => name.endsWith('.patch'))])
const SQUIRREL_RECEIPT_SCHEMA = 2
function validateOverlays(overlays, expected) {
  if (!overlays || typeof overlays !== 'object' || Object.keys(overlays).length !== expected.length ||
      expected.some(name => !Object.hasOwn(overlays, name) || typeof overlays[name] !== 'string' || !/^[a-f0-9]{64}$/.test(overlays[name])))
    throw new Error('missing or invalid frozen native overlays')
}

function frozenInputs(value, overlays, patches, binary) {
  validateOverlays(value.overlays, overlays)
  if (!patches) {
    if (value.patchOrder !== undefined) throw new Error(`unexpected legacy ${binary} patch order`)
    return { overlays: { ...value.overlays } }
  }
  const order = value.patchOrder
  if (!Array.isArray(order) || order.length !== patches.length || patches.some((patch, index) => order[index] !== patch))
    throw new Error(`missing or invalid frozen ${binary} patch order`)
  return { overlays: { ...value.overlays }, patchOrder: [...patches] }
}

// Packaging and installed-helper maintenance consume the same frozen formats.
function validateShipItInputs(value, allowLegacy = false) {
  const schema = value?.schema
  if (schema === SHIPIT_RECEIPT_SCHEMA)
    return frozenInputs(value, SHIPIT_OVERLAYS, SHIPIT_PATCH_ORDER, 'ShipIt')
  if (allowLegacy && schema === 2)
    return frozenInputs(value, LEGACY_SHIPIT_OVERLAYS, LEGACY_SHIPIT_PATCH_ORDER, 'ShipIt')
  if (allowLegacy && schema === 1) {
    let expected = LEGACY_SHIPIT_OVERLAYS
    if (!Object.hasOwn(value.overlays || {}, 'persistent.h'))
      expected = Object.hasOwn(value.overlays || {}, 'metadata.patch') ? PRE_PERSISTENCE_SHIPIT_OVERLAYS : INITIAL_RETIREMENT_OVERLAYS
    return frozenInputs(value, expected, undefined, 'ShipIt')
  }
  throw new Error('missing or invalid frozen ShipIt evidence')
}

function validateSquirrelInputs(value, helper, allowLegacy = false) {
  if (!helper?.overlays || ![1, 2, SHIPIT_RECEIPT_SCHEMA].includes(helper.schema))
    throw new Error('missing or invalid frozen ShipIt evidence')
  if (value?.schema === SQUIRREL_RECEIPT_SCHEMA && helper.schema === SHIPIT_RECEIPT_SCHEMA)
    return frozenInputs(value, SQUIRREL_OVERLAYS, SQUIRREL_PATCH_ORDER, 'Squirrel')
  if (!allowLegacy || value?.schema !== 1) throw new Error('missing or invalid frozen Squirrel evidence')
  let expected = SUCCESSOR_SQUIRREL_OVERLAYS
  if (helper.schema === 1 && !Object.hasOwn(helper.overlays, 'persistent.h')) {
    if (!Object.hasOwn(helper.overlays, 'metadata.patch')) expected = INITIAL_SQUIRREL_OVERLAYS
    else if (!Object.hasOwn(value.overlays || {}, 'successor.patch')) expected = INTERACTIVE_SQUIRREL_OVERLAYS
  }
  return frozenInputs(value, expected, undefined, 'Squirrel')
}
module.exports = {
  SHIPIT_OVERLAYS, SHIPIT_PATCH_ORDER, SHIPIT_RECEIPT_SCHEMA, LEGACY_SHIPIT_OVERLAYS, LEGACY_SHIPIT_PATCH_ORDER,
  SQUIRREL_OVERLAYS, SQUIRREL_PATCH_ORDER, SQUIRREL_RECEIPT_SCHEMA, validateSquirrelInputs, validateShipItInputs,
}
