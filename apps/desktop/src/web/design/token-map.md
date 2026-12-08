<a id="deeprd-to-veda-token-mapping"></a>
# DeepRD-to-Veda Token Mapping

This page maps the sources used in the initial migration; it is not the current token inventory or a
styling-stack specification. During development, first read the [visual foundations specification](../../../docs/design/foundations.md),
then inspect the actual `design/*.css` files and [generated inventory](../../../docs/_generated/tokens.md).
“Migrated” in the table records the initial handling; it does not prove that values still match their
sources, fully cover current variables, or that themes have passed real-device acceptance.

`styles.css` currently imports Tailwind, and Desktop PostCSS uses `@tailwindcss/postcss`.
Do not carry forward the initial decision not to introduce Tailwind, and do not treat this as
authorization to re-import an entire vendor theme.

<a id="initial-migration-rules"></a>
## Initial Migration Rules

- Migrate DeepRD `--ds-*` uniformly to this project’s `--*`.
- Rewrite the DeepRD `.dark` theme entry uniformly as this project’s `:root[data-theme='dark']`.
- New code may use `--*` only; do not add new `--ds-*` tokens.
- Tailwind `@theme`, `@plugin`, and `@custom-variant` from the source were not migrated initially; current styling rules are owned by the visual foundations specification.
- Deferring the source `markdown.css` was an initial scope record; it does not mean all Markdown rendering capabilities remain unimplemented today.

<a id="special-mappings"></a>
## Special Mappings

| DeepRD token | Veda token | Source file | Target file | Status | Notes |
| --- | --- | --- | --- | --- | --- |
| `--z-*` | `--z-*` | `platform_frontend/src/styles/z-index-variables.css` | `design/zindex.css` | Migrated | Removed Tailwind `@theme` and used ordinary CSS variables |
| Tailwind `@theme` | - | `platform_frontend/src/styles/theme.css` | - | Not migrated initially | Tailwind is now integrated; this does not authorize restoring the entire source theme |
| `markdown.css` | - | `platform_frontend/src/styles/markdown.css` | - | Migration deferred | Revisit when product pages need unified Markdown rendering |

<a id="initial-token-mapping-snapshot"></a>
## Initial Token Mapping Snapshot

| DeepRD token | Veda token | Source file | Target file | Status | Notes |
| --- | --- | --- | --- | --- | --- |
| `--ds-accent-bg-default` | `--accent-bg-default` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-accent-light-bg-default` | `--accent-light-bg-default` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-accent-light-border` | `--accent-light-border` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-accent-text-primary` | `--accent-text-primary` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Removed | Removed after all consumers were retired |
| `--ds-bg-component` | `--bg-component` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-bg-gray-active` | `--bg-gray-active` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-bg-gray-active-transparent` | `--bg-gray-active-transparent` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-bg-gray-default` | `--bg-gray-default` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-bg-gray-default-transparent` | `--bg-gray-default-transparent` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-bg-gray-hover` | `--bg-gray-hover` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-bg-gray-hover-transparent` | `--bg-gray-hover-transparent` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-bg-gray-light-default` | `--bg-gray-light-default` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-bg-mask` | `--bg-mask` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-bg-page` | `--bg-page` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-bg-white-active` | `--bg-white-active` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-bg-white-active-transparent` | `--bg-white-active-transparent` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-bg-white-default` | `--bg-white-default` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-bg-white-disable` | `--bg-white-disable` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-bg-white-hover` | `--bg-white-hover` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-bg-white-hover-transparent` | `--bg-white-hover-transparent` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-border-brand` | `--border-brand` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-border-default` | `--border-default` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-border-width-1` | `--border-width-1` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-border-width-2` | `--border-width-2` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-border-width-3` | `--border-width-3` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-brand-1` | `--brand-1` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-brand-10` | `--brand-10` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-brand-2` | `--brand-2` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-brand-3` | `--brand-3` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-brand-4` | `--brand-4` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-brand-5` | `--brand-5` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-brand-6` | `--brand-6` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-brand-7` | `--brand-7` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-brand-8` | `--brand-8` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-brand-9` | `--brand-9` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-brand-bg-active` | `--brand-bg-active` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-brand-bg-default` | `--brand-bg-default` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-brand-bg-disabled` | `--brand-bg-disabled` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-brand-bg-hover` | `--brand-bg-hover` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-brand-light-bg-active` | `--brand-light-bg-active` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-brand-light-bg-default` | `--brand-light-bg-default` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-brand-light-bg-hover` | `--brand-light-bg-hover` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-brand-light-border` | `--brand-light-border` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-brand-text-placeholder` | `--brand-text-placeholder` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-brand-text-primary` | `--brand-text-primary` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-divider-default` | `--divider-default` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-error-1` | `--error-1` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-error-10` | `--error-10` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-error-2` | `--error-2` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-error-3` | `--error-3` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-error-4` | `--error-4` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-error-5` | `--error-5` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-error-6` | `--error-6` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-error-7` | `--error-7` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-error-8` | `--error-8` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-error-9` | `--error-9` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-error-bg-active` | `--error-bg-active` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-error-bg-default` | `--error-bg-default` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-error-bg-disabled` | `--error-bg-disabled` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-error-bg-hover` | `--error-bg-hover` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-error-light-bg-active` | `--error-light-bg-active` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-error-light-bg-default` | `--error-light-bg-default` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-error-light-bg-hover` | `--error-light-bg-hover` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-error-light-border` | `--error-light-border` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-error-text-placeholder` | `--error-text-placeholder` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-error-text-primary` | `--error-text-primary` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-fill-1` | `--fill-1` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-fill-10` | `--fill-10` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-fill-2` | `--fill-2` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-fill-3` | `--fill-3` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-fill-4` | `--fill-4` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-fill-5` | `--fill-5` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-fill-6` | `--fill-6` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-fill-7` | `--fill-7` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-fill-8` | `--fill-8` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-fill-9` | `--fill-9` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-focus-brand` | `--focus-brand` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-focus-default` | `--focus-default` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-focus-error` | `--focus-error` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-focus-ring` | `--focus-ring` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-font-body-lv1` | `--font-body-lv1` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-font-body-lv2` | `--font-body-lv2` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-font-caption` | `--font-caption` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-font-code` | `--font-code` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-font-display-lv1` | `--font-display-lv1` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-font-display-lv2` | `--font-display-lv2` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-font-display-lv3` | `--font-display-lv3` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-font-display-lv4` | `--font-display-lv4` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-font-headline` | `--font-headline` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-font-main` | `--font-main` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-font-serif` | `--font-serif` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-font-subhead` | `--font-subhead` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-font-title` | `--font-title` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-fw-light` | `--fw-light` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-fw-medium` | `--fw-medium` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-fw-regular` | `--fw-regular` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-gradient-1` | `--gradient-1` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-gradient-10` | `--gradient-10` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-gradient-2` | `--gradient-2` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-gradient-3` | `--gradient-3` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-gradient-4` | `--gradient-4` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-gradient-5` | `--gradient-5` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-gradient-6` | `--gradient-6` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-gradient-7` | `--gradient-7` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-gradient-8` | `--gradient-8` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-gradient-9` | `--gradient-9` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-gradient-bg-default` | `--gradient-bg-default` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-gradient-bg-disable` | `--gradient-bg-disable` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-gradient-bg-hover` | `--gradient-bg-hover` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-gradient-bg-press` | `--gradient-bg-press` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-gradient-border` | `--gradient-border` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-gradient-light-bg` | `--gradient-light-bg` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-gradient-text-highlight-1` | `--gradient-text-highlight-1` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-gradient-text-highlight-2` | `--gradient-text-highlight-2` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-gradient-text-loading` | `--gradient-text-loading` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-help-1` | `--help-1` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-help-10` | `--help-10` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-help-2` | `--help-2` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-help-3` | `--help-3` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-help-4` | `--help-4` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-help-5` | `--help-5` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-help-6` | `--help-6` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-help-7` | `--help-7` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-help-8` | `--help-8` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-help-9` | `--help-9` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-help-bg-active` | `--help-bg-active` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-help-bg-default` | `--help-bg-default` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-help-bg-disabled` | `--help-bg-disabled` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-help-bg-hover` | `--help-bg-hover` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-help-light-bg-active` | `--help-light-bg-active` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-help-light-bg-default` | `--help-light-bg-default` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-help-light-bg-hover` | `--help-light-bg-hover` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-help-light-border` | `--help-light-border` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-help-text-placeholder` | `--help-text-placeholder` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-help-text-primary` | `--help-text-primary` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-icon-10` | `--icon-10` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-icon-6` | `--icon-6` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-icon-7` | `--icon-7` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-icon-8` | `--icon-8` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-icon-9` | `--icon-9` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-icon-fill-default` | `--icon-fill-default` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-icon-outline-default` | `--icon-outline-default` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-icon-outline-muted` | `--icon-outline-muted` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-lh-body-lv1` | `--lh-body-lv1` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-lh-body-lv2` | `--lh-body-lv2` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-lh-caption` | `--lh-caption` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-lh-display-lv1` | `--lh-display-lv1` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-lh-display-lv2` | `--lh-display-lv2` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-lh-display-lv3` | `--lh-display-lv3` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-lh-display-lv4` | `--lh-display-lv4` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-lh-headline` | `--lh-headline` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-lh-subhead` | `--lh-subhead` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-lh-title` | `--lh-title` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-line-1` | `--line-1` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-line-10` | `--line-10` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-line-2` | `--line-2` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-line-3` | `--line-3` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-line-4` | `--line-4` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-line-5` | `--line-5` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-line-6` | `--line-6` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-line-7` | `--line-7` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-line-8` | `--line-8` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-line-9` | `--line-9` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-link` | `--link` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-link-active` | `--link-active` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-link-disabled` | `--link-disabled` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-link-hover` | `--link-hover` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-notice-1` | `--notice-1` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-notice-10` | `--notice-10` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-notice-2` | `--notice-2` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-notice-3` | `--notice-3` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-notice-4` | `--notice-4` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-notice-5` | `--notice-5` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-notice-6` | `--notice-6` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-notice-7` | `--notice-7` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-notice-8` | `--notice-8` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-notice-9` | `--notice-9` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-notice-bg-active` | `--notice-bg-active` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-notice-bg-default` | `--notice-bg-default` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-notice-bg-disabled` | `--notice-bg-disabled` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-notice-bg-hover` | `--notice-bg-hover` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-notice-light-bg-active` | `--notice-light-bg-active` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-notice-light-bg-default` | `--notice-light-bg-default` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-notice-light-bg-hover` | `--notice-light-bg-hover` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-notice-light-border` | `--notice-light-border` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-notice-text-placeholder` | `--notice-text-placeholder` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-notice-text-primary` | `--notice-text-primary` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-other-balloon` | `--other-balloon` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-other-mask` | `--other-mask` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-other-overlay-1` | `--other-overlay-1` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-other-overlay-2` | `--other-overlay-2` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-other-overlay-3` | `--other-overlay-3` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-other-white-overlay-1` | `--other-white-overlay-1` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-radius-1` | `--radius-1` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-radius-10` | `--radius-10` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-radius-12` | `--radius-12` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-radius-2` | `--radius-2` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-radius-3` | `--radius-3` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-radius-4` | `--radius-4` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-radius-6` | `--radius-6` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-radius-8` | `--radius-8` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-radius-circle` | `--radius-circle` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-shadow-1-center` | `--shadow-1-center` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-shadow-1-down` | `--shadow-1-down` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-shadow-1-left` | `--shadow-1-left` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-shadow-1-right` | `--shadow-1-right` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-shadow-1-up` | `--shadow-1-up` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-shadow-2-center` | `--shadow-2-center` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-shadow-2-down` | `--shadow-2-down` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-shadow-2-left` | `--shadow-2-left` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-shadow-2-right` | `--shadow-2-right` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-shadow-2-up` | `--shadow-2-up` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-shadow-3-center` | `--shadow-3-center` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-shadow-3-down` | `--shadow-3-down` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-shadow-3-left` | `--shadow-3-left` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-shadow-3-right` | `--shadow-3-right` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-shadow-3-up` | `--shadow-3-up` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-shadow-aidialog-1` | `--shadow-aidialog-1` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-shadow-aidialog-2` | `--shadow-aidialog-2` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-space-0` | `--space-0` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-space-1` | `--space-1` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-space-2` | `--space-2` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-space-3` | `--space-3` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-space-4` | `--space-4` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-space-5` | `--space-5` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-space-6` | `--space-6` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-static-black` | `--static-black` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-static-transparent` | `--static-transparent` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-static-white` | `--static-white` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-success-1` | `--success-1` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-success-10` | `--success-10` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-success-2` | `--success-2` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-success-3` | `--success-3` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-success-4` | `--success-4` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-success-5` | `--success-5` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-success-6` | `--success-6` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-success-7` | `--success-7` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-success-8` | `--success-8` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-success-9` | `--success-9` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-success-bg-active` | `--success-bg-active` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-success-bg-default` | `--success-bg-default` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-success-bg-disabled` | `--success-bg-disabled` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-success-bg-hover` | `--success-bg-hover` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-success-light-bg-active` | `--success-light-bg-active` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-success-light-bg-default` | `--success-light-bg-default` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-success-light-bg-hover` | `--success-light-bg-hover` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-success-light-border` | `--success-light-border` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-success-text-placeholder` | `--success-text-placeholder` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-success-text-primary` | `--success-text-primary` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-text-1` | `--text-1` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-text-10` | `--text-10` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-text-2` | `--text-2` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-text-3` | `--text-3` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-text-4` | `--text-4` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-text-5` | `--text-5` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-text-6` | `--text-6` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-text-7` | `--text-7` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-text-8` | `--text-8` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-text-9` | `--text-9` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-text-disabled` | `--text-disabled` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-text-highlight` | `--text-highlight` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-text-placeholder` | `--text-placeholder` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-text-primary` | `--text-primary` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-text-secondary` | `--text-secondary` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-text-tertiary` | `--text-tertiary` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-warning-1` | `--warning-1` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-warning-10` | `--warning-10` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-warning-2` | `--warning-2` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-warning-3` | `--warning-3` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-warning-4` | `--warning-4` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-warning-5` | `--warning-5` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-warning-6` | `--warning-6` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-warning-7` | `--warning-7` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-warning-8` | `--warning-8` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-warning-9` | `--warning-9` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-warning-bg-active` | `--warning-bg-active` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-warning-bg-default` | `--warning-bg-default` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-warning-bg-disabled` | `--warning-bg-disabled` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-warning-bg-hover` | `--warning-bg-hover` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-warning-light-bg-active` | `--warning-light-bg-active` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-warning-light-bg-default` | `--warning-light-bg-default` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-warning-light-bg-hover` | `--warning-light-bg-hover` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-warning-light-border` | `--warning-light-border` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-warning-text-placeholder` | `--warning-text-placeholder` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
| `--ds-warning-text-primary` | `--warning-text-primary` | `platform_frontend/src/styles/token.css` | `design/tokens.css` | Migrated | Value retained from DeepRD |
