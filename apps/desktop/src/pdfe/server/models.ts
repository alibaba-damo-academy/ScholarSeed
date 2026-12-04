import {
  PREVIEW_MODELS,
  PREVIEW_MODEL_SAMPLE,
  type PreviewModelPolicy,
} from '../../renderer/src/features/settings/scenarios/profiles.ts'
import { randomUUID } from 'node:crypto'
import type { PersonalApiProfilesResp, ModelProvidersResp } from '../../renderer/src/api.ts'

export class PreviewModelError extends Error {
  readonly status: number
  constructor(code: string, status: number) {
    super(code)
    this.status = status
  }
}

export class PreviewModels {
  private readonly mode: PreviewModelPolicy['read']
  private readonly document: PersonalApiProfilesResp
  private disposed = false
  private readonly pending = new Set<() => void>()

  constructor(policy: PreviewModelPolicy = { read: 'empty' }) {
    this.mode = policy.read
    this.document = {
      path: PREVIEW_MODELS.logicalPath,
      profiles:
        policy.read === 'empty' || policy.read === 'failed'
          ? []
          : [
              {
                ...structuredClone(PREVIEW_MODEL_SAMPLE),
                id: `personal-${randomUUID().replace(/-/g, '')}`,
              },
            ],
      enabled_profile_ids: [],
    }
  }

  hasProfile(id: string): boolean {
    return !this.disposed && this.document.profiles.some((profile) => profile.id === id)
  }

  providers(): ModelProvidersResp {
    return { providers: [] }
  }

  async read(signal?: AbortSignal): Promise<PersonalApiProfilesResp> {
    if (this.disposed || signal?.aborted) throw new PreviewModelError(PREVIEW_MODELS.disposed, 410)
    if (this.mode === 'failed') throw new PreviewModelError(PREVIEW_MODELS.readFailure, 503)
    if (this.mode === 'delayed') {
      await new Promise<void>((resolve, reject) => {
        const finish = (cancelled: boolean): void => {
          clearTimeout(timer)
          this.pending.delete(cancel)
          signal?.removeEventListener('abort', cancel)
          if (cancelled) reject(new PreviewModelError(PREVIEW_MODELS.disposed, 410))
          else resolve()
        }
        const cancel = (): void => finish(true)
        const timer = setTimeout(() => finish(false), PREVIEW_MODELS.delayMs)
        this.pending.add(cancel)
        signal?.addEventListener('abort', cancel, { once: true })
      })
    }
    if (this.disposed || signal?.aborted) throw new PreviewModelError(PREVIEW_MODELS.disposed, 410)
    return structuredClone(this.document)
  }

  dispose(): void {
    this.disposed = true
    for (const cancel of this.pending) cancel()
    this.pending.clear()
  }
}
