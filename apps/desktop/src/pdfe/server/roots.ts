import { PREVIEW_ROOT_MODES, previewRootUpdate, type PreviewRootScope } from '../bridge/roots.ts'

type PreviewRootResolvers = Record<PreviewRootScope, () => readonly string[]>

export class PreviewRoots {
  private readonly granted = new Map<PreviewRootScope, Set<string>>()
  private disposed = false

  constructor(private readonly resolvers: PreviewRootResolvers) {}

  update(value: unknown): boolean {
    const update = previewRootUpdate(value)
    if (this.disposed || !update) return false
    const { scope: key, roots, mode } = update
    const allowed = new Set(this.resolvers[key]())
    if (roots.some((root) => !allowed.has(root))) return false
    const next = mode === PREVIEW_ROOT_MODES.add ? this.read(key) : []
    this.granted.set(key, new Set([...next, ...roots]))
    return true
  }

  read(scope: PreviewRootScope): string[] {
    if (this.disposed) return []
    const allowed = new Set(this.resolvers[scope]())
    return [...(this.granted.get(scope) ?? [])].filter((root) => allowed.has(root))
  }

  counts(): Record<PreviewRootScope, number> {
    return Object.fromEntries(
      Object.keys(this.resolvers).map((scope) => [
        scope,
        this.read(scope as PreviewRootScope).length,
      ])
    ) as Record<PreviewRootScope, number>
  }

  dispose(): void {
    this.disposed = true
    this.granted.clear()
  }
}
