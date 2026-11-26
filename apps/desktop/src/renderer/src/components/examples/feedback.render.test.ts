import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, expect } from '@playwright/test'
import { renderServers } from '../../../../test-helpers/render.ts'

const servers = renderServers({ after })
const desktop = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../..')

test(
  'feedback examples use real controls, loaded portraits and bounded interactive overlays',
  { timeout: 300000 },
  async () => {
    const server = await servers.create({
      cacheKey: 'feedback-examples',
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
          .href,
        { waitUntil: 'domcontentloaded' }
      )
      await page.getByRole('button', { name: /components\/ui/ }).click()
      const open = async (name: string) => {
        await page
          .getByTestId('component-menu-viewport')
          .getByRole('button', { name, exact: true })
          .click()
      }
      await open('Alert')
      const alert = page.locator('#alert')
      await alert
        .getByRole('tablist', { name: 'Include title', exact: true })
        .getByRole('tab', { name: 'No', exact: true })
        .click()
      const alignment = await alert
        .locator('.vds-alert')
        .first()
        .evaluate((element) => {
          const icon = element.querySelector('.vds-alert__icon')!.getBoundingClientRect()
          const text = element.querySelector('.vds-alert__description')!.getBoundingClientRect()
          return Math.abs(icon.y + icon.height / 2 - text.y - text.height / 2)
        })
      assert.ok(alignment <= 1, `Titleless alert alignment: ${alignment}`)
      await alert
        .getByRole('tablist', { name: 'Include action', exact: true })
        .getByRole('tab', { name: 'Yes', exact: true })
        .click()
      await alert
        .getByTestId('component-example-card')
        .first()
        .getByRole('button', { name: 'Example action', exact: true })
        .click()
      await expect(alert.getByTestId('component-example-card').first()).toContainText(
        'Example action triggered. You can still dismiss this alert.'
      )

      await open('Avatar')
      const avatar = page.locator('#avatar')
      const portrait = avatar.getByTestId('component-example-card').first().locator('img')
      await expect
        .poll(() => portrait.evaluate((image) => (image as HTMLImageElement).naturalWidth))
        .toBeGreaterThan(0)
      for (const [label, pixels] of [
        ['XS', 20],
        ['S', 24],
        ['M', 28],
        ['L', 32],
        ['XL', 36],
      ] as const) {
        const option = avatar.getByRole('tab', { name: label, exact: true })
        await option.click()
        await expect(option).toHaveAttribute('aria-selected', 'true')
        await expect
          .poll(() =>
            option.evaluate((button) => {
              const indicator = button
                .closest('[role="tablist"]')!
                .querySelector('.vds-tabs__indicator')!
                .getBoundingClientRect()
              const box = button.getBoundingClientRect()
              return Math.abs(indicator.x + indicator.width / 2 - box.x - box.width / 2)
            })
          )
          .toBeLessThan(1)
        await expect(
          avatar.getByTestId('component-example-card').first().locator('.vds-ui-avatar')
        ).toHaveCSS('width', `${pixels}px`)
        await option.hover()
        await expect(
          page
            .getByRole('tooltip')
            .filter({ hasText: `${pixels}px` })
            .last()
        ).toBeVisible()
      }
      await open('Progress')
      await expect(page.locator('#progress-avatar [role=progressbar] svg').first()).toHaveCSS(
        'animation-name',
        'spin'
      )
      const track = await page
        .locator('#progress-avatar .vds-progress-bar__track')
        .first()
        .evaluate((element) => getComputedStyle(element).backgroundColor)
      assert.notEqual(track, 'rgba(0, 0, 0, 0)')

      await open('EmptyState')
      await expect(
        page
          .locator('#empty-copy')
          .getByRole('tablist', { name: 'Example categories', exact: true })
      ).toHaveCount(0)
      await expect(page.locator('#empty-copy [data-testid=component-example-card]')).toHaveCount(3)
      const reset = page
        .getByTestId('component-detail')
        .getByRole('button', { name: 'Reset', exact: true })
      await expect(reset).toHaveCount(1)
      await open('AlertDialog')
      await page.locator('#alert-dialog iframe').first().scrollIntoViewIfNeeded()
      const danger = page.locator('#alert-dialog').frameLocator('iframe').nth(2)
      await expect(danger.getByRole('button', { name: 'Delete', exact: true })).toHaveClass(
        /vds-button--danger/
      )
      const info = page.locator('#alert-dialog').frameLocator('iframe').first()
      await expect(info.getByRole('button', { name: 'Confirm', exact: true })).toBeVisible()
      await info.getByRole('button', { name: 'Confirm', exact: true }).click()
      const centered = await info.getByRole('button').evaluate((button) => {
        const box = button.getBoundingClientRect()
        return [
          Math.abs(box.x + box.width / 2 - innerWidth / 2),
          Math.abs(box.y + box.height / 2 - innerHeight / 2),
        ]
      })
      assert.ok(
        centered.every((delta) => delta <= 1),
        `Closed example trigger: ${centered}`
      )

      await open('Popover')
      const popover = page.locator('#popover')
      await popover.locator('iframe').first().scrollIntoViewIfNeeded()
      const direction = popover.getByRole('combobox', { name: 'Arrow position' })
      for (const label of [
        'Top left',
        'Top right',
        'Bottom left',
        'Bottom right',
        'Left top',
        'Left bottom',
        'Right top',
        'Right bottom',
        'None',
      ]) {
        await direction.click()
        await page.getByRole('option', { name: label, exact: true }).click()
        const frame = popover.frameLocator('iframe').first()
        const bounds = await frame.locator('.vds-popover').evaluate((panel) => {
          const box = panel.getBoundingClientRect()
          const trigger = document.querySelector('[aria-expanded]')!.getBoundingClientRect()
          return {
            inside:
              box.left >= 0 &&
              box.top >= 0 &&
              box.right <= innerWidth + 1 &&
              box.bottom <= innerHeight + 1,
            overlap:
              Math.min(box.right, trigger.right) - Math.max(box.left, trigger.left) > 1 &&
              Math.min(box.bottom, trigger.bottom) - Math.max(box.top, trigger.top) > 1,
          }
        })
        assert.ok(bounds.inside, `${label} must remain in its example`)
        assert.equal(bounds.overlap, false, `${label} must not cover its trigger`)
      }
      await open('OnboardingDialog')
      const onboarding = page.locator('#onboarding-dialog')
      await onboarding
        .getByRole('tablist', { name: 'Show close button', exact: true })
        .getByRole('tab', { name: 'No', exact: true })
        .click()
      await onboarding.locator('iframe').first().scrollIntoViewIfNeeded()
      const fixedWelcome = onboarding.frameLocator('iframe').first()
      await expect(fixedWelcome.getByRole('button', { name: 'Close', exact: true })).toHaveCount(0)
      await fixedWelcome.getByRole('dialog').press('Escape')
      await expect(fixedWelcome.getByRole('dialog')).toBeVisible()
      await onboarding
        .getByRole('tablist', { name: 'Include steps', exact: true })
        .getByRole('tab', { name: 'Yes', exact: true })
        .click()
      await onboarding.locator('iframe').first().scrollIntoViewIfNeeded()
      const welcome = onboarding.frameLocator('iframe').first()
      await expect(welcome.getByRole('status')).toHaveAttribute('aria-label', 'Step 1 of 3')
      await welcome.getByRole('button', { name: 'Next', exact: true }).click()
      await expect(welcome.getByRole('status')).toHaveAttribute('aria-label', 'Step 2 of 3')
      await welcome.getByRole('button', { name: 'Skip', exact: true }).click()
      await expect(welcome.getByRole('dialog')).toHaveCount(0)
      await open('Loading')
      await page
        .locator('#loading')
        .getByRole('tab', { name: 'Conversation loading', exact: true })
        .click()
      const working = page.locator('#loading').getByTestId('assistant-working')
      await expect(working).toContainText('ScholarSeed is thinking')
      await expect
        .poll(() =>
          working.locator('img').evaluate((image) => (image as HTMLImageElement).naturalWidth)
        )
        .toBe(320)
      await expect(working.locator('.vds-spinner')).toHaveCSS('width', '16px')
      await expect(
        page
          .getByTestId('component-menu-viewport')
          .getByRole('button', { name: 'LoadingOverlay', exact: true })
      ).toHaveCount(0)
      await expect(
        page.locator('#loading').getByRole('region', { name: 'Combined examples' })
      ).toHaveCount(0)
      await expect(
        page.locator('#loading').getByRole('heading', { name: 'Compositions' })
      ).toBeVisible()
      assert.deepEqual(errors, [])
    } finally {
      await browser.close()
    }
  }
)
