import type { Page } from '@playwright/test'
import english from '../../../src/common/localization/locales/en/onboarding.json'
import chinese from '../../../src/common/localization/locales/zh/onboarding.json'

export async function handleFeatureGuide(page: Page): Promise<void> {
  const welcome = page.locator('[data-ob="guide-home"]')
  const skip = welcome.getByRole('button', { name: english.home.skipGuide, exact: true })
    .or(welcome.getByRole('button', { name: chinese.home.skipGuide, exact: true }))
  await page.addLocatorHandler(skip, () => skip.click())
  const guide = page.getByRole('dialog').filter({ has: page.locator('[data-ob="guide-next"]') })
  await page.addLocatorHandler(guide, async () => {
    await guide.getByRole('button', { name: english.skip, exact: true }).or(guide.getByRole('button', { name: chinese.skip, exact: true })).click()
  })
}
