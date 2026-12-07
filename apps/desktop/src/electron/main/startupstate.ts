import {
  INITIAL_STARTUP,
  SCHEMA_UPGRADE_REQUIRED,
  STARTUP_PHASE,
  type StartupSnapshot,
} from '../../common/contracts/startup.ts'

export class StartupState {
  private value: StartupSnapshot = INITIAL_STARTUP

  constructor(private readonly publish: (snapshot: StartupSnapshot) => void) {}

  snapshot(): StartupSnapshot {
    return this.value
  }

  begin(): number {
    this.update({
      generation: this.value.generation + 1,
      phase: STARTUP_PHASE.connecting,
      apiBase: null,
      error: null,
      retryable: false,
    })
    return this.value.generation
  }

  complete(generation: number, apiBase: string): void {
    if (generation !== this.value.generation) return
    const endpoint = new URL(apiBase)
    if (endpoint.protocol !== 'http:' || endpoint.hostname !== '127.0.0.1')
      throw new Error('startup_endpoint_invalid')
    this.update({ phase: STARTUP_PHASE.ready, apiBase, error: null, retryable: false })
  }

  fail(generation: number, error: string, retryable = true): void {
    if (generation !== this.value.generation) return
    // Closing a rejected backend can fail too; preserve the actionable cause.
    if (this.value.error === SCHEMA_UPGRADE_REQUIRED) return
    this.update({ phase: STARTUP_PHASE.failed, apiBase: null, error, retryable })
  }

  private update(patch: Partial<StartupSnapshot>): void {
    this.value = { ...this.value, ...patch, revision: this.value.revision + 1 }
    this.publish(this.value)
  }
}
