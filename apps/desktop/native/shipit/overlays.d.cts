declare const overlays: {
  SHIPIT_OVERLAYS: readonly string[]
  SHIPIT_PATCH_ORDER: readonly string[]
  SHIPIT_RECEIPT_SCHEMA: number
  LEGACY_SHIPIT_OVERLAYS: readonly string[]
  LEGACY_SHIPIT_PATCH_ORDER: readonly string[]
  SQUIRREL_OVERLAYS: readonly string[]
  validateSquirrelInputs(overlays: unknown, helper: { schema: number; overlays: object }): void
  validateShipItInputs(value: unknown, allowLegacy?: boolean): void
}
export = overlays
