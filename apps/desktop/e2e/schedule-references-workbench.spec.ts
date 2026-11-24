import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { DesktopSession } from './fixtures/electron'
import { createReadyProject } from './fixtures/projects'
import { createRuntime } from './fixtures/runtime'
import { importBibliography } from './fixtures/workbench'

test('a long literature picker scrolls inside the schedule editor', async ({}, testInfo) => {
  const runtime = createRuntime(testInfo)
  const preferences = join(runtime.userData, 'renderer-preferences.json')
  writeFileSync(
    preferences,
    JSON.stringify({ ...JSON.parse(readFileSync(preferences, 'utf8')), language: 'en' })
  )
  const desktop = new DesktopSession(runtime, testInfo, {
    nativeWindowLifecycle: true,
    preserveNavigation: true,
  })
  try {
    const page = await desktop.launch()
    page.setDefaultTimeout(15_000)
    await page.getByTestId('landing-skip').click()
    const project = await createReadyProject(page, 'Schedule references')
    const bibliography = join(runtime.root, 'references.bib')
    const entries = Array.from(
      { length: 40 },
      (_, i) =>
        `@article{paper${i}, title={Reference paper ${String(i).padStart(2, '0')}}, author={Jones, Sam}, year={2026}}`
    )
    writeFileSync(bibliography, entries.join('\n'))
    expect(await importBibliography(page, project.id, [bibliography])).toHaveLength(entries.length)
    await page.reload()
    await page.getByTestId(`home-project-${project.name}`).click()
    await page.getByTestId('project-schedules').click()
    await page.getByRole('button', { name: 'Create scheduled task', exact: true }).click()
    await page.getByRole('menuitem', { name: /Create manually/ }).click()
    const window = await desktop.browserWindow(page)
    await window.evaluate((win) => win.setContentSize(1100, 650))
    await page.getByTestId('schedule-plus').click()
    await page.getByRole('menuitem', { name: /Reference Literature/i }).click()
    const picker = page
      .getByRole('dialog')
      .filter({ has: page.getByTestId('reference-picker') })
      .last()
    const list = picker.getByTestId('reference-picker-list')
    const papers = list.getByRole('checkbox', { name: /Reference paper/ })
    await expect(papers.first()).toBeAttached()
    const last = papers.last()
    const confirm = picker.getByTestId('reference-picker-confirm')
    await expect(picker.getByRole('heading')).toBeInViewport({ ratio: 1 })
    await expect(confirm).toBeInViewport({ ratio: 1 })
    await expect(last).not.toBeInViewport()
    await list.hover()
    await page.mouse.wheel(0, 5000)
    await expect(last).toBeInViewport({ ratio: 1 })
    const title = await list
      .getByText(/^Reference paper \d+$/)
      .last()
      .innerText()
    await last.click()
    await expect(last).toHaveAttribute('aria-checked', 'true')
    await expect(confirm).toBeInViewport({ ratio: 1 })
    await page.screenshot({ path: join(runtime.artifacts, 'schedule-references.png') })
    await confirm.click()
    await expect(page.getByTestId('reference-picker')).toHaveCount(0)
    await expect(page.getByTestId('schedule-editor')).toContainText(title)
  } finally {
    await desktop.attachArtifacts()
  }
})
