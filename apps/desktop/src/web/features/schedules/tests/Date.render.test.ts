import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import { expect } from '@playwright/test'
import { renderFixture } from '../../../../../tests/helpers/render.ts'

test('schedule calendar preserves date-only payload, validation, time, timezone and dialog focus', async () => {
  const runtime = await renderFixture(path.resolve(import.meta.dirname, '../../..'))
  try {
    for (const timezoneId of ['America/Los_Angeles', 'Asia/Shanghai']) {
      const context = await runtime.browser.newContext({ timezoneId })
      try {
        const page = await context.newPage()
        await page.goto(
          new URL('/features/schedules/tests/Date.render.fixture.html', runtime.url).toString()
        )
        const input = page.getByRole('textbox', { name: 'Run date', exact: true })
        const trigger = page.getByRole('button', { name: 'Choose run date', exact: true })
        const calendar = page.getByRole('region', { name: 'Run date', exact: true })
        const save = page.getByRole('button', { name: 'Save fixture', exact: true })
        await expect(input).toHaveValue('2024-02-29')
        await trigger.click()
        await expect(calendar.locator('[data-date="2024-1-29"]')).toHaveAttribute(
          'aria-pressed',
          'true'
        )
        await calendar.locator('[data-date="2024-2-1"]').click()
        await expect(input).toHaveValue('2024-03-01')
        await expect(calendar).toHaveCount(0)
        await expect(trigger).toBeFocused()
        await trigger.click()
        await page.keyboard.press('Escape')
        await expect(calendar).toHaveCount(0)
        await expect(page.getByRole('dialog')).toBeVisible()
        await trigger.click()
        await calendar.getByRole('button', { name: 'Clear', exact: true }).click()
        await expect(input).toHaveValue('')
        await expect(save).toBeDisabled()
        await input.fill('2023-02-29')
        await expect(save).toBeDisabled()
        await input.fill('0000-01-01')
        await expect(save).toBeDisabled()
        await input.fill('2028-02-29')
        await input.press('Alt+ArrowDown')
        await expect(calendar.locator('[data-date="2028-1-29"]')).toHaveAttribute(
          'aria-pressed',
          'true'
        )
        await page.keyboard.press('Escape')
        await page.getByRole('button', { name: 'Toggle frequency' }).click()
        await expect(input).toHaveCount(0)
        await page.getByRole('button', { name: 'Toggle frequency' }).click()
        await expect(input).toHaveValue('2028-02-29')
        await page.getByRole('button', { name: 'Toggle busy' }).click()
        await expect(input).toBeDisabled()
        await expect(trigger).toBeDisabled()
        await page.getByRole('button', { name: 'Toggle busy' }).click()
        await save.click()
        const payload = JSON.parse(await page.getByTestId('saved').innerText())
        assert.equal(payload.once_date, '2028-02-29')
        assert.equal(payload.time, '09:35')
        assert.equal(payload.timezone, 'Asia/Shanghai')
        assert.equal(payload.frequency, 'once')
      } finally {
        await context.close()
      }
    }
  } finally {
    await runtime.close()
  }
})
