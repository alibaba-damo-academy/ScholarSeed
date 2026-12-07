interface FrozenInputs {
  overlays: Record<string, string>
  patchOrder?: string[]
}
declare const overlays: {
  SHIPIT_OVERLAYS: readonly string[]
  SHIPIT_PATCH_ORDER: readonly string[]
  SHIPIT_RECEIPT_SCHEMA: number
  LEGACY_SHIPIT_OVERLAYS: readonly string[]
  LEGACY_SHIPIT_PATCH_ORDER: readonly string[]
  SQUIRREL_OVERLAYS: readonly string[]
  SQUIRREL_PATCH_ORDER: readonly string[]
  SQUIRREL_RECEIPT_SCHEMA: number
  validateSquirrelInputs(value: unknown, helper: { schema: number; overlays: object }, allowLegacy?: boolean): FrozenInputs
  validateShipItInputs(value: unknown, allowLegacy?: boolean): FrozenInputs
}
export = overlays
