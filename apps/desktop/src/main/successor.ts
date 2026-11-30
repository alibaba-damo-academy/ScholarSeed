import { EventEmitter } from 'node:events'
import {
  SQUIRREL_INTERACTION_HEADER,
  type SquirrelBinding,
  type SquirrelUpdater,
} from './squirrel.ts'

export interface SuccessorBridge {
  prepareSuccessor(
    url: string,
    alternate: boolean,
    callback: (error: string | null) => void
  ): number
  prepareInteractiveSuccessor?: SuccessorBridge['prepareSuccessor']
  commitSuccessor?(handle: number, binding: string, admit: () => void): void
  supportsInstallAdmission?(): boolean
  disposeSuccessor(handle: number): void
}

/** The native successor reports an empty check as an error. Only a ready download succeeds. */
export class SuccessorUpdater
  extends EventEmitter<{ error: [Error]; 'update-downloaded': [] }>
  implements SquirrelUpdater
{
  private url?: string
  private handle?: number
  private detached = false

  constructor(
    private readonly bridge: SuccessorBridge,
    private readonly alternate: boolean,
    private readonly interactive = false
  ) {
    super()
  }

  setFeedURL({ url, headers }: Parameters<SquirrelUpdater['setFeedURL']>[0]): void {
    if (this.interactive) {
      if (
        !headers ||
        Object.keys(headers).length !== 1 ||
        headers[SQUIRREL_INTERACTION_HEADER] !== '1'
      )
        throw new Error('Interactive successor requires explicit preparation')
    } else if (headers !== undefined)
      throw new Error('Successor preparation does not support feed headers')
    this.url = url
  }

  checkForUpdates(): void {
    if (!this.url || this.detached || this.handle !== undefined)
      throw new Error('Successor preparation unavailable')
    const prepare = this.interactive
      ? this.bridge.prepareInteractiveSuccessor
      : this.bridge.prepareSuccessor
    if (!prepare) throw new Error('Successor preparation unavailable')
    this.handle = prepare.call(this.bridge, this.url, this.alternate, (error) => {
      if (this.detached) return
      if (error !== null) this.emit('error', new Error(error))
      else this.emit('update-downloaded')
    })
  }

  commit(binding: SquirrelBinding, admit: () => void): void {
    if (this.detached || this.handle === undefined || !this.bridge.commitSuccessor)
      throw new Error('Successor installation unavailable')
    // The synchronous native admission consumes this handle only on successful submission.
    this.detached = true
    try {
      this.bridge.commitSuccessor(this.handle, JSON.stringify(binding), admit)
    } catch (error) {
      // The admission callback can dispose the handle synchronously.
      if (this.handle !== undefined) this.detached = false
      throw error
    }
  }

  dispose(): void {
    this.detached = true
    const handle = this.handle
    this.handle = undefined
    if (handle !== undefined) this.bridge.disposeSuccessor(handle)
  }
}
