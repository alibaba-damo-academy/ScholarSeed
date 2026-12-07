import { expect, test } from '@playwright/test'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { discover } from '../../../../.agents/skills/webmcp/scripts/page.mjs'
import { DesktopSession } from './fixtures/electron'
import { handleFeatureGuide } from './fixtures/onboarding'
import { bindRemoteRenderer } from './fixtures/remote'
import { createRuntime } from './fixtures/runtime'

test('targeted global library navigation', async ({}, info) => {
  const root = resolve(__dirname, '../../../..')
  const recipe = JSON.parse(readFileSync(join(root, 'examples/workspaces/empty.json'), 'utf8'))
  expect(recipe).toMatchObject({ id: 'empty', revision: '1', projects: [] })
  const parent = join(root, 'tmp/evaluation/global-library')
  mkdirSync(parent, { recursive: true })
  const out = process.env.SCHOLARSEED_EVALUATION_OUTPUT ?? mkdtempSync(join(parent, 'run-'))
  console.log('Evaluation evidence:', out)
  const save = (name: string, value: unknown) =>
    writeFileSync(join(out, name), JSON.stringify(value, null, 2))
  const binding = process.env.SCHOLARSEED_TARGETED_CDP
  delete process.env.SCHOLARSEED_TARGETED_CDP
  delete process.env.SCHOLARSEED_AUTOMATED_CDP
  const remote = binding ? await bindRemoteRenderer(binding) : undefined
  const runtime = createRuntime(info)
  const desktop = new DesktopSession(runtime, info, { preserveNavigation: true, webmcp: true, workbenchTimeoutMs: 180_000 })
  try {
    const page = remote?.page ?? await desktop.launch()
    if (remote) {
      save('instance.json', { ...remote.script, url: page.url(), recipe })
    } else {
      const appRoot = await desktop.app!.evaluate(({ app }) => app.getAppPath())
      expect(resolve(appRoot)).toBe(resolve(root, 'apps/desktop'))
      const scriptUrl = await page.locator('script[type="module"][src]').first().evaluate(node => (node as HTMLScriptElement).src)
      expect(new URL(scriptUrl).origin).toBe(new URL(page.url()).origin)
      const served = await page.request.get(scriptUrl)
      expect(served.ok()).toBeTruthy()
      const relativeScript = new URL(scriptUrl).pathname.slice(1)
      const digest = (data: Buffer) => createHash('sha256').update(data).digest('hex')
      const scriptSha256 = digest(await served.body())
      expect(scriptSha256).toBe(digest(readFileSync(join(appRoot, 'out/renderer', relativeScript))))
      save('instance.json', { appRoot, relativeScript, scriptSha256, pid: desktop.app!.process().pid, url: page.url(), home: runtime.home, recipe })
    }
    await handleFeatureGuide(page)
    const skip = page.getByTestId('landing-skip')
    await page.addLocatorHandler(skip, () => skip.click())
    const home = page.getByTestId('activity-home')
    const setupNavigation: string[] = []
    if (remote?.script.targetId && await home.getAttribute('aria-current') !== 'true') {
      await home.click()
      setupNavigation.push('home')
    }
    await expect(home).toHaveAttribute('aria-current', 'true')
    await home.click({ trial: true })
    save('start.json', { selected: 'home', setupNavigation })
    writeFileSync(join(out, 'before.txt'), await page.locator('body').ariaSnapshot())
    await page.screenshot({ path: join(out, 'before.png') })
    const capability = await page.evaluate(() => ({
      origin: location.origin, secure: isSecureContext, modelContext: Boolean(Reflect.get(document, 'modelContext')),
    }))
    const blinkFeatures = remote ? undefined : await desktop.app!.evaluate(({ app }) => app.commandLine.getSwitchValue('enable-blink-features'))
    save('webmcp.json', { ...capability, blinkFeatures })
    expect(capability, 'WebMCP requires a secure renderer and a WebMCP-enabled Electron launch').toMatchObject({
      secure: true, modelContext: true,
    })
    const discovery = await discover(page)
    try {
      save('inventory.json', discovery.inventory)
      const request = readFileSync(join(root, 'tests/evaluation/global-library/request.txt'), 'utf8')
      const tools = discovery.inventory.filter((tool: { name: string }) => ['open_global_literature', 'open_settings_page', 'open_skill_center'].includes(tool.name))
      expect(tools.filter(tool => tool.name === 'open_global_literature'), 'Global library tool registration').toHaveLength(1)
      const prompt = JSON.stringify({ instruction: 'Choose one navigation tool. Return only JSON with name and input. Do not use any other tools.', request, tools })
      writeFileSync(join(out, 'driver-input.json'), prompt)
      const driver = mkdtempSync(join(tmpdir(), 'library-driver-'))
      save('driver-launch.json', { role: 'driver', startedAtMs: Date.now() })
      const result = spawnSync('codex', ['exec', '--ephemeral', '--ignore-user-config', '--disable', 'plugins', '--disable', 'apps', '--disable', 'remote_plugin', '-s', 'read-only', '--skip-git-repo-check', '--json', '-o', join(driver, 'choice.json'), '-'], { cwd: driver, input: prompt, encoding: 'utf8', timeout: 120_000 })
      writeFileSync(join(out, 'driver.jsonl'), result.stdout ?? '')
      writeFileSync(join(out, 'driver.stderr'), result.stderr ?? '')
      if (result.error || result.status !== 0) throw result.error ?? new Error('Driver exited: ' + result.status)
      const choice = JSON.parse(readFileSync(join(driver, 'choice.json'), 'utf8'))
      save('choice.json', choice)
      expect(tools.map((tool: { name: string }) => tool.name)).toContain(choice.name)
      expect(choice.input).toEqual({})
      const raw = await discovery.invoke(choice.name, choice.input)
      writeFileSync(join(out, 'receipt.raw'), raw)
      const receipt = JSON.parse(JSON.parse(raw).content[0].text)
      save('receipt.json', receipt)
      expect(receipt).toMatchObject({ status: 'completed', view: 'literature', scope: 'global' })
    } finally { await discovery.dispose() }
    const panel = page.getByTestId('literature-panel')
    const all = panel.locator('[data-sidebar-view="all"]')
    const activeScope = panel.locator('[data-sidebar-view].is-active')
    const empty = page.getByTestId('literature-drop-target').locator('.vds-empty-state').filter({
      has: page.getByRole('button'),
    })
    const importButton = empty.getByRole('button')
    const capture = async (directory: string) => {
      await page.screenshot({ path: join(directory, 'after.png') })
      writeFileSync(join(directory, 'after.txt'), await page.locator('body').ariaSnapshot())
      const selected = await page.locator('[data-testid^="activity-"][aria-current="true"]').evaluateAll(nodes => nodes.length === 1 ? nodes[0].getAttribute('data-testid') : null)
      writeFileSync(join(directory, 'terminal.json'), JSON.stringify({
        selected, scope: await activeScope.evaluateAll(nodes => nodes.length === 1 ? nodes[0].getAttribute('data-sidebar-view') : null),
        zeroCount: await all.getByText('0', { exact: true }).isVisible(),
        empty: await empty.isVisible(),
        importVisible: await importButton.isVisible(),
      }))
    }
    try {
      await expect(page.getByTestId('activity-literature')).toHaveAttribute('aria-current', 'true')
      await expect(activeScope).toHaveAttribute('data-sidebar-view', 'all')
      await expect(all.getByText('0', { exact: true })).toBeVisible()
      await expect(empty).toBeVisible()
      await expect(importButton).toHaveCount(1)
      await importButton.click({ trial: true })
    } finally {
      await capture(out)
    }
    if (remote) {
      save('page-errors.json', remote.errors)
      expect(remote.errors).toEqual([])
    } else desktop.assertNoPageErrors()
    if (process.env.SCHOLARSEED_EVALUATION_CONTROLS === '1') {
      const recent = join(out, 'wrong-scope')
      mkdirSync(recent)
      await panel.locator('[data-sidebar-view="recent"]').click()
      await expect(activeScope).toHaveAttribute('data-sidebar-view', 'recent')
      try {
        await capture(recent)
      } finally {
        await all.click()
        await expect(activeScope).toHaveAttribute('data-sidebar-view', 'all')
      }
      const wrong = join(out, 'wrong-page')
      mkdirSync(wrong)
      await home.click()
      await expect(home).toHaveAttribute('aria-current', 'true')
      await capture(wrong)
    }
  } catch (error) {
    save('error.json', { message: String(error) })
    const failedPage = remote?.page ?? desktop.page
    if (failedPage && !failedPage.isClosed()) {
      await failedPage.screenshot({ path: join(out, 'failure.png'), timeout: 5000 }).catch(() => {})
      await failedPage.locator('body').ariaSnapshot({ timeout: 5000 })
        .then(snapshot => writeFileSync(join(out, 'failure.txt'), snapshot)).catch(() => {})
    }
    throw error
  } finally { if (remote) await remote.disconnect(); else await desktop.attachArtifacts() }
})
