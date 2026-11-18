export interface PageTool {
  name: string
  description: string
  inputSchema: {
    type: 'object'
    properties: Record<string, unknown>
    required?: readonly string[]
  }
  execute(input: unknown): unknown
}

interface ModelContext {
  registerTool(tool: PageTool, options: { signal: AbortSignal }): void
}

export function registerPageTools(
  page: Document,
  tools: readonly PageTool[]
): (() => void) | undefined {
  const context = (page as Document & { modelContext?: ModelContext }).modelContext
  if (!context) return

  const registration = new AbortController()
  try {
    for (const tool of tools) {
      context.registerTool(tool, { signal: registration.signal })
    }
  } catch (error) {
    registration.abort()
    throw error
  }
  return () => registration.abort()
}
