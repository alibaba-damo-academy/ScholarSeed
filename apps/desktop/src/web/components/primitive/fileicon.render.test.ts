import path from 'node:path'
import test from 'node:test'
import { expect } from '@playwright/test'
import { renderFixture } from '../../../../tests/helpers/render.ts'

const palettes = {
  blue: [
    ['#E4F1FF', '#C1DDFF', '#0F86FF'],
    ['#0f2338', '#1f4a6e', '#5aa0f2'],
  ],
  red: [
    ['#F7E6E6', '#F8C3C3', '#FE3737'],
    ['#2a1414', '#5a2323', '#f25a5a'],
  ],
  green: [
    ['#E9F6F3', '#C1E6DD', '#20A884'],
    ['#15211b', '#1f442d', '#67a67c'],
  ],
  cyan: [
    ['#DDF5FF', '#B1E9FF', '#00AEFF'],
    ['#0f2a2a', '#1f5a5a', '#4fd1d1'],
  ],
  amber: [
    ['#FFF7DF', '#F7D08D', '#FEB131'],
    ['#2a1a0f', '#5a3416', '#f59e42'],
  ],
} as const
const families = {
  text: 'blue',
  pdf: 'red',
  word: 'blue',
  ppt: 'red',
  excel: 'green',
  image: 'blue',
  html: 'cyan',
  tsx: 'blue',
  mov: 'blue',
  music: 'blue',
  zip: 'blue',
  folder: 'amber',
  unknown: 'blue',
} as const
const rgb = (hex: string): string =>
  `rgb(${[1, 3, 5].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16)).join(', ')})`

test('all file assets inherit exact light/dark palettes at each size and follow system changes', async (context) => {
  const fixture = await renderFixture(path.resolve(import.meta.dirname, '..'))
  context.after(() => fixture.close())
  const page = await fixture.page(context)
  await page.goto(`${fixture.url}primitive/fileicon.render.fixture.html`)
  for (const system of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: system })
    for (const selected of ['light', 'dark', 'system'] as const) {
      await page.getByRole('button', { name: selected, exact: true }).click()
      const effective = selected === 'system' ? system : selected
      await expect(page.locator('html')).toHaveAttribute('data-theme', effective)
      for (const [kind, family] of Object.entries(families)) {
        const icons = page.getByTestId(kind).locator('svg')
        await expect(icons).toHaveCount(3)
        const colors = palettes[family][effective === 'dark' ? 1 : 0]
        for (const [index, size] of [16, 24, 32].entries()) {
          const icon = icons.nth(index)
          await expect(icon).toHaveCSS('width', `${size}px`)
          await expect(icon).toHaveCSS('height', `${size}px`)
          for (const [role, color] of ['surface', 'outline', 'symbol'].map((role, index) => [
            role,
            colors[index],
          ])) {
            const paths = icon.locator(`[fill="var(--vds-file-icon-${family}-${role})"]`)
            expect(await paths.count()).toBeGreaterThan(0)
            for (const entry of await paths.all()) await expect(entry).toHaveCSS('fill', rgb(color))
          }
        }
      }
    }
  }
  // The active system setting must update without remounting the icons.
  await page.emulateMedia({ colorScheme: 'light' })
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await expect(page.getByTestId('pdf').locator('path').first()).toHaveCSS('fill', rgb('#F7E6E6'))
  // Before theme hydration the CSS media fallback must also honor system dark.
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.locator('html').evaluate((element) => delete element.dataset.theme)
  await expect(page.getByTestId('html').locator('path').first()).toHaveCSS('fill', rgb('#0f2a2a'))
  await page.getByRole('button', { name: 'light', exact: true }).click()
  await expect(page.getByTestId('html').locator('path').first()).toHaveCSS('fill', rgb('#DDF5FF'))
  const ids = await page.locator('svg [id]').evaluateAll((elements) => elements.map((el) => el.id))
  expect(new Set(ids).size).toBe(ids.length)
  await page.setViewportSize({ width: 480, height: 800 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(480)
})
