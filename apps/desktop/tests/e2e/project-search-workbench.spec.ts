import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import type { NavigationLocation } from '../../src/common/contracts/navigation'
import { DesktopSession, enterWorkbenchShell } from './fixtures/electron'
import { createReadyProject } from './fixtures/projects'
import { RENDERER_PREFERENCES_FILE, withIsolatedRuntime } from './fixtures/runtime'
import { verifySearchEntry } from '../helpers/search'

const PROJECT = 'Markdown search scope'
const OTHER_PROJECT = 'Markdown search control'
const DOCUMENT = 'resources/long-search.md'
const OTHER_DOCUMENT = 'resources/outside-scope.md'
const QUERY = 'RE072VISIBLEMATCH'
const MATCH_LINE = 203
const HEADING = 'Start of the search document'
const DOCUMENT_TEXT = [
  `# ${HEADING}`,
  ...Array.from({ length: (MATCH_LINE - 3) / 2 }, (_, index) => `Paragraph ${index + 1} before the match.`),
  QUERY,
  ...Array.from({ length: 50 }, (_, index) => `Paragraph ${index + 1} after the match.`),
].join('\n\n')

async function search(page: Page, projectId: string, query: string) {
  await page.getByTestId('project-search').click()
  const response = page.waitForResponse((response) => {
    const url = new URL(response.url())
    return url.pathname === '/api/search' && url.searchParams.get('q') === query
  })
  await page.getByTestId('global-search-input').fill(query)
  const result = await response
  expect(result.status()).toBe(200)
  expect(new URL(result.url()).searchParams.get('project')).toBe(projectId)
  return (await result.json()).hits.filter((hit: { domain: string }) => hit.domain === 'resource')
}

test('project search reveals an offscreen Markdown hit on first and repeated opens', async ({}, testInfo) => {
  await withIsolatedRuntime(testInfo, async (runtime) => {
    const desktop = new DesktopSession(runtime, testInfo, {
      nativeWindowLifecycle: true,
      workbenchTimeoutMs: 90_000,
    })
    try {
      const page = await desktop.launch()
      const project = await createReadyProject(page, PROJECT)
      const control = await createReadyProject(page, OTHER_PROJECT)
      writeFileSync(join(project.root, DOCUMENT), DOCUMENT_TEXT)
      writeFileSync(join(control.root, OTHER_DOCUMENT), QUERY)

      await page.reload()
      await enterWorkbenchShell(page)
      await page.getByTestId('activity-home').click()
      await page.getByTestId(`home-project-${project.name}`).click()

      if (!(await verifySearchEntry(page, testInfo, 'project'))) return

      const tab = page.getByRole('tab', { name: basename(DOCUMENT), exact: true })
      const hit = page.getByTestId(`search-hit-resource-${DOCUMENT}`)
      const editor = page.getByTestId('monaco-editor').contentFrame().locator('.monaco-editor')
      const line = (text: string) => editor.locator('.view-line').filter({ hasText: text })
      const expectedReveal = {
        kind: 'find',
        query: QUERY,
        source_revision: `sha256:${createHash('sha256').update(DOCUMENT_TEXT).digest('hex')}`,
      }

      for (const attempt of ['first', 'repeat']) {
        if (attempt === 'first') await expect(tab).toHaveCount(0)
        else {
          await line(QUERY).click()
          await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowUp' : 'Control+Home')
          await expect(line(HEADING)).toBeInViewport()
          await expect(line(QUERY)).not.toBeInViewport()
        }

        const hits = await search(page, project.id, QUERY)
        expect(hits).toMatchObject([{ id: DOCUMENT, reveal: expectedReveal }])
        await expect(page.getByTestId(`search-hit-resource-${OTHER_DOCUMENT}`)).toHaveCount(0)
        await hit.click()
        await expect(tab).toHaveAttribute('aria-selected', 'true')
        await expect(editor).toBeVisible()
        try {
          await expect(line(QUERY)).toBeInViewport()
          await expect(editor.getByText(String(MATCH_LINE), { exact: true })).toBeInViewport()
          await expect(page.getByTestId('project-search')).toHaveCount(1)
          await expect(page.getByTestId('topbar-search')).toHaveCount(0)
        } finally {
          await page.screenshot({ path: testInfo.outputPath(`${attempt}-body-hit.png`) })
        }
        await expect(tab).toHaveCount(1)
      }

      await tab.click({ button: 'right' })
      await page.getByTestId('tab-close').click()
      await expect(tab).toHaveCount(0)
      const hits = await search(page, project.id, basename(DOCUMENT))
      expect(hits).toMatchObject([{ id: DOCUMENT, reveal: null }])
      await hit.click()
      await expect(tab).toHaveAttribute('aria-selected', 'true')
      const visual = page.getByTestId('markdown-visual-editor')
      await expect(visual.getByRole('heading', { name: HEADING })).toBeInViewport()
      await expect(visual.getByText(QUERY, { exact: true })).not.toBeInViewport()
      await page.screenshot({ path: testInfo.outputPath('filename-only.png') })
    } finally {
      await desktop.attachArtifacts()
    }
  })
})

test('ordinary resource workbench contributes search to the top bar', async ({}, testInfo) => {
  await withIsolatedRuntime(testInfo, async (runtime) => {
    const preferencesPath = join(runtime.userData, RENDERER_PREFERENCES_FILE)
    const preferences = JSON.parse(readFileSync(preferencesPath, 'utf8'))
    const lastLocation: NavigationLocation = {
      view: 'resource',
      projectId: null,
      sessionId: null,
      sessionProjectId: null,
      settingsPage: null,
      browserSettingsSection: null,
      aiPanelOpen: false,
      aiPanelCover: false,
      target: null,
    }
    writeFileSync(preferencesPath, JSON.stringify({ ...preferences, lastLocation }))

    const desktop = new DesktopSession(runtime, testInfo, {
      nativeWindowLifecycle: true,
      preserveNavigation: true,
    })
    try {
      const page = await desktop.launch()
      await enterWorkbenchShell(page)
      await expect(page.getByTestId('topbar-project')).toBeVisible()
      await expect(page.getByTestId('project-navigation')).toHaveCount(0)
      await verifySearchEntry(page, testInfo, 'topbar')
    } finally {
      await desktop.attachArtifacts()
    }
  })
})
