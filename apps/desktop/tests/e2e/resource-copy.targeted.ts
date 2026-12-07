import { expect, test } from '@playwright/test'
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { DesktopSession, apiBase } from './fixtures/electron'
import { handleFeatureGuide } from './fixtures/onboarding'
import { bindRemoteRenderer } from './fixtures/remote'
import { createRuntime } from './fixtures/runtime'

test('conflict-free COPY import', async ({}, info) => {
  const root = resolve(__dirname, '../../../..')
  const out = process.env.SCHOLARSEED_EVALUATION_OUTPUT!
  const save = (name: string, value: unknown) =>
    writeFileSync(join(out, name), JSON.stringify(value, null, 2))
  const binding = process.env.SCHOLARSEED_TARGETED_CDP
  delete process.env.SCHOLARSEED_TARGETED_CDP
  delete process.env.SCHOLARSEED_AUTOMATED_CDP
  const remote = binding ? await bindRemoteRenderer(binding) : undefined
  const runtime = createRuntime(info)
  const desktop = new DesktopSession(runtime, info, {
    preserveNavigation: true,
    webmcp: true,
    workbenchTimeoutMs: 180_000,
  })
  try {
    const page = remote?.page ?? (await desktop.launch())
    if (remote) {
      save('instance.json', { ...remote.script, url: page.url() })
    } else {
      const appRoot = await desktop.app!.evaluate(({ app }) => app.getAppPath())
      expect(resolve(appRoot)).toBe(resolve(root, 'apps/desktop'))
      const scriptUrl = await page
        .locator('script[type="module"][src]')
        .first()
        .evaluate((node) => (node as HTMLScriptElement).src)
      expect(new URL(scriptUrl).origin).toBe(new URL(page.url()).origin)
      const served = await page.request.get(scriptUrl)
      expect(served.ok()).toBeTruthy()
      const relativeScript = new URL(scriptUrl).pathname.slice(1)
      const digest = (data: Buffer) => createHash('sha256').update(data).digest('hex')
      const scriptSha256 = digest(await served.body())
      expect(scriptSha256).toBe(digest(readFileSync(join(appRoot, 'out/renderer', relativeScript))))
      save('instance.json', {
        appRoot,
        relativeScript,
        scriptSha256,
        pid: desktop.app!.process().pid,
        url: page.url(),
        home: runtime.home,
      })
    }
    await handleFeatureGuide(page)
    const home = page.getByTestId('activity-home')
    const skip = page.getByTestId('landing-skip')
    await expect(home.or(skip).first()).toBeVisible({ timeout: 180_000 })
    await page.addLocatorHandler(skip, () => skip.click())
    if (remote) {
      const devtools = page
        .context()
        .pages()
        .find((tab) => tab.url().startsWith('devtools://'))
      if (devtools) await devtools.getByRole('button', { name: 'Close', exact: true }).click()
    }
    await home.click()
    const back = page.getByRole('button', { name: /^(Back to Project Center|返回项目中心)$/i })
    if (await back.isVisible()) await back.click()
    await page.getByTestId('home-project-create-top').click()
    const name = 'COPY-' + randomUUID().slice(0, 8)
    await page.getByTestId('project-create-name').fill(name)
    const committed = page.waitForResponse(
      async (response) =>
        response.url().includes('/api/content/operations/') &&
        response.ok() &&
        (await response.json()).result?.name === name
    )
    await page.getByTestId('project-create').click()
    const { result: project } = await (await committed).json()
    await page.getByTestId('project-library').click()
    await expect(page.getByTestId('material-list')).toBeVisible()
    const path = 'resources/item-001.md'
    const row = page.getByTestId('material-' + path)
    await expect(
      page.getByTestId('material-list').getByText(/^(No resources|暂无资料)$/)
    ).toBeVisible()
    await expect(row).toHaveCount(0)
    const fixture = 'examples/projects/resource-pagination/files/pages/item-001.md'
    const digest = (p: string) =>
      createHash('sha256')
        .update(readFileSync(join(root, p)))
        .digest('hex')
    save('start.json', { project: project.id, path, sourceSha256: digest(fixture), absent: true })
    save('control-fixture.json', { sha256: digest(fixture.replace('001', '002')) })
    writeFileSync(join(out, 'before.txt'), await page.getByTestId('material-list').ariaSnapshot())
    await page.screenshot({ path: join(out, 'before.png') })
    await page
      .getByTestId('material-list')
      .getByRole('button', { name: /New resource|新建资料/i })
      .click()
    await page.getByRole('menuitem', { name: /Import resource|导入资料/i }).click()
    const zone = page.getByTestId('import-copy')
    await expect(zone).toBeVisible()
    const box = (await zone.boundingBox())!
    const file = remote ? process.env.SCHOLARSEED_COPY_FIXTURE : join(root, fixture)
    if (!file) throw new Error('Missing fixture path on target')
    const submitted = page.waitForResponse(
      (r) => r.url().endsWith('/api/resource/import-jobs') && r.request().method() === 'POST'
    )
    const session = await page.context().newCDPSession(page)
    try {
      for (const type of ['dragEnter', 'dragOver', 'drop'] as const) {
        await session.send('Input.dispatchDragEvent', {
          type,
          x: box.x + box.width / 2,
          y: box.y + box.height / 2,
          data: { items: [], files: [file], dragOperationsMask: 1 },
        })
      }
    } finally {
      await session.detach()
    }
    const { job } = await (await submitted).json()
    const base = await apiBase(page)
    const get = (route: string) =>
      page.evaluate(async (url) => {
        const res = await fetch(url, { credentials: 'include' })
        if (!res.ok) throw new Error('Read failed: ' + res.status + ' ' + url)
        return res.json()
      }, base + route)
    let receipt
    await expect
      .poll(
        async () => {
          receipt = (await get('/api/resource/import-jobs/' + encodeURIComponent(job.id))).job
          save('receipt.json', receipt)
          return receipt.status
        },
        { timeout: 45_000 }
      )
      .toBe('completed')
    await expect(row).toBeVisible()
    await expect(page.locator('.vds-toaster').getByRole('status')).toHaveCount(0, {
      timeout: 30_000,
    })
    writeFileSync(join(out, 'after.txt'), await page.getByTestId('material-list').ariaSnapshot())
    await page.screenshot({ path: join(out, 'after.png') })
    const query = new URLSearchParams({ project: project.id, path }).toString()
    const projectQuery = '?project=' + encodeURIComponent(project.id)
    const capability = await get('/api/resource/capability?' + query)
    const versions = await get(
      '/api/resource/files/' + encodeURIComponent(capability.file_id) + '/versions' + projectQuery
    )
    save('versions.json', { fileId: capability.file_id, total: versions.total })
    const v = versions.versions[0]
    const hash = (route: string) =>
      page.evaluate(async (url) => {
        const res = await fetch(url, { credentials: 'include' })
        if (!res.ok) throw new Error('Content read failed: ' + res.status)
        const bytes = await crypto.subtle.digest('SHA-256', await res.arrayBuffer())
        return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('')
      }, base + route)
    save('terminal.json', {
      visiblePath: path,
      fileId: capability.file_id,
      copySha256: await hash('/api/resource/raw?' + query),
      version: {
        id: v.id,
        file_id: v.file_id,
        sequence: v.sequence,
        total: versions.total,
        sha256: await hash(
          '/api/resource/versions/' + encodeURIComponent(v.id) + '/content' + projectQuery
        ),
      },
    })
    if (remote) {
      save('renderer.json', { errors: remote.errors })
      expect(remote.errors).toEqual([])
    } else desktop.assertNoPageErrors()
  } catch (error) {
    save('error.json', { message: String(error) })
    const failedPage = remote?.page ?? desktop.page
    if (failedPage && !failedPage.isClosed()) {
      await failedPage.screenshot({ path: join(out, 'failure.png'), timeout: 5000 }).catch(() => {})
      await failedPage
        .locator('body')
        .ariaSnapshot({ timeout: 5000 })
        .then((snapshot) => writeFileSync(join(out, 'failure.txt'), snapshot))
        .catch(() => {})
    }
    throw error
  } finally {
    if (remote) await remote.disconnect()
    else await desktop.attachArtifacts()
  }
})
