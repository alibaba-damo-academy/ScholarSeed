# Desktop Feature Development

## Scope / Non-goals

A Feature delivers a user-facing capability through the Desktop renderer. It may contribute
several actions, panels, settings pages or viewers. Workbench is itself a Feature and owns tabs,
document sessions and viewer lifetime. Desktop currently assembles Features at build time.
Runtime extension installation and backend plugin protocols are outside this contract.

## Source of truth

| Responsibility | Current path under Desktop |
| --- | --- |
| Product HTML, React entry and shell selection | [src/web](../../src/web), including [main.tsx](../../src/web/main.tsx) and [App.tsx](../../src/web/App.tsx) |
| Product assembly, host adapters and shared shell | [web/app](../../src/web/app), [web/shell](../../src/web/shell) |
| Contributed capabilities and their tests | [web/features](../../src/web/features), [web/contracts](../../src/web/contracts) |
| Shared UI, styles and assets | [web/components](../../src/web/components), [web/design](../../src/web/design), [web/assets](../../src/web/assets), [web/public](../../src/web/public) |
| Native windows, IPC handlers and allowlisted bridge | [electron/main](../../src/electron/main), [electron/preload](../../src/electron/preload) |
| Cross-environment contracts and shared logic | [src/common](../../src/common) |
| PDFE catalog, browser UI, bridge and Node service | [src/pdfe](../../src/pdfe) |
| Desktop journeys, PDFE acceptance and shared test support | [tests/e2e](../../tests/e2e), [tests/pdfe](../../tests/pdfe), [tests/helpers](../../tests/helpers) |
| Distribution inputs and implementations | [distribution](../../distribution), organized into `native/`, `runtime/`, `updater/` and `resources/` |

Use the existing [Feature contract](../../src/web/contracts/features.ts),
[composition root](../../src/web/app/composition.tsx) and [PDFE catalog](../../src/pdfe/catalog.ts).

## Current / Required / Gap / Advisory

- **current**. Search contributes project navigation, a top-bar action and a workbench-scoped surface
  from one [product module](../../src/web/features/search/feature.tsx). Its [scenario data](../../src/web/features/search/scenarios/index.ts)
  enters PDFE through the catalog, and its [domain tests](../../src/web/features/search/tests) live beside the implementation.
- **required**. Place new contributions in the owning Feature's `feature.tsx`. Use
  `features/<domain>/tests/` for domain tests and dedicated fixtures, with `tests/fixtures/`
  inside that Feature when useful. Keep single-domain scene definitions and samples in
  `features/<domain>/scenarios/`. Use [PDFE scenarios](../../src/pdfe/scenarios) to compose
  cross-domain flows.
- **gap**. Some existing Features expose individual contributions or share legacy renderer
  services. A new Feature uses the contribution contract and keeps its own domain logic local.
- **advisory**. Start with one domain directory and the files the capability needs. Split subdomains
  when they have an independent contribution, lifecycle or consumer.

## Ownership / Dependency

1. Trace the normal user entry to the owning Feature, shell and slot. Reuse a slot declared by
   the contract. The Feature supplies the action, view or capability, the composition root selects
   and orders modules, and the Shell selects the location. When a slot must grow, define the
   consumers, defaults, order and conflict handling in the contract. Keep domain dispatch out
   of the Shell and composition root.
2. Keep transient state in the view and shared domain state in the Feature. Use existing contracts
   for coordination across domains. Place domain query, cancellation and mapping under the Feature
   and use the shared HTTP/SSE client for transport. Access system capabilities through a narrow
   renderer contract, wired by the host and implemented behind Electron main and preload.
3. Keep teardown with the owner of each effect. Search removes its keyboard listener on unmount
   in [Contribution.tsx](../../src/web/features/search/Contribution.tsx). Cancel pending reads or
   subscriptions when their owning context exits. Workbench controls viewer visibility and release
   using the [viewer lifecycle contract](ownership.md#workbench-residency-and-resource-release). Verify that withdrawing
   a module withdraws its contributions and effects, and restoring it yields one of each.
4. Register preview declarations explicitly in the PDFE catalog, using stable `pageId` and
   `sceneId` identities. Keep shared scenario data readable by both the browser and Node without
   loading React UI, DOM or Electron. Give each instance its own mutable state through the existing
   preview service. Start from the real App and Shell, replace external responses at the mock
   boundary, then interact through the normal UI. See [PDFE assembly and isolation](preview.md).
5. Product code and PDFE may consume pure contracts. Product code must exclude PDFE and
   Feature scenario dependencies, and both runtimes must exclude test dependencies.
   Tests may import the domain's scenario data. Reuse the [shared controls](../design/components.md)
   through the UI barrel and keep product and PDFE console copy with their respective locales.

## Enforced by

Run `pnpm ops ci check docs desktop` for direct dependency and placement rules. It checks that
Feature tests and fixtures with the existing suffixes live in the owning `tests/`, that
Features do not import the composition root, and that product sources do not import PDFE or
scenarios. It also checks test dependencies, common host imports and direct browser imports of
the PDFE server. The source scan handles local statically named dependencies. It cannot establish
contribution semantics or the behavior of computed runtime loads.

After building, run `pnpm ops ci check preview-bundle` and use the [build module inventory](../../scripts/ci/bundle.mjs)
to verify that PDFE modules and scenario data stay out of Electron and Web. Verify the user
entry and cleanup in real Desktop, and the scene in native PDFE. Start with the
[assembly exercise](../quality/testing.md#feature-assembly-exercise) for a runnable example.

## Update triggers

Update this guide when the contribution contract, directory ownership or enforcement changes.
Keep slot declarations, scenario identities and inventories in their owning source.

## Stop condition

Follow the contribution from the normal user entry through registration, dependencies and teardown.
Record separate evidence for the product window, native PDFE and the production module inventory.
