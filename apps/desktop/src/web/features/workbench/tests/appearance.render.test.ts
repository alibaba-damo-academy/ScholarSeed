import path from 'node:path'
import test from 'node:test'
import { expect, type Page } from '@playwright/test'
import { renderFixture } from '../../../../../tests/helpers/render.ts'

async function token(page: Page, name: string): Promise<string> {
  const value = await page
    .locator('html')
    .evaluate((element, name) => getComputedStyle(element).getPropertyValue(name).trim(), name)
  return /^#[0-9a-f]{6}$/i.test(value)
    ? `rgb(${[1, 3, 5].map((offset) => Number.parseInt(value.slice(offset, offset + 2), 16)).join(', ')})`
    : value
}

test('Markdown editing controls and code colors follow light, dark and system tokens', async (context) => {
  const fixture = await renderFixture(path.resolve(import.meta.dirname, '../../..'))
  context.after(() => fixture.close())
  const page = await fixture.page(context)
  await page.goto(`${fixture.url}features/workbench/tests/appearance.render.fixture.html`)
  const code = page.locator('.milkdown-code-block')
  await expect(code).toBeVisible()
  for (const system of ['dark', 'light'] as const) {
    await page.emulateMedia({ colorScheme: system })
    for (const selected of ['dark', 'light', 'system'] as const) {
      await page.getByRole('button', { name: selected, exact: true }).click()
      await expect(page.locator('html')).toHaveAttribute(
        'data-theme',
        selected === 'system' ? system : selected
      )
      await page.getByText('Hover this paragraph.', { exact: true }).hover()
      const handles = page.locator('.milkdown-block-handle svg')
      await expect(handles).toHaveCount(2)
      for (const handle of await handles.all())
        await expect(handle).toHaveCSS('fill', await token(page, '--icon-outline-default'))
      await code.hover()
      await code.locator('.language-button').click()
      await expect(code.locator('.list-wrapper')).toHaveCSS(
        'background-color',
        await token(page, '--bg-white-default')
      )
      await code.locator('.search-input').press('Escape')
      await expect(code.locator('.language-button')).toHaveCSS(
        'color',
        await token(page, '--text-secondary')
      )
      await expect(code.locator('.cm-editor')).toHaveCSS('color', await token(page, '--code-text'))
      await expect(code.getByText('echo', { exact: true })).toHaveCSS(
        'color',
        await token(page, '--code-keyword')
      )
      await expect(code.locator('.cm-gutters')).toHaveCSS(
        'color',
        await token(page, '--text-tertiary')
      )
      await code.locator('.cm-content').click()
      await expect(code.locator('.cm-activeLine').first()).toHaveCSS(
        'background-color',
        await token(page, '--other-overlay-1')
      )
    }
  }
})

test('language menus stay inside the viewport and scrolling editor, and retain search and keyboard selection', async (context) => {
  const fixture = await renderFixture(path.resolve(import.meta.dirname, '../../..'))
  context.after(() => fixture.close())
  const page = await fixture.page(context)
  for (const viewport of [
    { width: 900, height: 650 },
    { width: 480, height: 360 },
  ]) {
    await page.setViewportSize(viewport)
    await page.goto(`${fixture.url}features/workbench/tests/appearance.render.fixture.html`)
    const code = page.locator('.milkdown-code-block')
    await code.scrollIntoViewIfNeeded()
    await code.hover()
    const trigger = code.locator('.language-button')
    await trigger.click()
    const picker = code.locator('.list-wrapper')
    const list = code.getByRole('listbox')
    await expect(picker).toBeVisible()
    const withinBounds = async (): Promise<void> => {
      await expect
        .poll(async () => {
          const bounds = await picker.boundingBox()
          const editor = await page.locator('.vds-markdown-crepe').boundingBox()
          return Boolean(
            bounds &&
            editor &&
            bounds.x >= 0 &&
            bounds.y >= editor.y &&
            bounds.x + bounds.width <= viewport.width &&
            bounds.y + bounds.height <= Math.min(viewport.height, editor.y + editor.height)
          )
        })
        .toBe(true)
    }
    await withinBounds()
    expect(await list.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true)
    await page.locator('.vds-markdown-crepe').hover()
    await page.mouse.wheel(0, 40)
    await withinBounds()
    await code.locator('.search-input').fill('yaml')
    const item = list.getByRole('listitem').filter({ hasText: /^YAML$/ })
    await expect(item).toBeVisible()
    await item.focus()
    await item.press('Enter')
    await expect(trigger).toContainText('YAML')
    await expect(picker).toHaveCount(0)
    await code.hover()
    await trigger.click()
    await code.locator('.search-input').press('Escape')
    await expect(picker).toHaveCount(0)
    await expect(trigger).toBeFocused()
  }
})
