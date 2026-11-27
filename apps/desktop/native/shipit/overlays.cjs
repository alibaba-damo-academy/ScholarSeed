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
const SQUIRREL_OVERLAYS = [
  'readiness.h', 'readiness.m', 'readinesswait.h', 'readiness.patch',
  'observation.h',
  'binding.h', 'binding.patch', 'transfer.patch', 'interaction.patch',
  'successor.h', 'successor.m', 'successor.patch',
]
module.exports = { SHIPIT_OVERLAYS, SHIPIT_PATCH_ORDER, SHIPIT_RECEIPT_SCHEMA, LEGACY_SHIPIT_OVERLAYS, LEGACY_SHIPIT_PATCH_ORDER, SQUIRREL_OVERLAYS }
