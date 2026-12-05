import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { chromium, expect } from '@playwright/test'
import { renderFixture } from '../../tests/helpers/render.ts'

const ROOT = path.dirname(fileURLToPath(import.meta.url))

test(
  'message edits survive cancelled navigation and are discarded only after confirmation',
  { timeout: 60_000 },
  async () => {
    const rendered = await renderFixture(ROOT, {
      launch: () => chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL }),
    })
    try {
      const page = await rendered.browser.newPage()
      const errors: string[] = []
      page.on('pageerror', (error) => errors.push(error.message))
      await page.addInitScript(() => Reflect.set(window, 'forkConversationFixture', true))
      await page.addInitScript(() => Reflect.set(window, 'draftNavigationFixture', true))
      await page.goto(new URL('/store.render.fixture.html', rendered.url).href)
      await expect(page.getByTestId('model')).toBeAttached()
      await page.evaluate(() => {
        Reflect.get(window, 'preferenceProbe').patch({
          activeSession: 'source',
          homeSelectedProjectId: 'project-a',
          projectsLoaded: true,
          projects: [
            { id: 'project-a', name: 'A', path: '/project-a' },
            { id: 'project-b', name: 'B', path: '/project-b' },
          ],
          sessions: [
            { id: 'source', title: 'Original', status: 'dormant' },
            { id: 'target', title: 'Other', status: 'dormant' },
          ],
          threads: {
            source: {
              id: 'source',
              sessionId: 'source',
              projectPath: '/project-a',
              title: 'Original',
              lastSeq: 0,
              conversation: [
                { kind: 'user', text: 'First prompt', turnId: 'first-turn', itemId: 'first' },
                { kind: 'agent', text: 'First answer', turnId: 'first-turn', itemId: 'answer' },
                { kind: 'user', text: 'Second prompt', turnId: 'second-turn', itemId: 'second' },
              ],
              turnOutcomes: { 'first-turn': 'completed', 'second-turn': 'completed' },
            },
            target: {
              id: 'target',
              sessionId: 'target',
              title: 'Other',
              lastSeq: 0,
              conversation: [],
            },
          },
        })
      })
      const pencil = page.getByTestId('message-edit-fork')
      await expect(pencil).toHaveCount(1)
      await pencil.focus()
      await pencil.press('Enter')
      const editor = page.getByTestId('message-revision-editor').getByRole('textbox')
      const draft = 'Unsaved edit\nKeep every line.'
      await editor.fill(draft)
      const dialog = page.getByRole('alertdialog')
      await page.evaluate(() => Reflect.get(window, 'preferenceProbe').project('project-b'))
      await expect(dialog).toBeVisible({ timeout: 2000 })
      await dialog.getByRole('button', { name: '继续编辑', exact: true }).click()
      await expect(editor).toHaveValue(draft)
      assert.equal(
        await page.evaluate(
          () => Reflect.get(window, 'preferenceProbe').state.homeSelectedProjectId
        ),
        'project-a'
      )
      await page.evaluate(() => Reflect.get(window, 'preferenceProbe').view('skills'))
      await expect(dialog).toBeVisible()
      await dialog.getByRole('button', { name: '继续编辑', exact: true }).click()
      await expect(editor).toHaveValue(draft)
      await page.evaluate(() => Reflect.get(window, 'preferenceProbe').openSession('target'))
      await expect(dialog).toBeVisible({ timeout: 2000 })
      assert.equal(
        await page.evaluate(() => Reflect.get(window, 'preferenceProbe').state.activeSession),
        'source'
      )
      await dialog.getByRole('button', { name: '继续编辑', exact: true }).click()
      await expect(dialog).toHaveCount(0)
      await expect(editor).toHaveValue(draft)
      await expect(editor).toBeFocused()
      await page.evaluate(() => {
        const probe = Reflect.get(window, 'preferenceProbe')
        probe.patch({
          threads: {
            ...probe.state.threads,
            source: { ...probe.state.threads.source, readOnly: undefined },
          },
        })
      })
      await page.evaluate(() => Reflect.get(window, 'preferenceProbe').openSession('source'))
      await expect(dialog).toHaveCount(0)
      await expect(editor).toHaveValue(draft)
      await page.evaluate(() => Reflect.get(window, 'preferenceProbe').view('resource'))
      await expect(dialog).toBeVisible()
      await dialog.getByRole('button', { name: '放弃并切换', exact: true }).click()
      await expect(editor).toHaveCount(0)
      assert.equal(
        await page.evaluate(() => Reflect.get(window, 'preferenceProbe').state.activeSession),
        'source'
      )
      await expect(pencil).toHaveCount(1)
      await pencil.focus()
      await pencil.press('Enter')
      await expect(editor).toHaveValue('Second prompt')
      await editor.fill(draft)
      await page.evaluate(() => Reflect.get(window, 'preferenceProbe').openSession('target'))
      await expect(dialog).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(dialog).toHaveCount(0)
      await expect(editor).toHaveValue(draft)
      await expect(editor).toBeFocused()
      await page.evaluate(() => Reflect.get(window, 'preferenceProbe').openSession('target'))
      await expect(dialog).toBeVisible()
      await dialog.getByRole('button', { name: '放弃并切换', exact: true }).click()
      await expect
        .poll(() => page.evaluate(() => Reflect.get(window, 'preferenceProbe').state.activeSession))
        .toBe('target')
      await expect(editor).toHaveCount(0)
      await page.evaluate(() => Reflect.get(window, 'preferenceProbe').openSession('source'))
      await page.evaluate(() => {
        const probe = Reflect.get(window, 'preferenceProbe')
        probe.patch({
          threads: {
            ...probe.state.threads,
            source: { ...probe.state.threads.source, resumeState: 'ready' },
          },
        })
      })
      await expect(pencil).toHaveCount(1)
      await pencil.focus()
      await pencil.press('Enter')
      await expect(editor).toHaveValue('Second prompt')
      for (const panel of [true, false]) {
        await editor.fill(draft)
        await page.evaluate(
          (panel) => Reflect.get(window, 'preferenceProbe').startDraft(panel),
          panel
        )
        await expect(dialog).toBeVisible()
        assert.equal(
          await page.evaluate(() => Reflect.get(window, 'preferenceProbe').state.activeSession),
          'source'
        )
        await dialog.getByRole('button', { name: '继续编辑', exact: true }).click()
        await expect(editor).toHaveValue(draft)
        await page.evaluate(
          (panel) => Reflect.get(window, 'preferenceProbe').startDraft(panel),
          panel
        )
        await expect(dialog).toBeVisible()
        await dialog.getByRole('button', { name: '放弃并切换', exact: true }).click()
        await expect
          .poll(() =>
            page.evaluate(() => Reflect.get(window, 'preferenceProbe').state.activeSession)
          )
          .toBe(null)
        await expect(editor).toHaveCount(0)
        await page.evaluate(() => Reflect.get(window, 'preferenceProbe').openSession('source'))
        await page.evaluate(() => {
          const probe = Reflect.get(window, 'preferenceProbe')
          probe.patch({
            threads: {
              ...probe.state.threads,
              source: { ...probe.state.threads.source, resumeState: 'ready' },
            },
          })
        })
        await expect(pencil).toHaveCount(1)
        await pencil.focus()
        await pencil.press('Enter')
        await expect(editor).toHaveValue('Second prompt')
      }
      await editor.fill(draft)
      await page.getByTestId('project-menu-option-B').click()
      await expect(dialog).toBeVisible()
      await dialog.getByRole('button', { name: '继续编辑', exact: true }).click()
      await expect(editor).toHaveValue(draft)
      await page.getByTestId('project-menu-option-B').click()
      await expect(dialog).toBeVisible()
      await dialog.getByRole('button', { name: '放弃并切换', exact: true }).click()
      await expect
        .poll(() =>
          page.evaluate(() => Reflect.get(window, 'preferenceProbe').state.homeSelectedProjectId)
        )
        .toBe('project-b')
      await expect
        .poll(() => page.evaluate(() => Reflect.get(window, 'preferenceProbe').state.mainView))
        .toBe('resource')
      await expect(editor).toHaveCount(0)
      assert.deepEqual(errors, [])
    } finally {
      await rendered.close()
    }
  }
)
