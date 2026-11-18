import { expect, test, type Page } from '@playwright/test'
import { DesktopSession } from './fixtures/electron'
import { openAccountMenu } from './fixtures/menu'
import { createRuntime } from './fixtures/runtime'

function callPageTool(page: Page, name: string): Promise<string> {
  return page.evaluate(async (toolName) => {
    interface RegisteredTool {
      name: string
    }
    const context = (document as Document & {
      modelContext?: {
        getTools(): Promise<RegisteredTool[]>
        executeTool(tool: RegisteredTool, input: string): Promise<string>
      }
    }).modelContext
    if (!context) throw new Error(`WebMCP unavailable: ${location.href}, secure=${isSecureContext}`)
    const matches = (await context.getTools()).filter((tool) => tool.name === toolName)
    if (matches.length !== 1) {
      throw new Error(`Expected one WebMCP tool named ${toolName}, found ${matches.length}`)
    }
    return context.executeTool(matches[0], '{}')
  }, name)
}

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
    const result = await callPageTool(page, 'open_literature').catch((error: Error) => {
      throw new Error(`${error.message}; switches=${JSON.stringify(diagnostics)}`)
    })
    expect(result).toContain('literature')
    await expect(page.getByTestId('activity-literature')).toHaveAttribute('aria-current', 'true')
    await page.screenshot({ path: testInfo.outputPath('webmcp-literature.png') })

    const timings: Record<string, number[]> = { webmcp: [], playwright: [] }
    for (const method of ['playwright', 'webmcp', 'webmcp', 'playwright', 'playwright', 'webmcp']) {
      await page.getByTestId('activity-home').click()
      await expect(page.getByTestId('activity-home')).toHaveAttribute('aria-current', 'true')
      const start = performance.now()
      if (method === 'webmcp') {
        const output = await callPageTool(page, 'open_literature')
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
    preserveNavigation: true,
  })
  try {
    const page = await desktop.launch()
    const home = page.getByTestId('activity-home')
    const landing = page.getByTestId('landing-dialog')
    await page.addLocatorHandler(landing, () => landing.getByTestId('landing-skip').click(), {
      times: 1,
    })
    try {
      await home.click({ timeout: 30_000 })
    } finally {
      await page.removeLocatorHandler(landing)
    }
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
        const result = await callPageTool(page, 'open_prompt_settings')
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
