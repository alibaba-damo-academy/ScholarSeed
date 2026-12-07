const fs = require('node:fs')
const path = require('node:path')
const { sha256 } = require('../../../scripts/shared/digest.cjs')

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
function overlayMap(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function validateOverlays(overlays, expected, binary) {
  if (!overlayMap(overlays) || Object.keys(overlays).length !== expected.length ||
      expected.some(name => !Object.hasOwn(overlays, name) || typeof overlays[name] !== 'string' || !/^[a-f0-9]{64}$/.test(overlays[name])))
    throw new Error(`missing or invalid frozen ${binary} overlays`)
}

function frozenInputs(value, overlays, patches, binary) {
  validateOverlays(value.overlays, overlays, binary)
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
    if (!overlayMap(value.overlays)) throw new Error('missing or invalid frozen ShipIt overlays')
    let expected = LEGACY_SHIPIT_OVERLAYS
    if (!Object.hasOwn(value.overlays, 'persistent.h'))
      expected = Object.hasOwn(value.overlays, 'metadata.patch') ? PRE_PERSISTENCE_SHIPIT_OVERLAYS : INITIAL_RETIREMENT_OVERLAYS
    return frozenInputs(value, expected, undefined, 'ShipIt')
  }
  throw new Error('missing or invalid frozen ShipIt evidence')
}

function validateSquirrelInputs(value, helper, allowLegacy = false) {
  if (!overlayMap(helper?.overlays) || ![1, 2, SHIPIT_RECEIPT_SCHEMA].includes(helper.schema))
    throw new Error('missing or invalid frozen ShipIt evidence')
  if (value?.schema === SQUIRREL_RECEIPT_SCHEMA && helper.schema === SHIPIT_RECEIPT_SCHEMA)
    return frozenInputs(value, SQUIRREL_OVERLAYS, SQUIRREL_PATCH_ORDER, 'Squirrel')
  if (!allowLegacy || value?.schema !== 1) throw new Error('missing or invalid frozen Squirrel evidence')
  if (!overlayMap(value.overlays)) throw new Error('missing or invalid frozen Squirrel overlays')
  let expected = SUCCESSOR_SQUIRREL_OVERLAYS
  if (helper.schema === 1 && !Object.hasOwn(helper.overlays, 'persistent.h')) {
    if (!Object.hasOwn(helper.overlays, 'metadata.patch')) expected = INITIAL_SQUIRREL_OVERLAYS
    else if (!Object.hasOwn(value.overlays, 'successor.patch')) expected = INTERACTIVE_SQUIRREL_OVERLAYS
  }
  return frozenInputs(value, expected, undefined, 'Squirrel')
}

async function stageNativeOverlays(directory, source, command, { binary, overlays, patchOrder, header }) {
  const [primary, ...remaining] = patchOrder
  const expected = overlays.filter(name => name.endsWith('.patch'))
  if (!primary?.endsWith('.patch') || overlays.includes(primary) ||
      remaining.length !== expected.length || remaining.some((name, index) => name !== expected[index]))
    throw new Error(`invalid ${binary} build patch order`)
  const stage = async name => {
    const filename = path.join(directory, name)
    fs.copyFileSync(path.join(__dirname, name), filename)
    return sha256(filename)
  }
  // Older receipts freeze the primary patch and header under separate digest fields.
  const patchSha256 = await stage(primary)
  const headerSha256 = await stage(header)
  const digests = {}
  for (const name of overlays) digests[name] = await stage(name)
  for (const name of patchOrder)
    command('/usr/bin/patch', ['--batch', '--fuzz=0', '-p1', '-i', path.join(directory, name)], directory, source)
  return { patchSha256, headerSha256, overlays: digests, patchOrder }
}

module.exports = {
  SHIPIT_OVERLAYS, SHIPIT_PATCH_ORDER, SHIPIT_RECEIPT_SCHEMA, LEGACY_SHIPIT_OVERLAYS, LEGACY_SHIPIT_PATCH_ORDER,
  SQUIRREL_OVERLAYS, SQUIRREL_PATCH_ORDER, SQUIRREL_RECEIPT_SCHEMA, validateSquirrelInputs, validateShipItInputs, stageNativeOverlays,
}
