---
name: webmcp
description: Discover and invoke live page tools in a bound ScholarSeed Desktop renderer for development and evaluation.
---

Bind the authorized renderer using [desktop-control](../desktop-control/SKILL.md). Use [the page adapter](./scripts/page.mjs) from the Playwright host. Discover the current inventory, expose only authorized schemas to the Driver, and invoke its selection on the original page. Discard the discovery after any project, document or window change. Preserve a sanitized receipt and observe the actual UI separately. Missing APIs, stale selections and ambiguous names are reportable failures.
