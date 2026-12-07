---
name: pdfe
description: Locate, implement, or verify a ScholarSeed PDFE prototype scene and determine its mock initialization.
---

# PDFE Prototype Workflow

Read the [PDFE engineering guide](../../../apps/desktop/docs/work/pdfe.md) and [Desktop rules](../../../apps/desktop/AGENTS.md).
For scenario ownership or new Feature assembly, read the [Desktop Feature development guide](../../../apps/desktop/docs/architecture/feature.md).
Follow the catalog import to the owning Feature's `scenarios/` for single-domain scenes or to `src/pdfe/scenarios/` for cross-domain flows.

1. For a `PDFE-SCENE/1` reference, parse the JSON that follows it and match the exact `pageId` and `sceneId` in the [scene catalog](../../../apps/desktop/src/pdfe/catalog.ts). Treat labels and summaries as display text. Report missing or ambiguous IDs.
2. Follow the scene's configuration to its actual mock initialization in the [preview service](../../../apps/desktop/src/pdfe/server/service.ts) and any referenced seed. Separate initial data from interactions observed after launch.
3. For task routing, pass a JSON object with `intent` and `task` on standard input to `node --experimental-transform-types .agents/skills/pdfe/scripts/context.mjs` from the repository root. Add the known role, scope, page and scene IDs when available. Inspect the returned ownership and review requirements before any authorized write.
4. For authorized prototype work, reuse existing renderer and preview entry points and verify the requested scene and interactions. Record the precise scene reference and observed mock result.

## Product Entry and Shell Selection

- Start at the normal product entry. Trace the user action through the owning feature to the navigation state and the shell selected by [App](../../../apps/desktop/src/web/App.tsx). Identify the navigation and panels that should be present before the interaction. Apply the same check to dialogs and surface entries by following their origin and the action that opens them.
- Compare the expected shell with the Mock's effective `preferences.lastLocation` after scene-specific overrides in the [preview service](../../../apps/desktop/src/pdfe/server/service.ts). For a task opened from a project, use the project's [WorkbenchShell](../../../apps/desktop/src/web/shell/WorkbenchShell.tsx) and its assistant session state when that is what the product action opens. Verify the project and session association. The `conversation` view opens a different sidebar. Select it only when the intended product entry or documented isolation scope calls for that shell.
- Use a standalone host or a development entry only for its documented scope. Record the reason when a preview omits product navigation. A matching title, reuse of the target component, or a successful Mock response alone provides insufficient evidence for shell selection.
- For a catalog audit, enumerate each `pageId` and `sceneId` pair, including hidden entries and aliases. When an entry resolves to the wrong shell, check siblings that share its target, origin, or initialization path. Record the expected product entry, effective Mock location, actual shell, and any unresolved scope. For authorized changes, verify both the surrounding navigation and the intended interaction in the PDFE renderer. Report source and Mock checks separately from renderer observations.

Use [review](../review/SKILL.md) for read-only review and [implementation](../implementation/SKILL.md) for a change to real product behavior.
