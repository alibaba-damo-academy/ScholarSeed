import type { WorkbenchCapability, WorkbenchToolResult } from '../../common/contracts/workbenchtools.ts'

import type { Actions, AppState } from '../store'
import type { ProjectDraftQuestion } from './assistant'

type ArgumentSchema = ScalarArgumentSchema | {
  type: 'array'
  items: ScalarArgumentSchema
  minItems: number
  maxItems: number
  uniqueItems?: boolean
}

export interface WorkbenchToolEnvironment {
  getSnapshot(): AppState
  actions: Actions
  set(patch: Partial<AppState>): void
  currentContext(): WorkbenchContext
  presentedSettingsDocument(): Document | undefined
  submitDraftQuestion?(request: ProjectDraftQuestion): Promise<boolean>
  setMessageCenterOpen?(open: boolean): void
  getMemoryPreferences?(): {
    authenticated: boolean
    busy?: boolean
    error?: boolean
    captureEnabled?: boolean
    enabled: { global: boolean; project: boolean }
  } | null
}

export type WorkbenchToolContribution = (environment: WorkbenchToolEnvironment) => WorkbenchTool[]

export interface WorkbenchContext {
  projectId: string | null
  projectRevision: number
  documentId?: string | null
  documentRevision?: number
  documentVersion?: string
  pdf?: boolean
}

type ScalarArgumentSchema =
  | { type: 'boolean' }
  | {
      type: 'string'
      enum?: readonly string[]
      minLength?: number
      maxLength?: number
      pattern?: string
    }
  | { type: 'integer'; minimum?: number; maximum?: number }

export interface WorkbenchTool {
  name: string
  description: string
  capability: WorkbenchCapability
  scope: 'window' | 'workspace' | 'project' | 'document'
  page?: boolean
  bridge?: boolean
  defaultDiscovery?: boolean
  inputSchema: {
    type: 'object'
    properties: Record<string, ArgumentSchema>
    required?: readonly string[]
    additionalProperties: false
  }
  available?(current: WorkbenchContext): boolean
  execute(
    input: Record<string, unknown>,
    execution: WorkbenchExecution
  ): Promise<WorkbenchToolResult>
}

export interface WorkbenchExecution {
  context: WorkbenchContext
  currentContext(): WorkbenchContext
  deadline?: number
  check(): string | undefined
}

export function toToolDefinition({ name, description, inputSchema }: WorkbenchTool) {
  return { name, description, inputSchema }
}

function validArgument(value: unknown, schema: ArgumentSchema): boolean {
  switch (schema.type) {
    case 'array':
      return Array.isArray(value) &&
        value.length >= schema.minItems &&
        value.length <= schema.maxItems &&
        (!schema.uniqueItems || new Set(value).size === value.length) &&
        value.every((item) => validArgument(item, schema.items))

    case 'boolean':
      return typeof value === 'boolean'
    case 'string':
      return (
        typeof value === 'string' &&
        (!schema.enum || schema.enum.includes(value)) &&
        (!schema.pattern || new RegExp(schema.pattern).test(value)) &&
        value.length >= (schema.minLength ?? 0) &&
        value.length <= (schema.maxLength ?? Infinity)
      )
    case 'integer':
      return (
        typeof value === 'number' &&
        Number.isSafeInteger(value) &&
        value >= (schema.minimum ?? -Infinity) &&
        value <= (schema.maximum ?? Infinity)
      )
  }
}

export function toolFailure(error: string): WorkbenchToolResult {
  return { status: 'failed', error }
}

export async function executeWorkbenchTool(
  tool: WorkbenchTool | undefined,
  input: unknown,
  context: WorkbenchContext,
  currentContext: () => WorkbenchContext,
  deadline?: number
): Promise<WorkbenchToolResult> {
  if (!tool) return toolFailure('tool_unavailable')
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return toolFailure('invalid_arguments')
  }
  const args = input as Record<string, unknown>
  const { properties, required } = tool.inputSchema
  if (
    required?.some((key) => !Object.hasOwn(args, key)) ||
    Object.entries(args).some(
      ([key, value]) => !Object.hasOwn(properties, key) || !validArgument(value, properties[key])
    )
  ) {
    return toolFailure('invalid_arguments')
  }

  const check = (): string | undefined => {
    if (deadline !== undefined && Date.now() >= deadline) return 'outcome_unconfirmed'
    if (tool.scope === 'project' && !context.projectId) return 'project_required'
    if (tool.scope === 'window') return
    const current = currentContext()
    if (
      current.projectId !== context.projectId ||
      current.projectRevision !== context.projectRevision
    ) {
      return 'context_changed'
    }
    if (tool.scope === 'document') {
      if (!context.documentId) return 'document_required'
      if (
        current.documentId !== context.documentId ||
        current.documentRevision !== context.documentRevision ||
        current.documentVersion !== context.documentVersion
      ) {
        return 'context_changed'
      }
    }
  }
  const before = check()
  if (before) return toolFailure(before)
  if (tool.available && !tool.available(currentContext())) return toolFailure('tool_unavailable')
  const result = await tool.execute(args, { context, currentContext, deadline, check })
  const after = check()
  return after ? toolFailure(after) : result
}

const PAGE_TOOL_VIEW_TIMEOUT_MS = 4500
const VIEW_CHECK_INTERVAL_MS = 40

export async function waitForVisibleResult<T>(
  read: () => T | undefined,
  execution: WorkbenchExecution,
  stillRequested: () => boolean
): Promise<T | undefined> {
  const deadline = execution.deadline ?? Date.now() + PAGE_TOOL_VIEW_TIMEOUT_MS
  while (Date.now() < deadline && !execution.check() && stillRequested()) {
    const value = read()
    if (value !== undefined) return value
    await new Promise((resolve) => setTimeout(resolve, VIEW_CHECK_INTERVAL_MS))
  }
}
