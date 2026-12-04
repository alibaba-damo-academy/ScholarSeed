import { randomUUID } from 'node:crypto'
import type { WebContents, WebFrameMain } from 'electron'
import {
  WORKBENCH_TOOL_FAILURE,
  WORKBENCH_TOOL_CHANNEL,
  workbenchTurnKey,
  type WorkbenchOperation,
  type WorkbenchToolRequest,
  type WorkbenchToolResult,
  type WorkbenchTurn,
} from '../../common/contracts/workbenchtools.ts'

const MAX_BINDINGS = 1024
const MAX_REQUESTS_PER_TURN = 32
const REQUEST_TIMEOUT_MS = 5000
const VALID_ID = /^[A-Za-z0-9._:-]{1,128}$/

interface Binding {
  contents: WebContents
  frame: WebFrameMain
  generation: number
}

export class WorkbenchToolHost {
  private bindings = new Map<
    string,
    Binding & { requests: Map<string, { signature: string; result: Promise<WorkbenchToolResult> }> }
  >()
  private watching = new WeakSet<WebContents>()
  private pending = new Map<
    string,
    { binding: Binding; finish: (result: WorkbenchToolResult) => void }
  >()

  constructor(private readonly isCurrent: (binding: Binding) => boolean) {}

  bind(turn: WorkbenchTurn, binding: Binding): boolean {
    if (
      !turn ||
      typeof turn.sessionId !== 'string' ||
      typeof turn.productTurnId !== 'string' ||
      !VALID_ID.test(turn.sessionId) ||
      !VALID_ID.test(turn.productTurnId) ||
      !this.isCurrent(binding)
    )
      return false

    const key = workbenchTurnKey(turn)
    const previous = this.bindings.get(key)
    if (previous)
      return (
        previous.contents === binding.contents &&
        previous.frame === binding.frame &&
        previous.generation === binding.generation
      )
    if (this.bindings.size === MAX_BINDINGS) {
      const oldest = this.bindings.keys().next()
      if (!oldest.done) this.bindings.delete(oldest.value)
    }
    this.bindings.set(key, { ...binding, requests: new Map() })
    if (!this.watching.has(binding.contents)) {
      this.watching.add(binding.contents)
      binding.contents.on('did-start-navigation', (details) => {
        if (details.isMainFrame && !details.isSameDocument) this.invalidate(binding.contents)
      })
      binding.contents.on('render-process-gone', () => this.invalidate(binding.contents))
      binding.contents.once('destroyed', () => this.invalidate(binding.contents))
    }
    return true
  }

  private invalidate(contents: WebContents): void {
    for (const [key, binding] of this.bindings) {
      if (binding.contents === contents) this.bindings.delete(key)
    }
    for (const { binding, finish } of this.pending.values()) {
      if (binding.contents === contents)
        finish({ status: 'failed', error: WORKBENCH_TOOL_FAILURE.windowUnavailable })
    }
  }

  invoke(
    turn: WorkbenchTurn,
    operation: WorkbenchOperation,
    requestId: string
  ): Promise<WorkbenchToolResult> {
    const binding = this.bindings.get(workbenchTurnKey(turn))
    if (!binding || !this.isCurrent(binding))
      return Promise.resolve({ status: 'failed', error: WORKBENCH_TOOL_FAILURE.windowUnavailable })

    const signature = JSON.stringify(operation)
    const previous = binding.requests.get(requestId)
    if (previous) {
      return previous.signature === signature
        ? previous.result
        : Promise.resolve({ status: 'failed', error: WORKBENCH_TOOL_FAILURE.requestIdConflict })
    }
    if (binding.requests.size >= MAX_REQUESTS_PER_TURN)
      return Promise.resolve({
        status: 'failed',
        error: WORKBENCH_TOOL_FAILURE.requestCapacityExhausted,
      })

    const id = randomUUID()
    const request: WorkbenchToolRequest = {
      id,
      turn,
      operation,
      deadline: Date.now() + REQUEST_TIMEOUT_MS,
    }
    const result = new Promise<WorkbenchToolResult>((resolve) => {
      const finish = (result: WorkbenchToolResult): void => {
        clearTimeout(timer)
        this.pending.delete(id)
        resolve(result)
      }
      const timer = setTimeout(
        () => finish({ status: 'failed', error: WORKBENCH_TOOL_FAILURE.outcomeUnconfirmed }),
        REQUEST_TIMEOUT_MS
      )
      this.pending.set(id, { binding, finish })
      try {
        binding.frame.send(WORKBENCH_TOOL_CHANNEL.request, request)
      } catch {
        finish({ status: 'failed', error: WORKBENCH_TOOL_FAILURE.windowUnavailable })
      }
    })
    binding.requests.set(requestId, { signature, result })
    return result
  }

  reply(id: string, reply: WorkbenchToolResult, source: Binding): void {
    const waiting = this.pending.get(id)
    if (
      waiting &&
      waiting.binding.contents === source.contents &&
      waiting.binding.frame === source.frame &&
      waiting.binding.generation === source.generation &&
      this.isCurrent(source)
    )
      waiting.finish(reply)
  }
}
