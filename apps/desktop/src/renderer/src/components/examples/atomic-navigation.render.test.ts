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
  'atomic navigation provides breadcrumb sizes, tab appearances and visible menu variants',
  { timeout: 300000 },
  async () => {
    const server = await servers.create({
      cacheKey: 'atomic-navigation',
      configFile: resolve(desktop, 'vite.web.config.ts'),
      root: resolve(desktop, 'src/renderer'),
      server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false },
    })
    await server.listen()
    const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL })
    try {
      const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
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
      const evidence = resolve(desktop, 'test-results/atomic-examples')
      await mkdir(evidence, { recursive: true })
      const open = async (id: string) => {
        await page
          .getByTestId('component-menu-viewport')
          .getByRole('button', { name: id, exact: true })
          .click()
      }
      await page.getByRole('button', { name: /components\/ui/ }).click()
      await open('Button')
      for (const [grade, pixels] of [
        ['S', 24],
        ['M', 28],
        ['L', 32],
        ['XL', 36],
        ['XXL', 40],
      ] as const) {
        const option = page
          .locator('#button')
          .getByRole('tablist', { name: 'Size', exact: true })
          .getByRole('tab', { name: grade, exact: true })
        await option.click()
        await expect(
          page.getByTestId('button-sample').first().getByRole('button').first()
        ).toHaveCSS('height', `${pixels}px`)
        await option.hover()
        await expect(page.getByRole('tooltip').last()).toHaveText(`${pixels}px`)
      }
      await open('Breadcrumb')
      await expect(
        page.getByRole('tablist', { name: 'Example categories', exact: true })
      ).toHaveCount(0)
      await page.locator('#breadcrumb').getByRole('tab', { name: 'L', exact: true }).click()
      await expect(page.locator('#breadcrumb [data-breadcrumb-size=large]')).toBeVisible()
      await page.screenshot({ animations: 'disabled', path: resolve(evidence, 'breadcrumb.png') })
      await open('NavigationTabs')
      await page
        .locator('#navigation-tabs')
        .getByRole('tab', { name: 'Multiple tabs', exact: true })
        .click()
      await expect(
        page.locator('#navigation-tabs [data-testid=document-navigation-sample]')
      ).toHaveCount(1)
      await expect(
        page
          .locator('#navigation-tabs [data-testid=document-navigation-sample] [role=tab]')
          .filter({ visible: true })
      ).toHaveCount(8)
      await expect(page.locator('#navigation-tabs [data-appearance=underline]')).toHaveCount(0)
      await open('Tabs')
      await expect(
        page.getByRole('tablist', { name: 'Example categories', exact: true })
      ).toHaveCount(1)
      const tabs = page.locator('#tabs')
      for (const label of ['Lightweight tabs', 'Standard tabs', 'Navigation tabs']) {
        await tabs
          .getByRole('tablist', { name: 'Example categories' })
          .getByRole('tab', { name: label, exact: true })
          .click()
        await tabs.getByRole('tab', { name: 'Icons only', exact: true }).click()
        await expect(tabs.getByTestId('content-tabs').getByRole('tab')).toHaveCount(3)
        await tabs.getByTestId('content-tabs').getByRole('tab').nth(1).click()
        await expect(
          tabs.getByTestId('content-tabs').getByRole('tabpanel').filter({ visible: true })
        ).toContainText('24')
      }
      await open('DropdownMenu')
      await expect(
        page.getByRole('tablist', { name: 'Example categories', exact: true })
      ).toHaveCount(1)
      const menu = page.locator('#dropdown-menu')
      await expect(
        menu.getByRole('tablist', { name: 'Example categories' }).getByRole('tab')
      ).toHaveCount(11)
      await expect(menu.frameLocator('iframe').getByRole('menu')).toBeVisible()
      const frame = menu.frameLocator('iframe')
      const buttonRect = await frame
        .getByRole('button', { name: 'Open menu', exact: true })
        .boundingBox()
      const menuRect = await frame.getByRole('menu').boundingBox()
      assert.ok(buttonRect && menuRect && menuRect.y >= buttonRect.y + buttonRect.height)
      assert.ok(buttonRect.width < 200)
      await page.screenshot({
        animations: 'disabled',
        path: resolve(evidence, 'dropdown-menu.png'),
      })
      await open('ContextMenu')
      await expect(
        page.getByRole('tablist', { name: 'Example categories', exact: true })
      ).toHaveCount(1)
      await expect(
        page
          .locator('#context-menu')
          .getByRole('tablist', { name: 'Example categories' })
          .getByRole('tab')
      ).toHaveCount(8)
      for (const [name, id] of [
        ['Input', 'input'],
        ['Textarea', 'textarea'],
      ]) {
        await open(name)
        const section = page.locator('#' + id)
        await section
          .getByRole('tablist', { name: 'Character limit', exact: true })
          .getByRole('tab', { name: 'Show', exact: true })
          .click()
        const field = section.getByRole('textbox').first()
        await field.fill('RNA-seq')
        await expect(field).toHaveAttribute('maxlength', id === 'input' ? '80' : '300')
        await expect(
          section.getByText(id === 'input' ? '7 / 80' : '7 / 300', { exact: true }).first()
        ).toBeVisible()
        const counterInside = await field.evaluate((node) => {
          const counter = node.parentElement?.querySelector('[data-slot="character-count"]')
          if (!counter) return false
          const box = node.getBoundingClientRect()
          const count = counter.getBoundingClientRect()
          return (
            count.x >= box.x &&
            count.right <= box.right &&
            count.y >= box.y &&
            count.bottom <= box.bottom
          )
        })
        assert.ok(counterInside, 'character count must be inside the control outline')
        await page.screenshot({
          animations: 'disabled',
          path: resolve(evidence, `${id}-count.png`),
        })
        await section
          .getByRole('tablist', { name: 'State', exact: true })
          .getByRole('tab', { name: 'Error', exact: true })
          .click()
        await expect(
          section.getByText(id === 'input' ? '0 / 80' : '0 / 300', { exact: true }).first()
        ).toBeVisible()
      }
      await open('Checkbox')
      const checkboxes = page.locator('#checkbox')
      await expect(
        checkboxes.getByRole('tablist', { name: 'State', exact: true }).getByRole('tab')
      ).toHaveCount(3)
      await checkboxes.getByRole('tab', { name: 'Disabled', exact: true }).click()
      await expect(checkboxes.getByRole('checkbox')).toHaveCount(3)
      await expect(
        checkboxes.locator('[data-example-id="checkbox:v1"]').getByRole('checkbox')
      ).toBeChecked()
      for (const checkbox of await checkboxes.getByRole('checkbox').all())
        await expect(checkbox).toBeDisabled()
      await open('Select')
      for (const controlSize of ['M', 'XL']) {
        await page
          .locator('#select')
          .getByRole('tablist', { name: 'Size', exact: true })
          .getByRole('tab', { name: controlSize, exact: true })
          .click()
        const selectGeometry = await page
          .locator('#select [data-example-id] .vds-select__trigger-icon')
          .evaluateAll((icons) =>
            icons.map((icon) => {
              const control = icon.closest('button') ?? icon.parentElement?.querySelector('select')
              const rect = icon.getBoundingClientRect()
              return {
                size: getComputedStyle(icon).fontSize,
                height: control?.getBoundingClientRect().height,
                right: (control?.getBoundingClientRect().right ?? 0) - rect.right,
              }
            })
          )
        assert.equal(selectGeometry.length, 4)
        for (const geometry of selectGeometry) {
          assert.equal(geometry.size, controlSize === 'M' ? '14px' : '16px')
          assert.equal(geometry.height, controlSize === 'M' ? 28 : 36)
          assert.ok(
            Math.abs(geometry.right - selectGeometry[0].right) < 1,
            JSON.stringify(selectGeometry)
          )
        }
        await page
          .locator('#select')
          .screenshot({ path: resolve(evidence, `select-${controlSize.toLowerCase()}.png`) })
      }
      await page
        .locator('#select')
        .getByRole('tablist', { name: 'Label size' })
        .getByRole('tab', { name: 'S', exact: true })
        .click()
      await expect(
        page.locator('#select [data-example-id="select:v0"] .vds-field__label')
      ).toHaveCSS('font-size', '12px')
      await open('Radio')
      for (const radio of await page.locator('#radio').getByRole('radio').all())
        await expect(radio).toBeEnabled()
      await open('InputOTP')
      const controlled = page.locator('#input-otp [data-example-id="input-otp:v3"]')
      await expect(controlled.getByRole('textbox')).toHaveCount(3)
      await controlled.getByRole('textbox').first().fill('7')
      await expect(controlled.getByRole('textbox').first()).toHaveValue('7')
      assert.equal(
        await controlled
          .getByRole('textbox')
          .first()
          .evaluate((node) => getComputedStyle(node).textAlign),
        'center'
      )
      await open('Toggle/ToggleGroup')
      await expect(
        page.getByRole('tablist', { name: 'Example categories', exact: true })
      ).toHaveCount(1)
      const toggles = page.locator('#toggle-group')
      await expect(
        toggles.getByRole('tablist', { name: 'Example categories' }).getByRole('tab')
      ).toHaveText(['Primary', 'Normal', 'Tab'])
      await expect(toggles.getByRole('heading', { name: 'Primary', exact: true })).toBeVisible()
      const primaryButtons = toggles
        .getByTestId('component-example-grid')
        .first()
        .getByRole('group', { name: 'Literature navigation', exact: true })
        .getByRole('button')
      const unselected = await primaryButtons.nth(1).evaluate((node) => ({
        background: getComputedStyle(node).backgroundColor,
        border: getComputedStyle(node).borderColor,
      }))
      await expect(primaryButtons.first().locator('svg')).toHaveCSS('width', '14px')
      await expect(primaryButtons.first().locator('svg')).toHaveCSS('height', '14px')
      assert.notEqual(unselected.border, 'rgba(0, 0, 0, 0)')
      assert.notEqual(
        await primaryButtons.first().evaluate((node) => getComputedStyle(node).backgroundColor),
        unselected.background
      )
      await toggles
        .getByRole('tablist', { name: 'Component type' })
        .getByRole('tab', { name: 'Multiple selection', exact: true })
        .click()
      const usage = toggles.getByTestId('component-example-grid').first()
      await usage.getByRole('button').filter({ hasText: 'Notes' }).click()
      await expect(usage.getByRole('button', { pressed: true })).toHaveCount(2)
      await toggles
        .getByRole('tablist', { name: 'Example categories' })
        .getByRole('tab', { name: 'Tab', exact: true })
        .click()
      await expect(
        usage.getByRole('group', { name: 'Literature navigation', exact: true }).getByRole('button')
      ).toHaveCount(6)
      await toggles
        .getByRole('tablist', { name: 'Size' })
        .getByRole('tab', { name: 'XXL', exact: true })
        .click()
      await expect(
        toggles
          .getByRole('tablist', { name: 'Size' })
          .getByRole('tab', { name: 'XXL', exact: true })
      ).toHaveAttribute('aria-selected', 'true')
      await expect(
        usage
          .getByRole('group', { name: 'Literature navigation', exact: true })
          .getByRole('button')
          .first()
      ).toHaveCSS('min-height', '40px')
      await page.screenshot({ animations: 'disabled', path: resolve(evidence, 'toggle-group.png') })
      await open('Command')
      const commandCard = page.locator('#command [data-example-id="true"]')
      const openSearch = commandCard.getByRole('button', { name: 'Open search panel', exact: true })
      const initialCardHeight = (await commandCard.boundingBox())!.height
      const initialButtonHeight = (await openSearch.boundingBox())!.height
      const inlineCard = await page.locator('#command [data-example-id="false"]').boundingBox()
      const panelCard = await commandCard.boundingBox()
      assert.ok(inlineCard && panelCard && panelCard.y >= inlineCard.y + inlineCard.height)
      assert.ok((await openSearch.boundingBox())!.width < panelCard.width / 2)
      await page
        .locator('#command')
        .getByRole('button', { name: 'Open search panel', exact: true })
        .click()
      const dialog = page.getByRole('dialog')
      assert.equal((await commandCard.boundingBox())!.height, initialCardHeight)
      assert.equal((await openSearch.boundingBox())!.height, initialButtonHeight)
      await dialog.getByRole('searchbox').fill('Spatial')
      await expect(dialog.getByRole('option')).toHaveCount(1)
      const dialogRect = await dialog.boundingBox()
      assert.ok(dialogRect && dialogRect.y >= 0 && dialogRect.y + dialogRect.height <= 1000)
      await page.screenshot({ animations: 'disabled', path: resolve(evidence, 'command.png') })
      await page.mouse.click(10, 10)
      await expect(dialog).toHaveCount(0)
      assert.deepEqual(errors, [])
    } finally {
      await browser.close()
    }
  }
)
