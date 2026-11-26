import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, expect } from '@playwright/test'
import { renderServers } from '../../../../test-helpers/render.ts'
import { markdownTypes } from './prose.ts'
import english from '../../../../localization/locales/en/examples.json' with { type: 'json' }

const servers = renderServers({ after })
const desktop = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../..')

test(
  'Markdown categories retain every variant and compose all twelve types in a research notebook',
  { timeout: 300000 },
  async () => {
    const server = await servers.create({
      cacheKey: 'markdown-categories',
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
      await page
        .getByTestId('conversation-directory')
        .getByRole('button', { name: 'Markdown', exact: true })
        .click()
      const markdown = page.locator('#markdown')
      const categories = markdown.getByRole('tablist', { name: 'Example categories', exact: true })
      await expect(categories.getByRole('tab')).toHaveCount(12)
      for (const type of markdownTypes) {
        const label = english.markdownExamples.types[type.id]
        await categories.getByRole('tab', { name: label, exact: true }).click()
        await expect(categories.getByRole('tab', { name: label, exact: true })).toHaveAttribute(
          'aria-selected',
          'true'
        )
        await expect(
          markdown
            .getByTestId('component-example-grid')
            .first()
            .getByTestId('component-example-card')
        ).toHaveCount(type.scenes.length)
      }
      const composition = markdown.getByTestId('markdown-composition')
      assert.deepEqual(
        await composition
          .locator('[data-markdown-type]')
          .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-markdown-type'))),
        [
          'text',
          'lists',
          'quotes',
          'links',
          'images',
          'formulas',
          'tables',
          'charts',
          'citations',
          'code',
          'mermaid',
          'divider',
        ]
      )
      await expect(composition.locator('[data-markdown-type=tables] table tr')).toHaveCount(4)
      await expect(composition.locator('[data-markdown-type=images] img').first()).toBeAttached()
      await expect(
        composition.locator('[data-markdown-type=citations]').getByTestId('markdown-citation')
      ).toHaveCount(1)
      await expect(
        composition.locator('[data-markdown-type=formulas] .katex-display')
      ).toBeAttached()
      await expect(composition.locator('[data-markdown-type=mermaid] img').first()).toBeAttached()
      await expect(
        composition
          .locator('[data-markdown-type=charts] canvas, [data-markdown-type=charts] svg')
          .first()
      ).toBeAttached()
      await expect(composition.locator('[data-markdown-type=divider] hr')).toHaveCount(1)
      await page.setViewportSize({ width: 1024, height: 900 })
      await categories.scrollIntoViewIfNeeded()
      assert.ok(
        await categories.getByRole('tab').evaluateAll((nodes) =>
          nodes.every((node) => {
            const rect = node.getBoundingClientRect()
            return rect.left >= 0 && rect.right <= innerWidth
          })
        )
      )
      await page.getByRole('button', { name: 'Reset', exact: true }).click()
      await expect(categories.getByRole('tab').first()).toHaveAttribute('aria-selected', 'true')
      assert.deepEqual(errors, [])
    } finally {
      await browser.close()
    }
  }
)
