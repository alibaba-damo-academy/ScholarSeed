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
  type ToolDocument = Document & { modelContext?: ModelContext }
  const context = (page as ToolDocument).modelContext
  const registered = new Map<string, { tool: PageTool; registration: AbortController; frame?: HTMLIFrameElement }>()

  function withdraw(name: string) {
    const entry = registered.get(name)
    if (!entry) return
    registered.delete(name)
    entry.registration.abort()
    entry.frame?.remove()
  }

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
          if (existing) withdraw(tool.name)
          // Native handles address a frame and tool name. Give a document-bound
          // registration its own frame so a retained handle cannot reach its successor.
          const frame = tool.binding === undefined ? undefined : page.createElement('iframe')
          const entry = { tool, registration: new AbortController(), frame }
          registered.set(tool.name, entry)
          additions.push(tool.name)
          let owner = context
          if (frame) {
            frame.hidden = true
            page.body.append(frame)
            const frameContext = (frame.contentDocument as ToolDocument | null)?.modelContext
            if (!frameContext) throw new Error('Missing document tool context')
            owner = frameContext
          }
          const { signal } = entry.registration
          owner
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
              if (registered.get(tool.name) === entry) withdraw(tool.name)
              reportError(error)
            })
        }
      } catch (error) {
        for (const name of additions) withdraw(name)
        throw error
      }

      const available = new Set(tools.map((tool) => tool.name))
      for (const name of registered.keys()) {
        if (available.has(name)) continue
        withdraw(name)
      }
    },
    dispose(): void {
      for (const name of registered.keys()) withdraw(name)
    },
  }
}
