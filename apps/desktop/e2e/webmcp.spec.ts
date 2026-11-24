import { expect, test, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { apiBase, DesktopSession, liveStatus, waitForFinishedTurn } from './fixtures/electron'
import { openAccountMenu } from './fixtures/menu'
import { selectMarkdownMode } from './fixtures/markdown'
import { createReadyProject, openProjectFile, openProjectMenu, projectOption } from './fixtures/projects'
import { handleFeatureGuide } from './fixtures/onboarding'
import { bindRemoteRenderer } from './fixtures/remote'
import { createRuntime, seedLiveConfig } from './fixtures/runtime'
import { importPdf, LONG_PDF_NAME, seedLongPdf } from './fixtures/workbench'
import { startWorkbenchModel } from './fixtures/workbench-model'

function callPageTool(page: Page, name: string, input: Record<string, unknown> = {}): Promise<string> {
  return page.evaluate(async ({ toolName, args }) => {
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
    return context.executeTool(matches[0], args)
  }, { toolName: name, args: JSON.stringify(input) })
}

test('WebMCP opens the literature view', async ({}, testInfo) => {
  const binding = process.env.SCHOLARSEED_AUTOMATED_CDP
  const remote = binding ? await bindRemoteRenderer(binding) : undefined
  const runtime = createRuntime(testInfo)
  const desktop = new DesktopSession(runtime, testInfo, { webmcp: true, workbenchTimeoutMs: 180_000 })
  try {
    const page = remote?.page ?? await desktop.launch()
    await handleFeatureGuide(page)
    const skip = page.getByTestId('landing-skip')
    if (await skip.isVisible()) await skip.click()
    await expect(page.getByTestId('activity-literature')).toBeVisible()
    await page.getByTestId('activity-home').click()
    await expect(page.getByTestId('activity-home')).toHaveAttribute('aria-current', 'true')
    const diagnostics = remote ? remote.script : await desktop.app!.evaluate(({ app }) => ({
      features: app.commandLine.getSwitchValue('enable-features'),
      blink: app.commandLine.getSwitchValue('enable-blink-features'),
    }))
    const result = await callPageTool(page, 'open_global_literature').catch((error: Error) => {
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
        const output = await callPageTool(page, 'open_global_literature')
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
    if (remote) expect(remote.errors).toEqual([])
    else desktop.assertNoPageErrors()
  } finally {
    if (remote) {
      try {
        const out = process.env.SCHOLARSEED_EVALUATION_OUTPUT
        if (out) writeFileSync(join(out, 'automated-instance.json'), JSON.stringify({ ...remote.script, errors: remote.errors }, null, 2))
      } finally { await remote.disconnect() }
    } else await desktop.attachArtifacts()
  }
})

async function visibleSettingsSurface(page: Page): Promise<Page | undefined> {
  for (const surface of page.context().pages()) {
    if (await surface.getByTestId('account-settings-shell').isVisible().catch(() => false)) return surface
  }
}

test('WebMCP opens the selected project literature', async ({}, testInfo) => {
  const runtime = createRuntime(testInfo)
  const desktop = new DesktopSession(runtime, testInfo, { webmcp: true, workbenchTimeoutMs: 180_000 })
  try {
    const page = await desktop.launch()
    const skip = page.getByTestId('landing-skip')
    if (await skip.isVisible()) await skip.click()
    const project = await createReadyProject(page, 'WebMCP project')
    await page.reload()
    await openProjectMenu(page)
    await projectOption(page, project.name).click()
    const outcome = JSON.parse(await callPageTool(page, 'open_literature'))
    expect(JSON.parse(outcome.content[0].text)).toEqual({
      status: 'completed',
      view: 'literature',
      projectId: project.id,
    })
    await expect(
      page.getByTestId('project-library-content').getByRole('tabpanel', {
        name: /^(Literature|文献)$/,
      })
    ).toBeVisible()
    await expect(page.getByTestId('literature-drop-target')).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('webmcp-project-literature.png') })
  } finally {
    await desktop.attachArtifacts()
  }
})

test('built-in assistant explains and operates the project workbench', async ({}, testInfo) => {
  const runtime = createRuntime(testInfo)
  const blocker = seedLiveConfig(runtime)
  test.skip(Boolean(blocker), blocker ?? '')
  const preferencePath = join(runtime.userData, 'renderer-preferences.json')
  const preferences = JSON.parse(readFileSync(preferencePath, 'utf8'))
  writeFileSync(preferencePath, JSON.stringify({ ...preferences, autoSave: false }))
  const desktop = new DesktopSession(runtime, testInfo, { workbenchTimeoutMs: 180_000 })
  const hostLog = join(runtime.artifacts, 'desktop.log')
  const toolCalls = (): string[] =>
    readFileSync(hostLog, 'utf8').split('\n').filter((line) => line.includes('[workbench-tool]'))
  try {
    let page = await desktop.launch()
    if (await page.getByTestId('landing-skip').isVisible()) await page.getByTestId('landing-skip').click()
    const project = await createReadyProject(page, 'Workbench assistant')
    await page.reload()
    await openProjectMenu(page)
    await projectOption(page, project.name).click()
    const composer = page.getByTestId('composer-input').filter({ visible: true })
    const send = page.getByTestId('composer-send').filter({ visible: true })

    async function ask(message: string): Promise<void> {
      const before = await liveStatus(page)
      await composer.fill(message)
      await expect(send).toBeEnabled({ timeout: 45_000 })
      await send.click()
      await waitForFinishedTurn(page, before?.lastSeq)
    }

    await ask('请告诉我怎么打开当前项目的文献中心，只介绍步骤。')
    await expect(
      page.getByText(/(?:进入|打开|选择|点击).{0,24}(?:项目文件|文件页)/).first()
    ).toBeVisible()
    expect(toolCalls()).toHaveLength(0)
    await expect(page.getByTestId('literature-drop-target')).toHaveCount(0)

    await ask('请按刚才的说明帮我打开。')
    expect(toolCalls().some((line) =>
      line.includes('"name":"open_literature"') && line.includes('"status":"completed"')
    )).toBe(true)
    await expect(page.getByTestId('literature-drop-target')).toBeVisible()

    await ask('请帮我开启文件自动保存。')
    expect(toolCalls().some((line) =>
      line.includes('"name":"set_file_autosave"') && line.includes('"status":"completed"')
    )).toBe(true)
    await expect.poll(() => JSON.parse(readFileSync(preferencePath, 'utf8')).autoSave).toBe(true)
    await page.screenshot({ path: testInfo.outputPath('assistant-workbench-pilot.png') })

    await desktop.close()
    page = await desktop.launch()
    const menu = await openAccountMenu(page)
    await menu.getByTestId('account-menu-settings').click()
    const settings = await waitForSettingsSurface(page)
    await settings.getByTestId('account-settings-nav-files').click()
    await expect(settings.getByTestId('file-version-auto-save')).toHaveAttribute('aria-checked', 'true')
  } finally {
    await desktop.attachArtifacts()
  }
})

test('scripted model receives the real workbench preference receipt and persisted value', async ({}, testInfo) => {
  const runtime = createRuntime(testInfo)
  const preferencePath = join(runtime.userData, 'renderer-preferences.json')
  const preferences = JSON.parse(readFileSync(preferencePath, 'utf8'))
  writeFileSync(preferencePath, JSON.stringify({ ...preferences, autoSave: false }))
  const model = await startWorkbenchModel(runtime, [{
    args: {
      capability: 'workbench',
      operation: 'invoke_tool',
      request: { name: 'set_file_autosave', input: { enabled: true } },
    },
    expectedResult: 'completed',
  }])
  const desktop = new DesktopSession(runtime, testInfo, { workbenchTimeoutMs: 180_000 })
  try {
    let page = await desktop.launch()
    if (await page.getByTestId('landing-skip').isVisible()) await page.getByTestId('landing-skip').click()
    const project = await createReadyProject(page, 'Scripted workbench')
    const resourceRoot = join(project.root, 'resources')
    const documentPath = join(resourceRoot, 'autosave-receipt.md')
    mkdirSync(resourceRoot, { recursive: true })
    writeFileSync(documentPath, '')
    await page.reload()
    await openProjectMenu(page)
    await projectOption(page, project.name).click()
    await page.getByTestId('composer-input').filter({ visible: true }).fill('请帮我开启文件自动保存。')
    const send = page.getByTestId('composer-send').filter({ visible: true })
    await expect(send).toBeEnabled({ timeout: 45_000 })
    await send.click()
    await expect.poll(() => model.results.length, { timeout: 90_000 }).toBe(1)
    expect(model.failures).toEqual([])
    expect(model.results[0]).toContain('request_id')
    await waitForFinishedTurn(page)
    await expect.poll(() => JSON.parse(readFileSync(preferencePath, 'utf8')).autoSave).toBe(true)
    await openProjectFile(page, 'resources/autosave-receipt.md')
    await selectMarkdownMode(page, 'edit')
    await page.locator('[data-testid="markdown-visual-editor"]:visible .ProseMirror').click()
    await page.keyboard.type('Workbench auto-save wrote this file.')
    await page.getByTestId('project-navigation-selector').focus()
    await expect.poll(() => readFileSync(documentPath, 'utf8')).toContain(
      'Workbench auto-save wrote this file.'
    )
    await desktop.close()
    page = await desktop.launch()
    const menu = await openAccountMenu(page)
    await menu.getByTestId('account-menu-settings').click()
    const settings = await waitForSettingsSurface(page)
    await settings.getByTestId('account-settings-nav-files').click()
    await expect(settings.getByTestId('file-version-auto-save')).toHaveAttribute('aria-checked', 'true')
    await settings.screenshot({ path: testInfo.outputPath('workbench-autosave-relaunch.png') })
  } finally {
    try {
      await desktop.attachArtifacts()
    } finally {
      await model.close()
    }
  }
})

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
        const result = await callPageTool(page, 'open_settings_page', { page: 'prompts' })
        expect(JSON.parse(result)).toMatchObject({
          content: [{ type: 'text', text: JSON.stringify({ status: 'completed', view: 'settings', page: 'prompts' }) }],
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

test('real assistant finds a paper, opens page eight, locates a skill, and saves interface language', async ({}, testInfo) => {
  test.setTimeout(600_000)
  const runtime = createRuntime(testInfo)
  const blocker = seedLiveConfig(runtime)
  test.skip(Boolean(blocker), blocker ?? '')
  const desktop = new DesktopSession(runtime, testInfo, { workbenchTimeoutMs: 180_000 })
  const preferences = join(runtime.userData, 'renderer-preferences.json')
  writeFileSync(preferences, JSON.stringify({
    ...JSON.parse(readFileSync(preferences, 'utf8')),
    autoSave: false,
  }))
  const hostLog = join(runtime.artifacts, 'desktop.log')
  const calls = () => readFileSync(hostLog, 'utf8').split('\n').filter((line) => line.includes('[workbench-tool]'))
  try {
    let page = await desktop.launch()
    const project = await createReadyProject(page, 'Workbench reading verification')
    const directory = join(project.root, 'resources')
    mkdirSync(directory, { recursive: true })
    await seedLongPdf(directory)
    await importPdf(page, project.id, join(directory, LONG_PDF_NAME))
    await openProjectMenu(page)
    await projectOption(page, project.name).click()
    const results: Array<{ label: string; session: string | null; discoveries: number }> = []
    const ask = async (label: string, message: string, tool?: string, status = 'completed') => {
      const from = calls().length
      const before = await liveStatus(page)
      const composer = page.getByTestId('composer-input').filter({ visible: true })
      const send = page.getByTestId('composer-send').filter({ visible: true })
      await composer.fill(message)
      await expect(send).toBeEnabled({ timeout: 45_000 })
      await send.click()
      await waitForFinishedTurn(page, before?.lastSeq)
      const callbacks = calls().slice(from)
      if (tool) {
        expect(callbacks.some((line) =>
          line.includes(`"name":"${tool}"`) && line.includes(`"status":"${status}"`)
        )).toBe(true)
      } else {
        expect(callbacks).toEqual([])
      }
      results.push({
        label,
        session: (await liveStatus(page))?.activeSession ?? null,
        discoveries: callbacks.filter((line) => line.includes('"operation":"list_tools"')).length,
      })
    }
    await ask('plain-answer', '三加五等于几？只回答结果。')
    await ask('how-to', '请告诉我如何打开当前项目的文献中心，只回答用法，不操作。')
    await expect(page.getByTestId('literature-drop-target')).toHaveCount(0)

    const title = LONG_PDF_NAME.replace(/\.pdf$/i, '')
    await ask('literature-pdf', `请在当前项目找到《${title}》，打开它的 PDF 并跳到第 8 页。`, 'open_literature_item')
    const reader = page.getByTestId('pdf-document').filter({ visible: true })
    await expect(reader.getByTestId('pdf-page-input')).toHaveValue('8')
    await expect(reader.getByTestId('pdf-page-8')).toBeInViewport()
    await page.screenshot({ path: testInfo.outputPath('webmcp-qwen-literature-page-eight.png') })

    await ask('locate-skill', '请打开技能中心，定位 scholarseed-product-operations，并告诉我它是否已启用。', 'locate_skill')
    await expect(page.getByTestId('skill-center').getByTestId('skill-card-scholarseed-product-operations')).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('webmcp-qwen-skill-center.png') })
    await page.getByTestId('skills-return-conversation').click()
    await expect(page.getByTestId('composer-input').filter({ visible: true })).toBeVisible()

    await ask('open-settings', '帮我打开 AI 提示词设置。', 'open_settings_page')
    const settings = await waitForSettingsSurface(page)
    await expect(settings.getByTestId('account-settings-prompts')).toBeVisible()
    await settings.screenshot({ path: testInfo.outputPath('webmcp-qwen-settings.png') })
    await settings.keyboard.press('Escape').catch((error: unknown) => {
      if (!settings.isClosed() || page.isClosed()) throw error
    })
    await expect.poll(async () => Boolean(await visibleSettingsSurface(page))).toBe(false)

    const language = () => {
      const saved = JSON.parse(readFileSync(preferences, 'utf8'))
      return saved.languageMode ?? saved.language
    }
    const requestEnglish = (label: string) =>
      ask(label, '请把书深的界面语言切换成英文。', 'set_interface_language', 'confirmation_required')
    const source = join(directory, 'language-proof.py')
    const original = '# Original editor content\n'
    const edit = '# Unsaved language proof'
    writeFileSync(source, original)
    await openProjectFile(page, 'resources/language-proof.py')
    const editor = page.locator('[data-testid="document-editor"]:visible')
      .getByTestId('monaco-editor').contentFrame().locator('#root')
    await editor.locator('.view-line').last().click()
    await editor.locator('textarea').first().press('End')
    await editor.locator('textarea').first().type(`\n${edit}`)
    await expect(editor.locator('.view-lines')).toContainText(edit)

    const dialog = page.getByTestId('language-switch-dialog')
    await requestEnglish('language-cancel')
    await expect(dialog).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('webmcp-qwen-language-confirmation.png') })
    await dialog.getByRole('button', { name: '取消', exact: true }).click()
    await expect(dialog).toBeHidden()
    expect(language()).toBe('zh')
    expect(readFileSync(source, 'utf8')).toBe(original)
    await expect(editor.locator('.view-lines')).toContainText(edit)

    if (process.platform === 'darwin') {
      await requestEnglish('language-save-failure')
      await expect(dialog).toBeVisible()
      execFileSync('/usr/bin/chflags', ['uchg', source])
      try {
        await dialog.getByRole('button', { name: '保存并切换', exact: true }).click()
        await expect(dialog).toContainText(/保存失败|未能保存|无法保存/)
        await page.screenshot({ path: testInfo.outputPath('webmcp-qwen-language-save-failed.png') })
        expect(language()).toBe('zh')
        expect(readFileSync(source, 'utf8')).toBe(original)
      } finally {
        execFileSync('/usr/bin/chflags', ['nouchg', source])
      }
      await dialog.getByRole('button', { name: '取消', exact: true }).click()
      await expect(dialog).toBeHidden()
    }

    await requestEnglish('language-change')
    await expect(dialog).toBeVisible()
    await dialog.getByRole('button', { name: '保存并切换', exact: true }).click()
    await expect(dialog).toBeHidden()
    await expect.poll(() => readFileSync(source, 'utf8')).toContain(edit)
    await expect.poll(language).toBe('en')
    await expect(page.locator('html')).toHaveAttribute('lang', /^en/)
    await desktop.close()
    page = await desktop.launch()
    await expect(page.locator('html')).toHaveAttribute('lang', /^en/)
    expect(language()).toBe('en')
    await page.screenshot({ path: testInfo.outputPath('webmcp-qwen-language-after-restart.png') })
    await testInfo.attach('workbench-tool-discovery', { body: JSON.stringify(results), contentType: 'application/json' })
  } finally {
    await desktop.attachArtifacts()
  }
})

test('page WebMCP opens an exact project PDF and refreshes tools when the document closes', async ({}, testInfo) => {
  const runtime = createRuntime(testInfo)
  const desktop = new DesktopSession(runtime, testInfo, { webmcp: true, workbenchTimeoutMs: 180_000 })
  try {
    const page = await desktop.launch()
    const project = await createReadyProject(page, 'WebMCP PDF scope')
    const directory = join(project.root, 'resources')
    mkdirSync(directory, { recursive: true })
    await seedLongPdf(directory)
    const literature = await importPdf(page, project.id, join(directory, LONG_PDF_NAME))
    const response = await page.request.get(
      `${await apiBase(page)}/api/v1/literatures/${literature}?project_id=${project.id}`
    )
    expect(response.ok()).toBe(true)
    const { primary_attachment: attachment } = await response.json()
    expect(attachment?.id).toBeTruthy()
    await openProjectMenu(page)
    await projectOption(page, project.name).click()
    const tools = () => page.evaluate(async () => {
      const context = (document as Document & {
        modelContext: { getTools(): Promise<Array<{ name: string }>> }
      }).modelContext
      return (await context.getTools()).map((tool) => tool.name)
    })
    await expect.poll(tools).toContain('open_literature_item')
    expect(await tools()).not.toContain('go_to_pdf_page')
    expect(await tools()).not.toContain('set_interface_language')
    expect(await tools()).not.toContain('set_file_autosave')

    const target = { ref_id: `literature:${literature}`, attachment_id: attachment.id, page: 8 }
    const reply = JSON.parse(await callPageTool(page, 'open_literature_item', target))
    expect(JSON.parse(reply.content[0].text)).toMatchObject({
      status: 'completed',
      view: 'pdf',
      projectId: project.id,
      ...target,
    })
    const reader = page.getByTestId('pdf-document').filter({ visible: true })
    await expect(reader.getByTestId('pdf-page-input')).toHaveValue('8')
    await expect(reader.getByTestId('pdf-page-8')).toBeInViewport()
    await expect.poll(tools).toContain('go_to_pdf_page')
    await page.screenshot({ path: testInfo.outputPath('webmcp-exact-project-pdf.png') })

    await page.getByRole('button', { name: /^(?:Close|关闭) .*long/i }).click()
    await expect(reader).toHaveCount(0)
    await expect.poll(tools).not.toContain('go_to_pdf_page')
  } finally {
    await desktop.attachArtifacts()
  }
})
