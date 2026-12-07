import { featureRegistry } from '../app/composition'
import {
  executeWorkbenchTool,
  toToolDefinition,
  type WorkbenchToolEnvironment,
} from '../contracts/operationtools'
import type { PageTool } from './webmcp'
import type { WorkbenchTools } from './workbench-tools'

export function composeWorkbenchTools(environment: WorkbenchToolEnvironment): WorkbenchTools {
  const entries = featureRegistry.workbenchTools.flatMap((contribute) => contribute(environment))
  if (new Set(entries.map((tool) => tool.name)).size !== entries.length) {
    throw new Error('Duplicate workbench tool name')
  }
  return { currentContext: environment.currentContext, entries }
}

export function workbenchPageTools({ entries, currentContext }: WorkbenchTools): PageTool[] {
  const current = currentContext()
  return entries
    .filter(
      (tool) =>
        tool.page &&
        (tool.scope !== 'project' || Boolean(current.projectId)) &&
        (tool.scope !== 'document' || Boolean(current.documentId)) &&
        (tool.available?.(current) ?? true)
    )
    .map((tool) => ({
      ...toToolDefinition(tool),
      binding: tool.scope === 'document' ? JSON.stringify([
        current.projectId, current.projectRevision, current.documentId,
        current.documentRevision, current.documentVersion,
      ]) : undefined,
      execute: async (input) => {
        const bound = tool.scope === 'document' ? current : currentContext()
        const result = await executeWorkbenchTool(tool, input, bound, currentContext)
        return {
          content: [{ type: 'text', text: JSON.stringify(result) }],
          ...(result.status === 'failed' ? { isError: true } : {}),
        }
      },
    }))
}
