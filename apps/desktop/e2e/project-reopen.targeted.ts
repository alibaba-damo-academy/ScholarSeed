import { expect, test, type Page } from '@playwright/test'
import { createHash, randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { apiBase, DesktopSession } from './fixtures/electron'
import { handleFeatureGuide } from './fixtures/onboarding'
import { openProjectMenu, projectOption } from './fixtures/projects'
import { bindRemoteRenderer } from './fixtures/remote'
import { createRuntime } from './fixtures/runtime'

test('reopen a newly created project after an application restart', async ({}, info) => {
  const out = process.env.SCHOLARSEED_EVALUATION_OUTPUT!
  const binding = process.env.SCHOLARSEED_TARGETED_CDP
  delete process.env.SCHOLARSEED_TARGETED_CDP
  const runtime = createRuntime(info)
  const desktop = new DesktopSession(runtime, info, { preserveNavigation: true })
  const save = (file: string, data: object) => writeFileSync(join(out, file), JSON.stringify(data))
  const turns: string[] = []
  let launchCount = 0
  const prepare = async (page: Page) => {
    page.on('request', request => {
      if (request.method() === 'POST' && /\/sessions\/[^/]+\/turns$/.test(new URL(request.url()).pathname)) {
        turns.push(new URL(request.url()).pathname)
      }
    })
    const access = await page.evaluate(async base => {
      const [account, catalog] = await Promise.all([
        fetch(base + '/api/auth/me'), fetch(base + '/api/serve/models'),
      ])
      if (!account.ok || !catalog.ok) throw Error('Cannot verify the model access precondition')
      const { auth } = await account.json()
      const { available_models: models } = await catalog.json()
      if (typeof auth !== 'boolean' || !Array.isArray(models)) throw Error('Unknown model access state')
      return { signedIn: auth, selectableModels: models.filter(row => !row.disabled).length }
    }, await apiBase(page))
    save('model-access-' + (++launchCount) + '.json', access)
    expect(access).toEqual({ signedIn: false, selectableModels: 0 })
    await handleFeatureGuide(page)
    const skip = page.getByTestId('landing-skip')
    await page.addLocatorHandler(skip, () => skip.click())
  }
  const identify = async (page: Page, remote: boolean) => {
    const profile = await page.evaluate(async () => (await window.scholarseed.storageConfig()).home)
    expect(profile).toBeTruthy()
    if (!remote) return { profile, processId: desktop.app!.process().pid }
    const session = await page.context().browser()!.newBrowserCDPSession()
    try {
      const { processInfo } = await session.send('SystemInfo.getProcessInfo')
      const parents = processInfo.filter(process => process.type === 'browser')
      expect(parents).toHaveLength(1)
      return { profile, processId: parents[0].id }
    } finally {
      await session.detach()
    }
  }
  let remote = binding ? await bindRemoteRenderer(binding) : undefined
  try {
    let page = remote?.page ?? await desktop.launch()
    if (remote) save('instance.json', remote.script)
    await prepare(page)
    await page.getByTestId('activity-home').click()
    const back = page.getByRole('button', { name: 'Back to Project Center', exact: true })
    if (await back.isVisible()) await back.click()
    await page.getByTestId('home-project-create-top').click()
    const name = 'Reopen-' + randomUUID().slice(0, 8)
    await page.getByTestId('project-create-name').fill(name)
    const created = page.waitForResponse(async response =>
      response.ok() && response.url().includes('/api/content/operations/') &&
      (await response.json()).result?.name === name)
    await page.getByTestId('project-create').click()
    const { result } = await (await created).json()
    const before = await identify(page, Boolean(remote))
    save('start.json', { projectId: result.id, name, ...before })
    await page.screenshot({ path: join(out, 'before.png') })
    if (remote && binding) {
      const command = process.env.SCHOLARSEED_RELAUNCH_COMMAND
      if (!command) throw new Error('Missing lease-bound relaunch command')
      const previous = JSON.parse(binding)
      // The controller owns the lease. Only its refreshed connection travels over stdout.
      let refreshed
      try {
        const { stdout } = await promisify(execFile)(command, [], {
          env: { ...process.env, SCHOLARSEED_TARGETED_CDP: binding },
          timeout: 240_000,
        })
        refreshed = JSON.parse(stdout)
      } catch {
        throw new Error('Lease-bound relaunch failed; inspect the controller receipt')
      }
      expect(new URL(refreshed.url).origin).toBe(new URL(previous.url).origin)
      expect(refreshed.device).toBe(previous.device)
      expect(refreshed.snapshotSha256).toBe(previous.snapshotSha256)
      expect(refreshed.targetId).toBeTruthy()
      expect(refreshed.targetId).not.toBe(previous.targetId)
      await remote.disconnect()
      process.env.SCHOLARSEED_SOURCE_TARGET = refreshed.targetId
      remote = await bindRemoteRenderer(JSON.stringify(refreshed))
      page = remote.page
      save('relaunch-instance.json', remote.script)
    } else {
      await desktop.close()
      page = await desktop.launch()
    }
    await prepare(page)
    await openProjectMenu(page)
    await projectOption(page, name).click()
    await openProjectMenu(page)
    await expect(projectOption(page, name)).toHaveAttribute('aria-current', 'page')
    const projects = await page.evaluate(async base => {
      const response = await fetch(base + '/api/content/projects')
      if (!response.ok) throw Error('Project readback failed: ' + response.status)
      return (await response.json()).projects
    }, await apiBase(page))
    const matches = projects.filter((project: { name: string }) => project.name === name)
    expect(matches).toHaveLength(1)
    save('terminal.json', { projectId: matches[0].id, ...await identify(page, Boolean(remote)), opened: true })
    await page.screenshot({ path: join(out, 'after.png') })
    save('turns.json', { submitted: turns })
    if (remote) expect(remote.errors).toEqual([])
    else {
      const script = await page.locator('script[type="module"][src]').first().evaluate(element => (element as HTMLScriptElement).src)
      expect(new URL(script).origin).toBe(new URL(page.url()).origin)
      const served = await page.request.get(script)
      expect(served.ok()).toBe(true)
      save('instance.json', { relativeScript: new URL(script).pathname.slice(1), scriptSha256: createHash('sha256').update(await served.body()).digest('hex') })
      desktop.assertNoPageErrors()
    }
  } finally {
    if (remote) await remote.disconnect()
    else await desktop.attachArtifacts()
  }
})
