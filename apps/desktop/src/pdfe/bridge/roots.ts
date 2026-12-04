import type { createBrowserBridge } from '../../renderer/src/app/browser.ts'

export type PreviewRootScope = Parameters<
  ReturnType<typeof createBrowserBridge>['syncAuthorizedRoots']
>[0]
export const PREVIEW_ROOTS_PATH = '/__preview/roots'
export const PREVIEW_ROOT_MODES = { replace: 'replace', add: 'add' } as const
export type PreviewRootMode = (typeof PREVIEW_ROOT_MODES)[keyof typeof PREVIEW_ROOT_MODES]
const ROOT_SCOPES = { workspace: true, session: true, external: true } satisfies Record<
  PreviewRootScope,
  boolean
>
const VIRTUAL_PREFIX = '/preview/'

export function previewRootUpdate(
  value: unknown
): { scope: PreviewRootScope; roots: string[]; mode: PreviewRootMode } | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const { scope, roots, mode } = value as Record<string, unknown>
  if (
    typeof scope !== 'string' ||
    !Object.prototype.hasOwnProperty.call(ROOT_SCOPES, scope) ||
    (mode !== PREVIEW_ROOT_MODES.replace && mode !== PREVIEW_ROOT_MODES.add) ||
    !Array.isArray(roots) ||
    roots.some(
      (root) =>
        typeof root !== 'string' ||
        !root.startsWith(VIRTUAL_PREFIX) ||
        root.split('/').includes('..')
    )
  )
    return null
  return { scope: scope as PreviewRootScope, roots: [...roots] as string[], mode }
}
