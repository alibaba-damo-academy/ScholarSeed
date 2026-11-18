import { expect, test, type Page } from '@playwright/test'
import { DesktopSession } from './fixtures/electron'
import { openAccountMenu } from './fixtures/menu'
import { createRuntime } from './fixtures/runtime'

test('WebMCP opens the literature view', async ({}, testInfo) => {
  const runtime = createRuntime(testInfo)
  const desktop = new DesktopSession(runtime, testInfo, { webmcp: true, workbenchTimeoutMs: 180_000 })
  try {
    const page = await desktop.launch()
    const skip = page.getByTestId('landing-skip')
    if (await skip.isVisible()) await skip.click()
    await expect(page.getByTestId('activity-literature')).toBeVisible()
    await page.getByTestId('activity-home').click()
    await expect(page.getByTestId('activity-home')).toHaveAttribute('aria-current', 'true')
    const diagnostics = await desktop.app!.evaluate(({ app }) => ({
      features: app.commandLine.getSwitchValue('enable-features'),
      blink: app.commandLine.getSwitchValue('enable-blink-features'),
    }))
    const result = await page.evaluate(async () => {
      const context = (document as Document & { modelContext: {
        getTools(): Promise<Array<{ name: string }>>
        executeTool(tool: { name: string }, input: string): Promise<string>
      } }).modelContext
      if (!context) throw new Error(`WebMCP unavailable: ${location.href}, secure=${isSecureContext}`)
      const tool = (await context.getTools()).find((item) => item.name === 'open_literature')
      if (!tool) throw new Error('open_literature is not registered')
      return context.executeTool(tool, '{}')
    }).catch((error: Error) => { throw new Error(`${error.message}; switches=${JSON.stringify(diagnostics)}`) })
    expect(result).toContain('literature')
    await expect(page.getByTestId('activity-literature')).toHaveAttribute('aria-current', 'true')
    await page.screenshot({ path: testInfo.outputPath('webmcp-literature.png') })

    const timings: Record<string, number[]> = { webmcp: [], playwright: [] }
    for (const method of ['playwright', 'webmcp', 'webmcp', 'playwright', 'playwright', 'webmcp']) {
      await page.getByTestId('activity-home').click()
      await expect(page.getByTestId('activity-home')).toHaveAttribute('aria-current', 'true')
      const start = performance.now()
      if (method === 'webmcp') {
        const output = await page.evaluate(async () => {
          const context = (document as Document & { modelContext: {
            getTools(): Promise<Array<{ name: string }>>
            executeTool(tool: { name: string }, input: string): Promise<string>
          } }).modelContext
          const tool = (await context.getTools()).find((item) => item.name === 'open_literature')
          if (!tool) throw new Error('open_literature is not registered')
          return context.executeTool(tool, '{}')
        })
        expect(output).toContain('literature')
      } else {
        await page.getByTestId('activity-literature').click()
      }
      await expect(page.getByTestId('activity-literature')).toHaveAttribute('aria-current', 'true')
      timings[method].push(Math.round(performance.now() - start))
      if (method === 'playwright' && timings.playwright.length === 1) {
        await page.screenshot({ path: testInfo.outputPath('playwright-literature.png') })
      }
    }
    console.log(`Navigation comparison (milliseconds): ${JSON.stringify(timings)}`)
    desktop.assertNoPageErrors()
  } finally {
    await desktop.attachArtifacts()
  }
})

async function visibleSettingsSurface(page: Page): Promise<Page | undefined> {
  for (const surface of page.context().pages()) {
    if (await surface.getByTestId('account-settings-shell').isVisible().catch(() => false)) return surface
  }
}

async function waitForSettingsSurface(page: Page): Promise<Page> {
  let surface: Page | undefined
  await expect.poll(async () => {
    surface = await visibleSettingsSurface(page)
    return Boolean(surface)
  }, { timeout: 15_000, message: 'settings appear in the product window or its native portal' }).toBe(true)
  return surface!
}

test('open AI prompts settings through Browser Use and WebMCP', async ({}, testInfo) => {
  const runtime = createRuntime(testInfo)
  const desktop = new DesktopSession(runtime, testInfo, {
    webmcp: true,
    nativeWindowLifecycle: true,
    workbenchTimeoutMs: 180_000,
  })
  try {
    const page = await desktop.launch()
    const home = page.getByTestId('activity-home')
    await home.click()
    const samples: Array<{ method: string; milliseconds: number; clicks: number; toolCalls: number }> = []
    const order = ['browser-use', 'webmcp', 'webmcp', 'browser-use', 'browser-use', 'webmcp'] as const
    for (const method of order) {
      await expect(home).toHaveAttribute('aria-current', 'true')
      expect(await visibleSettingsSurface(page)).toBeUndefined()
      const start = performance.now()
      let surface: Page
      if (method === 'browser-use') {
        const menu = await openAccountMenu(page)
        await menu.getByTestId('account-menu-settings').click()
        surface = await waitForSettingsSurface(page)
        await surface.getByTestId('account-settings-nav-prompts').click()
      } else {
        const result = await page.evaluate(async () => {
          const context = (document as Document & { modelContext?: {
            getTools(): Promise<Array<{ name: string }>>
            executeTool(tool: { name: string }, input: string): Promise<string>
          } }).modelContext
          if (!context) throw new Error('WebMCP is unavailable')
          const tool = (await context.getTools()).find(({ name }) => name === 'open_prompt_settings')
          if (!tool) throw new Error('open_prompt_settings is not registered')
          return context.executeTool(tool, '{}')
        })
        expect(JSON.parse(result)).toMatchObject({
          content: [{ type: 'text', text: 'Requested the AI prompts settings page.' }],
        })
        surface = await waitForSettingsSurface(page)
      }
      await expect(surface.getByTestId('account-settings-prompts')).toBeVisible({ timeout: 15_000 })
      samples.push({
        method,
        milliseconds: Math.round(performance.now() - start),
        clicks: method === 'browser-use' ? 3 : 0,
        toolCalls: method === 'webmcp' ? 1 : 0,
      })
      if (samples.filter((sample) => sample.method === method).length === 1) {
        await surface.screenshot({ path: testInfo.outputPath(`${method}-prompt-settings.png`), animations: 'disabled' })
      }
      // A native settings portal can destroy its target during Escape keydown.
      await surface.keyboard.press('Escape').catch((error: unknown) => {
        if (!surface.isClosed() || page.isClosed()) throw error
      })
      await expect.poll(async () => Boolean(await visibleSettingsSurface(page))).toBe(false)
    }
    const measurements = JSON.stringify(samples)
    await testInfo.attach('prompt-settings-measurements', { body: measurements, contentType: 'application/json' })
    console.log(`AI prompts settings comparison: ${measurements}`)
    desktop.assertNoPageErrors()
  } finally {
    await desktop.attachArtifacts()
  }
})
