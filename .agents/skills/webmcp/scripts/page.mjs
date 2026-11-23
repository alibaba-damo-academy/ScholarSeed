// The discovery handle stays inside the same renderer execution context.
export async function discover(page) {
  const handle = await page.evaluateHandle(async () => {
    const context = document.modelContext
    if (!context) throw new Error('Page WebMCP unavailable')
    return { context, tools: await context.getTools() }
  })
  try {
    const inventory = await handle.evaluate(({ tools }) =>
      tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })))
    return { inventory, async invoke(name, input) {
      return handle.evaluate(async ({ context, tools }, choice) => {
        if (document.modelContext !== context) throw new Error('Page context changed')
        const matches = tools.filter(tool => tool.name === choice.name)
        const current = (await context.getTools()).filter(tool => tool.name === choice.name)
        if (matches.length !== 1 || current.length !== 1) throw new Error('Tool unavailable or ambiguous')
        return context.executeTool(matches[0], JSON.stringify(choice.input))
      }, { name, input })
    }, dispose: () => handle.dispose() }
  } catch (error) {
    await handle.dispose()
    throw error
  }
}
