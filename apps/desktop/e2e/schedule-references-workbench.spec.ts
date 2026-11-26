import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type TestInfo } from '@playwright/test'
import { apiBase, DesktopSession } from './fixtures/electron'
import { createReadyProject } from './fixtures/projects'
import { createRuntime } from './fixtures/runtime'
import { importBibliography } from './fixtures/workbench'
import { startWorkbenchModel } from './fixtures/workbench-model'

function scheduleRuntime(testInfo: TestInfo) {
  const runtime = createRuntime(testInfo)
  const preferences = join(runtime.userData, 'renderer-preferences.json')
  writeFileSync(
    preferences,
    JSON.stringify({ ...JSON.parse(readFileSync(preferences, 'utf8')), language: 'en' })
  )
  return runtime
}

test('a long literature picker scrolls inside the schedule editor', async ({}, testInfo) => {
  const runtime = scheduleRuntime(testInfo)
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
        `@article{paper${i}, title={Reference paper ${String(i).padStart(2, '0')} on research methods and experimental design}, author={Jones, Sam}, year={2026}}`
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
    await expect(picker.getByRole('heading')).toHaveText('Select from literature')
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
      .getByText(/^Reference paper \d+ on research methods/)
      .last()
      .innerText()
    await last.click()
    await expect(last).toHaveAttribute('aria-checked', 'true')
    await list.getByRole('checkbox', { name: /Select all/i }).click()
    await expect(confirm).toBeInViewport({ ratio: 1 })
    await page.screenshot({ path: join(runtime.artifacts, 'schedule-references.png') })
    await confirm.click()
    await expect(page.getByTestId('reference-picker')).toHaveCount(0)
    const editor = page.getByTestId('schedule-editor')
    const attachment = editor.locator('[data-slot="attachment-list"]').filter({ hasText: title })
    await expect(attachment).toContainText(title)
    await expect(editor.getByRole('heading')).toBeInViewport({ ratio: 1 })
    await expect(editor.getByRole('button', { name: 'Cancel', exact: true })).toBeInViewport({
      ratio: 1,
    })
    await expect(editor.getByRole('button', { name: 'Create task', exact: true })).toBeInViewport({
      ratio: 1,
    })
    const tray = editor.getByTestId('schedule-attachment-tray')
    const previous = tray.getByRole('button', { name: 'Scroll attachments left' })
    const next = tray.getByRole('button', { name: 'Scroll attachments right' })
    await expect(previous).toHaveCount(0)
    await next.click()
    await expect(previous).toBeVisible()
    await previous.click()
    await expect(previous).toHaveCount(0)
    await expect(editor.getByRole('textbox', { name: 'Task name' })).toBeInViewport({ ratio: 1 })
    await editor.screenshot({ path: join(runtime.artifacts, 'schedule-editor-reference-tray.png') })
  } finally {
    await desktop.attachArtifacts()
  }
})

test('schedule edits remove only the chosen skill and task references', async ({}, testInfo) => {
  const runtime = scheduleRuntime(testInfo)
  const model = await startWorkbenchModel(runtime, [])
  const desktop = new DesktopSession(runtime, testInfo, { preserveNavigation: true })
  try {
    const page = await desktop.launch()
    page.setDefaultTimeout(15_000)
    const project = await createReadyProject(page, 'Schedule inputs')
    const base = await apiBase(page)
    const taskNames = ['First referenced task', 'Second referenced task']
    for (const title of taskNames) {
      const opened = await page.request.post(`${base}/api/serve/sessions/open`, {
        data: { project_path: project.root },
      })
      await expect(opened).toBeOK()
      const { session_id } = await opened.json()
      await expect(
        await page.request.post(`${base}/api/serve/sessions/${session_id}/turns`, {
          data: { input: [{ type: 'text', text: title }], wait: true },
          timeout: 60_000,
        })
      ).toBeOK()
      await expect(
        await page.request.patch(`${base}/api/serve/sessions/${session_id}`, {
          data: { title },
        })
      ).toBeOK()
    }
    const skills = ['schedule-input-first', 'schedule-input-second']
    for (const name of skills) {
      await expect(
        await page.request.post(`${base}/api/capabilities/skills/create`, {
          data: { name, description: name, instructions: 'Summarize the project.' },
        })
      ).toBeOK()
    }
    await page.reload()
    await page.getByTestId('activity-home').click()
    await page.getByTestId(`home-project-${project.name}`).click()
    await page.getByTestId('project-schedules').click()
    await page.getByRole('button', { name: 'Create scheduled task', exact: true }).click()
    await page.getByRole('menuitem', { name: /Create manually/ }).click()
    const editor = page.getByTestId('schedule-editor')
    const prompt = editor.getByTestId('schedule-composer-input')
    const addMenu = editor.getByTestId('schedule-plus')
    const taskName = editor.getByRole('textbox', { name: 'Task name' })
    await addMenu.click()
    await expect(addMenu).toHaveAttribute('aria-expanded', 'true')
    await taskName.click()
    await expect(addMenu).toHaveAttribute('aria-expanded', 'false')
    await expect(taskName).toBeFocused()
    const instructions = 'Summarize the selected tasks.'
    const name = 'Schedule input regression'
    await taskName.fill(name)
    await prompt.fill(instructions)
    const addSkill = async (skill: string) => {
      await editor.getByTestId('schedule-plus').click()
      await page.getByTestId('composer-skills-menu').click()
      await page.getByRole('searchbox').fill(skill)
      await page.getByTestId(`composer-skill-${skill}`).click()
    }
    for (const skill of skills) await addSkill(skill)
    await prompt.focus()
    await prompt.evaluate((input: HTMLTextAreaElement) => input.setSelectionRange(0, 0))
    await prompt.press('Backspace')
    await expect(editor.getByText(skills[1], { exact: true })).toHaveCount(0)
    await expect(prompt).toHaveValue(instructions)
    await addSkill(skills[1])

    const openTasks = async () => {
      await editor.getByTestId('schedule-plus').click()
      await page.getByRole('menuitem', { name: /Reference Task/i }).click()
    }
    const picker = page.getByTestId('reference-picker')
    for (const title of taskNames) {
      await openTasks()
      await picker.getByRole('searchbox').fill(title)
      await expect(picker.getByTestId('reference-picker-confirm')).toHaveCount(0)
      await picker.getByRole('menuitem', { name: new RegExp(title) }).click()
      await expect(picker).toHaveCount(0)
      await expect(editor.getByText(title, { exact: true })).toBeVisible()
    }

    await editor.getByText(skills[0], { exact: true }).hover()
    await editor.getByRole('button', { name: 'Remove skill ' + skills[0] }).click()
    await expect(editor.getByText(skills[0], { exact: true })).toHaveCount(0)
    await editor.getByText(taskNames[0], { exact: true }).hover()
    await editor.getByRole('button', { name: 'Remove ' + taskNames[0], exact: true }).click()
    await expect(editor.getByText(taskNames[0], { exact: true })).toHaveCount(0)
    await editor.getByRole('button', { name: 'Create task', exact: true }).click()
    const card = page.getByTestId('schedule-card').filter({ hasText: name })
    await card.hover()
    await card.getByRole('button', { name: 'Actions' }).click()
    await page.getByRole('menuitem', { name: 'Edit task' }).click()
    await expect(prompt).toHaveValue(instructions)
    await expect(editor.getByText(taskNames[0], { exact: true })).toHaveCount(0)
    await expect(editor.getByText(taskNames[1], { exact: true })).toBeVisible()
    await expect(editor.getByText(skills[0], { exact: true })).toHaveCount(0)
    await expect(editor.getByText(skills[1], { exact: true })).toBeVisible()
    await page.screenshot({ path: join(runtime.artifacts, 'schedule-skill-edit.png') })
  } finally {
    try {
      await desktop.attachArtifacts()
    } finally {
      await model.close()
    }
  }
})
