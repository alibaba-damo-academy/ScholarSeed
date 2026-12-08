# Literature Center design

## Global library navigation

For [LIT-GLOBAL-OPEN-01](requirements.md#global-library-navigation), the workbench exposes a global navigation action through the [page tool bridge](../../../apps/desktop/src/web/shell/webmcp.ts). The [literature tool contribution](../../../apps/desktop/src/web/features/literature/tools.ts) opens the global collection without a project filter and reports the destination. The [global library list](../../../apps/desktop/src/web/features/literature/LiteratureList.tsx) presents the data and available actions; the [collection editor](../../../apps/desktop/src/web/features/literature/Collection.tsx) renames or moves collections and is not the global display entry. Catalogue persistence and project isolation are documented in [catalogue and project scope](../catalogue.md).

The [scenario baseline](../../../tests/evaluation/global-library/baseline.md) checks the receipt and the rendered destination separately. An empty collection needs a visible import entry. Verifying collection membership across populated projects requires its own confirmed expectation and distinguishable project data.
