import { expect, type Page, type TestInfo } from '@playwright/test'

const SEARCH_SHORTCUT = process.platform === 'darwin' ? 'Meta+k' : 'Control+k'

type SearchLayout = 'project' | 'topbar'

export async function verifySearchEntry(page: Page, testInfo: TestInfo, layout: SearchLayout): Promise<boolean> {
  const project = page.getByTestId('project-search')
  const topbar = page.getByTestId('topbar-search')
  const trigger = layout === 'project' ? project : topbar
  const otherTrigger = layout === 'project' ? topbar : project
  const search = page.getByTestId('global-search')
  const input = search.getByTestId('global-search-input')

  // Run against a separate build with searchFeature() removed from the composition root.
  if (process.env.SCHOLARSEED_E2E_SEARCH_UNREGISTERED === '1') {
    testInfo.annotations.push({ type: 'composition', description: 'Search registration removed' })
    await expect(project).toHaveCount(0)
    await expect(topbar).toHaveCount(0)
    await page.keyboard.press(SEARCH_SHORTCUT)
    await expect(search).toHaveCount(0)
    await page.screenshot({ path: testInfo.outputPath(`search-${layout}-unregistered.png`) })
    return false
  }

  await expect(trigger).toHaveCount(1)
  await expect(otherTrigger).toHaveCount(0)
  await trigger.click()
  await expect(search).toHaveCount(1)
  await expect(input).toBeFocused()
  await page.keyboard.press(SEARCH_SHORTCUT)
  await expect(search).toHaveCount(1)
  await expect(input).toBeFocused()
  await page.screenshot({ path: testInfo.outputPath(`search-${layout}-entry.png`) })
  await input.press('Escape')
  await expect(search).toHaveCount(0)
  if (layout === 'topbar') {
    await expect(trigger).toBeFocused()
    return true
  }

  await page.keyboard.press(SEARCH_SHORTCUT)
  await expect(search).toHaveCount(1)
  await expect(input).toBeFocused()
  await page.screenshot({ path: testInfo.outputPath('search-project-shortcut.png') })
  await input.press('Escape')
  await expect(search).toHaveCount(0)
  return true
}
