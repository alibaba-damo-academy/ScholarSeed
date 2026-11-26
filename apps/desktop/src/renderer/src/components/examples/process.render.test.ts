import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, expect } from '@playwright/test'
import { renderServers } from '../../../../test-helpers/render.ts'

const servers = renderServers({ after })
const desktop = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../..')

test(
  'process and workbench controls update the real component previews',
  { timeout: 300000 },
  async () => {
    const server = await servers.create({
      cacheKey: 'process-materials',
      configFile: resolve(desktop, 'vite.web.config.ts'),
      root: resolve(desktop, 'src/renderer'),
      server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false },
    })
    await server.listen()
    const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL })
    try {
      const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
      const errors: string[] = []
      page.on('pageerror', (error) => errors.push(error.message))
      await page.route(
        (url) => url.pathname.startsWith('/api/'),
        (route) => route.fulfill({ status: 404, json: {} })
      )
      await page.goto(
        new URL('/src/components/examples/official.fixture.html', server.resolvedUrls!.local[0])
          .href
      )
      await page.waitForLoadState('networkidle')
      const directoryToggle = page.getByRole('button', { name: /^Conversation components / })
      if ((await directoryToggle.getAttribute('aria-expanded')) !== 'true')
        await directoryToggle.click()
      await page.getByRole('button', { name: 'Errors and interruptions', exact: true }).click()
      const exceptions = page.locator('#conversation-exceptions')
      await expect(exceptions.getByText('Include action buttons', { exact: true })).toBeVisible()
      const toggle = exceptions.getByRole('switch', { name: 'Include action buttons', exact: true })
      await toggle.click()
      await expect(exceptions.getByTestId('processing-alert').getByRole('button')).toHaveCount(0)
      await exceptions.getByRole('button', { name: 'Reset', exact: true }).click()
      await expect(toggle).toHaveAttribute('aria-checked', 'true')
      await expect(exceptions.getByTestId('processing-alert').getByRole('button')).toHaveCount(3)

      await page.getByRole('button', { name: 'Execution plan', exact: true }).click()
      await expect(
        page.locator('#conversation-plan [data-testid=component-example-card]')
      ).toHaveCount(4)
      await expect(
        page
          .locator('#conversation-plan')
          .getByRole('heading', { name: 'Ready to resume', exact: true })
      ).toBeVisible()

      await page.getByRole('button', { name: 'Execution records', exact: true }).click()
      const records = page.locator('#conversation-tools')
      await expect(records.getByTestId('component-example-card')).toHaveCount(5)
      await records.getByRole('tab', { name: 'Expired', exact: true }).click()
      await records.getByRole('tab', { name: 'Failed', exact: true }).click()
      await expect(records.getByTestId('context-compaction')).toBeVisible()

      await page
        .getByRole('button', { name: 'Task overview SessionArtifacts', exact: true })
        .click()
      const overview = page.locator('#session-artifacts')
      await expect(overview.getByTestId('overview-sample')).toHaveCount(5)
      await overview.getByRole('tab', { name: 'Empty', exact: true }).click()
      await expect(overview.getByTestId('overview-sample').first()).toHaveAttribute(
        'data-state',
        'empty'
      )

      await page.getByRole('button', { name: 'Research results and review', exact: true }).click()
      const research = page.locator('#conversation-results')
      for (const kind of ['Research results', 'Research review']) {
        await research.getByRole('tab', { name: kind, exact: true }).click()
        for (const label of ['20 records', '5 records', 'Empty', 'Error']) {
          await research.getByRole('tab', { name: label, exact: true }).click()
          await expect(research.getByTestId('research-sidebar')).toBeVisible()
          await expect(research.getByTestId('research-sample')).toHaveCount(2)
          await expect(
            research.getByText('This review snapshot is temporarily unreadable', { exact: false })
          ).toHaveCount(0)
          if (kind === 'Research review' && (label === '20 records' || label === '5 records'))
            await expect(
              research.getByTestId('research-sidebar').getByRole('table').first().getByRole('row')
            ).toHaveCount(label === '20 records' ? 21 : 6)
        }
      }
      await research.getByRole('tab', { name: '20 records', exact: true }).click()
      await expect(
        research.getByRole('button', {
          name: '20. Reproducible single-cell environments and computation costs',
          exact: true,
        })
      ).toBeAttached()
      await research
        .locator('[data-surface=conversation]')
        .getByRole('button', { name: 'View', exact: true })
        .click()
      const dialog = page.getByRole('dialog')
      await expect(dialog).toBeVisible()
      const bounds = await dialog.boundingBox()
      assert.ok(bounds && bounds.width > 1100 && bounds.x >= 0 && bounds.x + bounds.width <= 1440)
      await page.keyboard.press('Escape')
      await expect(dialog).toHaveCount(0)
      assert.deepEqual(errors, [])
    } finally {
      await browser.close()
    }
  }
)
