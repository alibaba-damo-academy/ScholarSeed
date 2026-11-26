import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { mkdir } from 'node:fs/promises'
import { chromium, expect } from '@playwright/test'
import { renderServers } from '../../../../test-helpers/render.ts'

const servers = renderServers({ after })
const desktop = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../..')

test(
  'data display examples share actual library rows, interactive controls and complete layout',
  { timeout: 300000 },
  async () => {
    const server = await servers.create({
      cacheKey: 'display-layout',
      configFile: resolve(desktop, 'vite.web.config.ts'),
      root: resolve(desktop, 'src/renderer'),
      server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false },
    })
    await server.listen()
    const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL })
    try {
      const page = await browser.newPage({ viewport: { width: 1440, height: 1100 } })
      await page.addInitScript(() => {
        localStorage.setItem('scholarseed.web.preferences', JSON.stringify({ language: 'en' }))
      })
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
      await page.getByRole('button', { name: /components\/ui/ }).click()
      const menu = page.getByTestId('component-menu-viewport')
      const open = async (name: string) => menu.getByRole('button', { name, exact: true }).click()
      const evidence = resolve(desktop, 'test-results/display-layout')
      await mkdir(evidence, { recursive: true })
      for (const removed of ['Page', 'Attachments', 'Markdown'])
        await expect(menu.getByRole('button', { name: removed, exact: true })).toHaveCount(0)
      await open('Badge')
      const badges = page.locator('#badge')
      const badgeSample = badges.getByTestId('component-example-grid').first()
      await expect(
        badges.getByRole('tablist', { name: 'Badge status', exact: true }).first().getByRole('tab')
      ).toHaveCount(7)
      await badges.getByRole('tab', { name: 'Information', exact: true }).click()
      await expect(badgeSample.locator('.vds-badge')).toContainText('Pending')
      await badges.getByRole('tab', { name: 'Leading icon', exact: true }).click()
      await expect(badgeSample.locator('.vds-badge svg')).toHaveCount(1)
      await badges.getByRole('tab', { name: 'Loading', exact: true }).click()
      await expect(badgeSample.locator('.vds-badge svg')).toHaveCSS('animation-name', 'spin')
      await expect(badges.getByTestId('badge-composition').locator('.vds-badge')).toHaveCount(28)
      for (const display of ['text', 'dot', 'leading', 'trailing']) {
        await expect(
          badges.getByTestId(`badge-composition-${display}`).locator('.vds-card')
        ).toHaveCount(7)
      }
      await expect(badgeSample.locator('.vds-badge')).toHaveCSS('border-radius', '6px')
      await expect(badgeSample.locator('.vds-badge')).toHaveCSS('font-size', '12px')
      const markMetrics: Record<string, unknown> = {}
      for (const size of ['Small', 'Medium']) {
        await badges
          .getByRole('tablist', { name: 'Size', exact: true })
          .getByRole('tab', { name: size, exact: true })
          .click()
        markMetrics[size] = await badgeSample.locator('.vds-badge').evaluate((node) => {
          const style = getComputedStyle(node)
          return [
            node.getBoundingClientRect().height,
            style.fontSize,
            style.paddingLeft,
            style.paddingRight,
            style.lineHeight,
            style.borderRadius,
          ]
        })
      }
      await badges
        .getByTestId('badge-composition')
        .screenshot({ animations: 'disabled', path: resolve(evidence, 'badge-composition.png') })
      await page.screenshot({ animations: 'disabled', path: resolve(evidence, 'badge.png') })
      await open('Tag')
      const tags = page.locator('#tag')
      for (const size of ['Small', 'Medium']) {
        await tags
          .getByRole('tablist', { name: 'Size', exact: true })
          .getByRole('tab', { name: size, exact: true })
          .click()
        const metrics = await tags.locator('.vds-tag').evaluate((node) => {
          const style = getComputedStyle(node)
          return [
            node.getBoundingClientRect().height,
            style.fontSize,
            style.paddingLeft,
            style.paddingRight,
            style.lineHeight,
            style.borderRadius,
          ]
        })
        assert.deepEqual(markMetrics[size], metrics)
      }
      await expect(
        tags.getByRole('tablist', { name: 'Style', exact: true }).getByRole('tab')
      ).toHaveCount(5)
      await tags
        .getByRole('tablist', { name: 'Closable', exact: true })
        .getByRole('tab', { name: 'Yes', exact: true })
        .click()
      await tags.locator('.vds-tag button').click()
      await expect(tags.locator('.vds-tag')).toHaveCount(0)
      await tags.getByRole('button', { name: 'Reset', exact: true }).click()
      await expect(tags.locator('.vds-tag')).toBeVisible()
      await open('Card')
      const cards = page.locator('#card')
      await expect(
        cards.getByRole('tablist', { name: 'Example categories' }).getByRole('tab')
      ).toHaveText(['Emphasis card', 'Plain card', 'Elevated card'])
      const initialShadow = await cards
        .getByTestId('example-preview')
        .locator('.vds-card')
        .evaluate((node) => getComputedStyle(node).boxShadow)
      assert.ok(
        initialShadow === 'none' ||
          !initialShadow.replaceAll('rgba(0, 0, 0, 0)', '').includes('rgb'),
        'default card has no visible shadow'
      )
      await cards
        .getByRole('tablist', { name: 'Show shadow' })
        .getByRole('tab', { name: 'Yes', exact: true })
        .click()
      assert.notEqual(
        await cards
          .getByTestId('example-preview')
          .locator('.vds-card')
          .evaluate((node) => getComputedStyle(node).boxShadow),
        initialShadow
      )
      await open('Divider')
      await page
        .locator('#divider')
        .getByRole('tab', { name: 'Vertical divider', exact: true })
        .click()
      const dividers = page.locator('#divider hr')
      await expect(dividers).toHaveCount(4)
      for (const divider of await dividers.all())
        assert.ok(
          await divider.evaluate(
            (node) =>
              Math.abs(
                node.getBoundingClientRect().height -
                  (parseFloat(getComputedStyle(node.parentElement!).fontSize) - 4)
              ) < 1
          )
        )
      await open('Table/Pagination')
      const tables = page.locator('#table-pagination')
      await expect(tables.locator('.lit-row')).toHaveCount(5)
      await tables.getByRole('checkbox').nth(1).click()
      await expect(tables.getByText('1 papers selected', { exact: true })).toBeVisible()
      await tables.getByRole('tab', { name: 'Radio', exact: true }).click()
      await tables.getByRole('radio').nth(0).click()
      await tables.getByRole('radio').nth(1).click()
      await expect(tables.getByRole('radio', { checked: true })).toHaveCount(1)
      await tables.getByRole('tab', { name: 'Tree data', exact: true }).click()
      await tables.getByRole('button', { name: 'Expand attachments', exact: true }).click()
      await expect(
        tables.getByText('Supplementary data and analysis code', { exact: true })
      ).toBeVisible()
      await tables.getByRole('tab', { name: 'Fixed columns', exact: true }).click()
      const table = tables.getByRole('table')
      const firstCell = table.getByRole('row').nth(1).getByRole('cell').nth(1)
      const beforeX = (await firstCell.boundingBox())!.x
      assert.ok((await firstCell.boundingBox())!.width <= 360)
      await table.evaluate((node) => {
        node.scrollLeft = 220
      })
      assert.ok(await table.evaluate((node) => node.scrollLeft > 0))
      for (const row of await table.getByRole('row').all()) {
        const geometry = await row.evaluate((node) => ({
          width: node.getBoundingClientRect().width,
          scrollWidth: node.scrollWidth,
          lastRight: node.lastElementChild!.getBoundingClientRect().right,
          right: node.getBoundingClientRect().right,
        }))
        assert.ok(geometry.lastRight <= geometry.right + 1, JSON.stringify(geometry))
      }
      assert.ok(Math.abs((await firstCell.boundingBox())!.x - beforeX) < 1)
      await tables
        .getByRole('tablist', { name: 'Show pagination', exact: true })
        .getByRole('tab', { name: 'No', exact: true })
        .click()
      await expect(tables.locator('.lit-row')).toHaveCount(8)
      await expect(tables.locator('.vds-pagination')).toHaveCount(0)
      await page.screenshot({
        animations: 'disabled',
        path: resolve(evidence, 'library-table.png'),
      })
      await open('Carousel')
      const carousel = page.locator('#carousel .vds-carousel')
      const beforeTransform = await carousel.locator('.vds-carousel__content').getAttribute('style')
      await carousel.getByRole('button', { name: /next/i }).click()
      await expect
        .poll(() => carousel.locator('.vds-carousel__content').getAttribute('style'))
        .not.toBe(beforeTransform)
      await page
        .locator('#carousel')
        .getByRole('tab', { name: 'Vertical carousel', exact: true })
        .click()
      const vertical = page.locator('#carousel .vds-carousel')
      const bounds = (await vertical.boundingBox())!
      for (const button of await vertical.getByRole('button').all()) {
        const rect = (await button.boundingBox())!
        assert.ok(Math.abs(rect.x + rect.width / 2 - bounds.x - bounds.width / 2) < 1)
      }
      const firstSlide = vertical.locator('.vds-carousel__item').first()
      const verticalGeometry = await vertical.evaluate((node) =>
        Array.from(
          node.querySelectorAll(
            '.vds-carousel__viewport,.vds-carousel__content,.vds-carousel__item'
          )
        )
          .slice(0, 3)
          .map((part) => ({
            classes: part.className,
            height: part.getBoundingClientRect().height,
            style: getComputedStyle(part).height,
            basis: getComputedStyle(part).flexBasis,
          }))
      )
      assert.ok(
        verticalGeometry[0].height >= 240,
        JSON.stringify({
          verticalGeometry,
          root: await vertical.evaluate((node) => ({
            style: node.getAttribute('style'),
            height: getComputedStyle(node).getPropertyValue('--carousel-item-height'),
          })),
        })
      )
      assert.ok(await firstSlide.evaluate((node) => node.scrollHeight <= node.clientHeight))
      await vertical.getByRole('button', { name: /next/i }).click()
      await expect
        .poll(async () => {
          const viewport = (await vertical.locator('.vds-carousel__viewport').boundingBox())!
          const active = (await vertical.locator('.vds-carousel__item').nth(1).boundingBox())!
          return Math.abs(active.y - viewport.y)
        })
        .toBeLessThan(1)
      await page.screenshot({
        animations: 'disabled',
        path: resolve(evidence, 'carousel-vertical.png'),
      })
      await open('ScrollArea')
      const scrollSection = page.locator('#scroll-area')
      for (const category of ['Vertical scrolling', 'Bidirectional scrolling']) {
        await scrollSection.getByRole('tab', { name: category, exact: true }).click()
        const viewport = scrollSection.locator('.vds-scroll-area__viewport')
        await viewport.hover()
        await page.mouse.wheel(0, 180)
        await expect.poll(() => viewport.evaluate((node) => node.scrollTop)).toBeGreaterThan(0)
        if (category === 'Bidirectional scrolling') {
          await page.mouse.wheel(180, 0)
          await expect.poll(() => viewport.evaluate((node) => node.scrollLeft)).toBeGreaterThan(0)
        }
      }
      await page
        .locator('#scroll-area')
        .getByRole('tab', { name: 'Horizontal scrolling', exact: true })
        .click()
      assert.ok(
        await page
          .locator('#scroll-area .vds-scroll-area__viewport')
          .evaluate((node) => node.scrollWidth > node.clientWidth)
      )
      await open('Resizable')
      const handle = page.locator('#resizable').getByRole('separator')
      const rect = (await handle.boundingBox())!
      await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2)
      await page.mouse.down()
      await page.mouse.move(rect.x + rect.width / 2 + 60, rect.y + rect.height / 2)
      await page.mouse.up()
      await expect(page.locator('#resizable output')).not.toHaveText('Drag offset: 0 px')
      await handle.focus()
      await page.keyboard.press('ArrowRight')
      await page.screenshot({ animations: 'disabled', path: resolve(evidence, 'resizable.png') })
      await open('Chart')
      await expect(
        page.locator('#chart').getByRole('tablist', { name: 'Example categories' }).getByRole('tab')
      ).toHaveCount(9)
      const chartSection = page.locator('#chart')
      await chartSection.getByRole('tab', { name: 'Grouped bar', exact: true }).click()
      await expect(chartSection.locator('[data-testid="markdown-chart"]')).toBeVisible()
      await chartSection.getByRole('tab', { name: 'Stacked bar', exact: true }).click()
      await page.getByRole('button', { name: '中文', exact: true }).click()
      const legendGeometry = await chartSection
        .locator('.openui-chart-legend-container')
        .evaluateAll((nodes) =>
          nodes.map((node) => ({
            text: node.textContent,
            height: node.getBoundingClientRect().height,
            bottom: node.getBoundingClientRect().bottom,
            parentBottom: node.parentElement!.getBoundingClientRect().bottom,
            parentHeight: getComputedStyle(node.parentElement!).height,
            svgHeight: node.parentElement!.querySelector('svg')?.getBoundingClientRect().height,
          }))
        )
      assert.ok(
        legendGeometry.length > 0 &&
          legendGeometry.every(
            (legend) => legend.height > 0 && legend.bottom <= legend.parentBottom + 1
          ),
        JSON.stringify(legendGeometry)
      )
      const clippedLabels = await chartSection.locator('svg text').evaluateAll((nodes) =>
        nodes.flatMap((node) => {
          const bounds = node.getBoundingClientRect()
          let parent: Element | null = node.parentElement
          while (parent) {
            const style = getComputedStyle(parent)
            if (['hidden', 'clip', 'auto', 'scroll'].includes(style.overflowY)) {
              const clip = parent.getBoundingClientRect()
              if (bounds.bottom > clip.bottom + 1)
                return [
                  {
                    text: node.textContent,
                    bottom: bounds.bottom,
                    clipBottom: clip.bottom,
                    classes: parent.className,
                  },
                ]
            }
            parent = parent.parentElement
            if (
              parent?.hasAttribute('data-testid') &&
              parent.getAttribute('data-testid') === 'markdown-chart'
            )
              break
          }
          return []
        })
      )
      assert.deepEqual(clippedLabels, [])
      await expect(page.locator('#chart [data-testid=markdown-chart]')).toBeVisible()
      await page.screenshot({ animations: 'disabled', path: resolve(evidence, 'chart.png') })
      assert.deepEqual(errors, [])
    } finally {
      await browser.close()
    }
  }
)
