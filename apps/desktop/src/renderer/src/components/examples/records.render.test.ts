import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, expect } from '@playwright/test'
import { renderServers } from '../../../../test-helpers/render.ts'
import { LONG_RESEARCH_URL, PAPER_URL, PROJECT_URL, SHORT_RESEARCH_URL } from './Sources.ts'

const servers = renderServers({ after })
const desktop = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../..')

test(
  'execution specimens replay real transcript records and links point to public sources',
  { timeout: 180_000 },
  async () => {
    const server = await servers.create({
      cacheKey: 'execution-records',
      configFile: resolve(desktop, 'vite.web.config.ts'),
      root: resolve(desktop, 'src/renderer'),
      server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false },
    })
    await server.listen()
    const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL })
    try {
      const page = await browser.newPage({ viewport: { width: 1440, height: 1100 } })
      await page.addInitScript(() =>
        localStorage.setItem('scholarseed.web.preferences', JSON.stringify({ language: 'zh' }))
      )
      await page.route(
        (url) => url.pathname.startsWith('/api/'),
        (route) => route.fulfill({ status: 404, json: {} })
      )
      await page.goto(
        new URL('/src/components/examples/official.fixture.html', server.resolvedUrls!.local[0])
          .href
      )
      if (
        !(await page
          .getByTestId('component-menu-viewport')
          .getByRole('button', { name: /执行记录/ })
          .count())
      )
        await page.getByRole('button', { name: /Stream \/ Composer/ }).click()
      await page
        .getByTestId('component-menu-viewport')
        .getByRole('button', { name: /执行记录/ })
        .click()
      const records = page.locator('#conversation-tools')
      await expect(records.getByTestId('component-example-card')).toHaveCount(5)
      const authorization = records.locator('[data-example-id=authorization]')
      await authorization.getByTestId('turn-process-trigger').click()
      await expect(authorization.getByTestId('turn-activity-trigger')).toBeVisible()
      await authorization.getByTestId('turn-activity-trigger').click()
      await authorization
        .getByTestId('tool-run-step')
        .getByRole('button', { expanded: false })
        .first()
        .click()
      await expect(
        authorization.getByText('python scripts/analyze_rna_seq.py', { exact: false })
      ).toBeVisible()
      await expect(authorization.getByText('授权后命令已执行完成', { exact: false })).toBeVisible()
      const clarification = records.locator('[data-example-id=clarification]')
      await clarification.getByTestId('turn-activity-trigger').click()
      await expect(clarification.getByRole('textbox')).toHaveValue(
        '使用治疗前基线队列，排除低质量样本。'
      )
      await expect(clarification.getByRole('textbox')).toHaveAttribute('readonly', '')
      await expect(records.locator('[data-example-id=compression]')).toContainText('上下文已压缩')
      for (const id of ['tool', 'search']) {
        const specimen = records.locator(`[data-example-id=${id}]`)
        await specimen.getByTestId('turn-process-trigger').click()
        for (const trigger of await specimen.getByTestId('turn-activity-trigger').all())
          await expect(trigger).toBeVisible()
      }
      await expect(records.getByText('来源列表暂时无法加载', { exact: false })).toHaveCount(0)
      await records
        .getByRole('tablist', { name: '状态', exact: true })
        .getByRole('tab', { name: '过期', exact: true })
        .click()
      await expect(authorization).toContainText('授权请求在确认前已过期，分析命令未执行。')
      await expect(authorization.getByTestId('turn-process')).toHaveCount(0)
      await expect(clarification.locator('[data-hil-state=stale]')).toBeVisible()
      await records
        .getByRole('tablist', { name: '状态', exact: true })
        .getByRole('tab', { name: '异常', exact: true })
        .click()
      await authorization.getByTestId('turn-process-trigger').click()
      await expect(authorization).toContainText('授权已拒绝')
      await expect(clarification.locator('[data-hil-state=cancelled]')).toBeVisible()
      await page.getByRole('button', { name: /components\/ui/ }).click()
      await page
        .getByTestId('component-menu-viewport')
        .getByRole('button', { name: '链接 Link', exact: true })
        .click()
      const links = page.locator('#link').getByTestId('general-sample').getByRole('link')
      assert.deepEqual(
        await links.evaluateAll((nodes) => nodes.map((n) => n.getAttribute('href'))),
        [PAPER_URL, SHORT_RESEARCH_URL, PROJECT_URL, LONG_RESEARCH_URL]
      )
      await expect(links.nth(2)).toHaveAttribute('target', '_blank')
      await expect(links.nth(0)).toHaveText('阅读《Attention Is All You Need》')
      await expect(links.nth(1)).toHaveText(SHORT_RESEARCH_URL)
      await expect(links.nth(2)).toHaveText('在新标签页访问 ScholarSeed')
      await expect(links.nth(3)).toHaveText(LONG_RESEARCH_URL)
    } finally {
      await browser.close()
    }
  }
)
