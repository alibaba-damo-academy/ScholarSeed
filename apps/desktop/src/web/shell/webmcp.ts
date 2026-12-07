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

interface Registration {
  tool: PageTool
  registration: AbortController
  frame?: HTMLIFrameElement
}

export function pageToolRegistry(page: Document) {
  type ToolDocument = Document & { modelContext?: ModelContext }
  const context = (page as ToolDocument).modelContext
  const registered = new Map<string, Registration>()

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
      for (const tool of tools) {
        const existing = registered.get(tool.name)
        if (existing && existing.tool.binding === tool.binding) {
          existing.tool = tool
          continue
        }
        if (existing) withdraw(tool.name)
        const entry: Registration = {
          tool,
          registration: new AbortController(),
        }
        const { signal } = entry.registration
        const registrationFailed = (error: unknown) => {
          // Electron rejects the registration lifetime promise when its owner unregisters it.
          if (signal.aborted && error === signal.reason) return
          if (registered.get(tool.name) === entry) withdraw(tool.name)
          reportError(error)
        }
        registered.set(tool.name, entry)
        try {
          // Native handles address a frame and tool name. Give a document-bound
          // registration its own frame so a retained handle cannot reach its successor.
          const frame = tool.binding === undefined ? undefined : page.createElement('iframe')
          entry.frame = frame
          let owner = context
          if (frame) {
            frame.hidden = true
            page.body.append(frame)
            const frameContext = (frame.contentDocument as ToolDocument | null)?.modelContext
            if (!frameContext) throw new Error('Missing document tool context')
            owner = frameContext
          }
          owner
            .registerTool(
              {
                name: tool.name,
                description: tool.description,
                inputSchema: tool.inputSchema,
                execute: (input) =>
                  signal.aborted
                    ? {
                        isError: true,
                        content: [
                          {
                            type: 'text',
                            text: JSON.stringify({ status: 'failed', error: 'tool_unavailable' }),
                          },
                        ],
                      }
                    : entry.tool.execute(input),
              },
              { signal }
            )
            .catch(registrationFailed)
        } catch (error) {
          registrationFailed(error)
        }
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
