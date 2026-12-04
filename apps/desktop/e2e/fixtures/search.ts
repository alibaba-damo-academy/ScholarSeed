import { expect, type Page, type TestInfo } from '@playwright/test'

const SEARCH_SHORTCUT = process.platform === 'darwin' ? 'Meta+k' : 'Control+k'

export async function verifySearchEntries(page: Page, testInfo: TestInfo): Promise<boolean> {
  const project = page.getByTestId('project-search')
  const topbar = page.getByTestId('topbar-search')
  const search = page.getByTestId('global-search')
  const input = search.getByTestId('global-search-input')

  // Run against a separate build with searchFeature() removed from the composition root.
  if (process.env.SCHOLARSEED_E2E_SEARCH_UNREGISTERED === '1') {
    testInfo.annotations.push({ type: 'composition', description: 'Search registration removed' })
    await expect(project).toHaveCount(0)
    await expect(topbar).toHaveCount(0)
    await page.keyboard.press(SEARCH_SHORTCUT)
    await expect(search).toHaveCount(0)
    await page.screenshot({ path: testInfo.outputPath('search-unregistered.png') })
    return false
  }

  await expect(project).toHaveCount(1)
  await expect(topbar).toHaveCount(1)
  const openers = [
    ['project', () => project.click()],
    ['topbar', () => topbar.click()],
    ['shortcut', () => page.keyboard.press(SEARCH_SHORTCUT)],
  ] as const
  for (const [name, open] of openers) {
    await open()
    await expect(search).toHaveCount(1)
    await expect(input).toBeFocused()
    await page.keyboard.press(SEARCH_SHORTCUT)
    await expect(search).toHaveCount(1)
    await expect(input).toBeFocused()
    await page.screenshot({ path: testInfo.outputPath(`search-${name}-entry.png`) })
    await input.press('Escape')
    await expect(search).toHaveCount(0)
  }
  return true
}
