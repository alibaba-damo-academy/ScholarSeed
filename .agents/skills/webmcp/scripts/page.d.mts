interface PageTool {
  name: string
  description: string
  inputSchema: Record<string, unknown>
}

interface RendererPage {
  evaluateHandle(fn: () => unknown): Promise<{ dispose(): Promise<void> }>
}

export function discover(page: RendererPage): Promise<{
  inventory: PageTool[]
  invoke(name: string, input: Record<string, unknown>): Promise<string>
  dispose(): Promise<void>
}>
