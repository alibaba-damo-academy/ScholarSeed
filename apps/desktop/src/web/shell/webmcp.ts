export interface PageTool {
  binding?: string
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
  registerTool(tool: PageTool, options: { signal: AbortSignal }): Promise<void>
}

export function pageToolRegistry(page: Document) {
  const context = (page as Document & { modelContext?: ModelContext }).modelContext
  const registered = new Map<string, { tool: PageTool; registration: AbortController }>()

  return {
    update(tools: readonly PageTool[]): void {
      if (!context) return
      const additions: string[] = []
      try {
        for (const tool of tools) {
          const existing = registered.get(tool.name)
          if (existing && existing.tool.binding === tool.binding) {
            existing.tool = tool
            continue
          }
          if (existing) {
            existing.registration.abort()
            registered.delete(tool.name)
          }
          const entry = { tool, registration: new AbortController() }
          const { signal } = entry.registration
          context
            .registerTool({
              name: tool.name,
              description: tool.description,
              inputSchema: tool.inputSchema,
              execute: (input) => signal.aborted
                ? {
                    isError: true,
                    content: [{ type: 'text', text: JSON.stringify({ status: 'failed', error: 'tool_unavailable' }) }],
                  }
                : entry.tool.execute(input),
            }, { signal })
            .catch((error: unknown) => {
              // Electron rejects the registration lifetime promise when its owner unregisters it.
              if (signal.aborted && error === signal.reason) return
              if (registered.get(tool.name) === entry) registered.delete(tool.name)
              reportError(error)
            })
          registered.set(tool.name, entry)
          additions.push(tool.name)
        }
      } catch (error) {
        for (const name of additions) {
          registered.get(name)?.registration.abort()
          registered.delete(name)
        }
        throw error
      }

      const available = new Set(tools.map((tool) => tool.name))
      for (const [name, entry] of registered) {
        if (available.has(name)) continue
        entry.registration.abort()
        registered.delete(name)
      }
    },
    dispose(): void {
      for (const { registration } of registered.values()) registration.abort()
      registered.clear()
    },
  }
}
