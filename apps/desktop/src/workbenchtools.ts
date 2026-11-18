export const WORKBENCH_TOOL_CHANNEL = {
  bind: 'scholarseed:workbench-tool-bind',
  request: 'scholarseed:workbench-tool-request',
  reply: 'scholarseed:workbench-tool-reply',
} as const

export interface WorkbenchTurn {
  sessionId: string
  productTurnId: string
}

export const WORKBENCH_CAPABILITIES = ['literature', 'pdf', 'settings', 'skills'] as const
export type WorkbenchCapability = (typeof WORKBENCH_CAPABILITIES)[number]

export function isWorkbenchCapability(value: unknown): value is WorkbenchCapability {
  return WORKBENCH_CAPABILITIES.some((capability) => capability === value)
}

export type WorkbenchOperation =
  | { operation: 'list_tools'; capability?: WorkbenchCapability }
  | { operation: 'invoke_tool'; name: string; input: Record<string, unknown> }

export interface WorkbenchToolRequest {
  id: string
  turn: WorkbenchTurn
  operation: WorkbenchOperation
  deadline: number
}

export type WorkbenchToolResult = Record<string, unknown>

export interface WorkbenchToolBridge {
  bindTurn(turn: WorkbenchTurn): Promise<boolean>
  onRequest(run: (request: WorkbenchToolRequest) => Promise<WorkbenchToolResult>): () => void
}

export function workbenchTurnKey({ sessionId, productTurnId }: WorkbenchTurn): string {
  return JSON.stringify([sessionId, productTurnId])
}
