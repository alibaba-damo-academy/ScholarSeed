import type { AccountProfile } from '../../renderer/src/account.ts'
import type { AuthUser } from '../../renderer/src/app/api/auth.ts'

import {
  PREVIEW_CREDITS,
  type PreviewAccountBootstrap,
  type PreviewAccountMode,
} from '../bridge/accounts.ts'

interface AccountResponse {
  status: number
  body: AccountProfile | { code: string }
}

const ACCOUNT_DELAY_MS = 2_000
const ACCOUNT_HTTP = { ready: 200, unauthorized: 401, disposed: 410, unavailable: 503 } as const
const ACCOUNT_DISPOSED = 'preview_account_disposed'
const ACCOUNT_CAPABILITY_PREFIX = 'preview-account:'
const ACCOUNT_NAME = '模拟协作账号（非真实用户）'
const ACCOUNT_EMAIL = 'preview@example.invalid'

export class PreviewAccount {
  private readonly capability: string | null
  private disposed = false
  private waits = new Set<{
    timer: ReturnType<typeof setTimeout>
    resolve: (completed: boolean) => void
  }>()

  constructor(
    private readonly instance: string,
    private readonly mode: PreviewAccountMode
  ) {
    this.capability =
      mode === 'anonymous' || mode === 'no-base'
        ? null
        : ACCOUNT_CAPABILITY_PREFIX + crypto.randomUUID()
  }

  bootstrap(): PreviewAccountBootstrap {
    return { instance: this.instance, mode: this.mode, capability: this.capability }
  }

  identity(): AuthUser & AccountProfile {
    return {
      user_id: ACCOUNT_CAPABILITY_PREFIX + this.instance,
      email: ACCOUNT_EMAIL,
      auth: !this.disposed && this.capability !== null,
      display_name: ACCOUNT_NAME,
      nickname: ACCOUNT_NAME,
    }
  }

  authorizes(authorization?: string): boolean {
    return (
      !this.disposed && this.capability !== null && authorization === `Bearer ${this.capability}`
    )
  }

  async profile(authorization?: string): Promise<AccountResponse> {
    if (this.disposed) return { status: ACCOUNT_HTTP.disposed, body: { code: ACCOUNT_DISPOSED } }
    if (!this.authorizes(authorization))
      return { status: ACCOUNT_HTTP.unauthorized, body: { code: 'unauthorized' } }
    if (this.mode === 'failed')
      return { status: ACCOUNT_HTTP.unavailable, body: { code: 'preview_account_unavailable' } }
    if (this.mode === 'delayed') {
      const completed = await new Promise<boolean>((resolve) => {
        const wait = {
          timer: setTimeout(() => {
            this.waits.delete(wait)
            resolve(true)
          }, ACCOUNT_DELAY_MS),
          resolve,
        }
        this.waits.add(wait)
      })
      if (!completed || this.disposed)
        return { status: ACCOUNT_HTTP.disposed, body: { code: ACCOUNT_DISPOSED } }
    }
    const identity = this.identity()
    return {
      status: ACCOUNT_HTTP.ready,
      body: { user_id: identity.user_id, nickname: identity.nickname },
    }
  }

  async credits(authorization?: string): Promise<AccountResponse> {
    const response = await this.profile(authorization)
    if (this.disposed) return { status: ACCOUNT_HTTP.disposed, body: { code: ACCOUNT_DISPOSED } }
    return response.status === ACCOUNT_HTTP.ready
      ? { status: ACCOUNT_HTTP.unavailable, body: { code: PREVIEW_CREDITS.unavailableCode } }
      : response
  }

  dispose(): void {
    this.disposed = true
    for (const wait of this.waits) {
      clearTimeout(wait.timer)
      wait.resolve(false)
    }
    this.waits.clear()
  }
}
