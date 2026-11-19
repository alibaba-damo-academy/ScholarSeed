import path from 'node:path'
import test from 'node:test'
import { chromium, expect } from '@playwright/test'
import { renderFixture } from '../../../../test-helpers/render.ts'

test('conversation find changes placement without losing the query, active match or focus', async (context) => {
  const fixture = await renderFixture(path.resolve(import.meta.dirname, '..'), {
    launch: () => chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL }),
  })
  context.after(() => fixture.close())
  const page = await fixture.page(context)
  await page.setViewportSize({ width: 900, height: 660 })
  await page.goto(`${fixture.url}assistant/Finder.render.fixture.html`)
  await page.getByRole('button', { name: 'Find', exact: true }).click()
  const panel = page.getByTestId('conversation-find')
  const input = panel.getByRole('textbox')
  await expect(panel).toHaveAttribute('data-presentation', 'inline')
  await expect(panel.getByRole('button', { name: '关闭搜索（Esc）' })).toHaveCount(0)
  await expect(page.getByTestId('header-slot').getByRole('textbox')).toBeVisible()
  await expect(input).toBeFocused()
  await input.fill('Research')
  await input.press('Enter')
  await expect(panel.getByRole('status')).toHaveText('2 / 2')
  await input.press('ArrowLeft')
  const selection = await input.evaluate((element: HTMLInputElement) => element.selectionStart)
  await page.setViewportSize({ width: 400, height: 660 })
  await expect(panel).toHaveAttribute('data-presentation', 'floating')
  await expect(panel.getByRole('button', { name: '关闭搜索（Esc）' })).toHaveCount(0)
  await expect(input).toBeFocused()
  await expect(input).toHaveValue('Research')
  await expect(panel.getByRole('status')).toHaveText('2 / 2')
  expect(await input.evaluate((element: HTMLInputElement) => element.selectionStart)).toBe(
    selection
  )
  expect((await panel.boundingBox())!.width).toBeLessThanOrEqual(360)
  await page.setViewportSize({ width: 900, height: 660 })
  await expect(panel).toHaveAttribute('data-presentation', 'inline')
  await expect(input).toBeFocused()
  await input.press('Shift+Enter')
  await expect(panel.getByRole('status')).toHaveText('1 / 2')
  await input.press('Escape')
  await expect(panel).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Find', exact: true })).toBeFocused()
})
