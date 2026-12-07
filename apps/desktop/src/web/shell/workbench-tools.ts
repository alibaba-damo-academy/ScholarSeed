import {
  WORKBENCH_TOOL_FAILURE,
  workbenchTurnKey,
  type WorkbenchCapability,
  type WorkbenchToolBridge,
  type WorkbenchToolResult,
} from '../../common/contracts/workbenchtools.ts'
import type { WorkbenchTool, WorkbenchContext } from '../contracts/operationtools.ts'
import { executeWorkbenchTool, toToolDefinition } from '../contracts/operationtools.ts'
import { registerWorkbenchTurnCapture } from '../workbench-turn.ts'

const MAX_BOUND_TURNS = 1024

export interface WorkbenchTools {
  currentContext(): WorkbenchContext
  entries: readonly WorkbenchTool[]
}

export function connectWorkbenchToolBridge(
  bridge: WorkbenchToolBridge,
  getTools: () => WorkbenchTools
): () => void {
  const contexts = new Map<string, WorkbenchContext>()
  const disposeBind = registerWorkbenchTurnCapture(() => {
    const context = { ...getTools().currentContext() }
    return async (turn) => {
      const key = workbenchTurnKey(turn)
      if (contexts.has(key)) return
      if (contexts.size === MAX_BOUND_TURNS) {
        const oldest = contexts.keys().next()
        if (!oldest.done) contexts.delete(oldest.value)
      }
      contexts.set(key, context)
      if (!(await bridge.bindTurn(turn))) contexts.delete(key)
    }
  })
  const disposeRequest = bridge.onRequest(async ({ turn, operation, deadline }) => {
    if (Date.now() >= deadline)
      return { status: 'failed', error: WORKBENCH_TOOL_FAILURE.outcomeUnconfirmed }
    const bound = contexts.get(workbenchTurnKey(turn))
    if (!bound) return { status: 'failed', error: WORKBENCH_TOOL_FAILURE.windowUnavailable }
    const { entries, currentContext } = getTools()
    if (operation.operation === 'list_tools') {
      return discoverTools(entries, currentContext(), bound, operation.capability)
    }
    const tool = entries.find((entry) => entry.name === operation.name && entry.bridge !== false)
    return executeWorkbenchTool(tool, operation.input, bound, currentContext, deadline)
  })
  return () => {
    disposeRequest()
    disposeBind()
  }
}

function discoverTools(
  entries: readonly WorkbenchTool[],
  current: WorkbenchContext,
  bound: WorkbenchContext,
  capability?: WorkbenchCapability
): WorkbenchToolResult {
  return {
    status: 'completed',
    tools: entries
      .filter(
        (tool) =>
          tool.bridge !== false &&
          (capability ? tool.capability === capability : tool.defaultDiscovery) &&
          (tool.scope === 'window' ||
            (current.projectId === bound.projectId &&
              current.projectRevision === bound.projectRevision)) &&
          (tool.scope !== 'project' || Boolean(bound.projectId)) &&
          (tool.scope !== 'document' ||
            (Boolean(current.documentId) &&
              current.documentId === bound.documentId &&
              current.documentRevision === bound.documentRevision &&
              current.documentVersion === bound.documentVersion)) &&
          (tool.available?.(current) ?? true)
      )
      .map(toToolDefinition),
  }
}
