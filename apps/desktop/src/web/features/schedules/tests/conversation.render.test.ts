import assert from 'node:assert/strict'
import path from 'node:path'
import test, { after } from 'node:test'
import { chromium, expect, type Page } from '@playwright/test'
import react from '@vitejs/plugin-react'
import { transformWithEsbuild, type Plugin } from 'vite'
import { renderServers } from '../../../../../tests/helpers/render.ts'

const servers = renderServers({ after })
const ROOT = path.resolve(import.meta.dirname, '../../..')
const ENTRY = '/schedule-probe.tsx'
const PREFIX = '\0schedule-probe:'
const modules: Record<string, string> = {
  'react-i18next': `export const useTranslation = () => ({t: (key, values) => key === 'overviewTitle' ? 'Scheduled task: ' + values.name : key, i18n: {language: 'en'}})`,
  '../../store': `
    const state = {projects: [{id: 'project', path: '/project'}]}
    export const activeThread = () => ({sessionId: window.probe.session, projectPath: '/project'})
    export const selectedProject = () => state.projects[0]
    export const useApp = () => ({state, set: patch => Object.assign(window.probe, patch), act: {openSession: id => window.probe.opened = id}})
  `,
  './api': `
    export const cachedSchedules = () => ({tasks: [], runs: []})
    export const loadRunPage = async () => ({tasks: [], runs: [], next: null})
    export const loadSchedules = async () => {
      window.probe.listReads++
      const value = {tasks: [{...window.probe.tasks.a}], runs: []}
      if (!window.probe.holdReads) return value
      return new Promise(resolve => window.probe.reads.push(() => resolve(value)))
    }
    export const openScheduleConversation = async () => ({session_id: 'a'})
    export const runSchedule = async () => ({run_id: 'run'})
    export const loadScheduleGroups = async () => { window.probe.groupReads++; return ['a', 'b'].map(id => ({id, sessionIds: id === 'a' ? [id, ...window.probe.runs.map(run => run.session_id)] : [id]})) }
    export const loadScheduleConversation = async (_project, id) => {
      window.probe.conversationReads++
      const value = {task: {...window.probe.tasks[id]}, runs: window.probe.relatedRuns && id === 'a' ? window.probe.runs : [], session_id: id}
      if (!window.probe.holdReads) return value
      return new Promise(resolve => window.probe.reads.push(() => resolve(value)))
    }
    export const saveSchedule = (_project, id, _schedule, revision, enabled) => {
      window.probe.attempts.push({id, revision, enabled})
      return new Promise((resolve, reject) => {
        window.probe.save = fail => {
          if (fail) { reject(new Error('save failed')); return }
          if (revision !== window.probe.tasks[id].revision) { reject(new Error('schedule_conflict')); return }
          const saved = {...window.probe.tasks[id], enabled, revision: revision + 1}
          window.probe.tasks[id] = saved
          resolve(saved)
        }
      })
    }
    export const deleteSchedule = async () => ({})
    export const stopScheduleSession = async () => {}
  `,
  './Creation': `export const useScheduleCreation = () => ({showHistory: () => {}}); export const useScheduleExecution = () => async () => {}`,
  './Editor': `export const Editor = () => null`,
  './Menu': `export const ScheduleMenu = () => null`,
  './Records': `export const Records = () => null`,
  './Suggestions': `export const Suggestions = () => null`,
  '../../api': `export const interruptSession = async () => ({ok: true}); export const deleteSession = async () => ({ok: true}); export const setSessionArchived = async () => ({ok: true})`,
  '../../components/business/SessionArtifacts': `export const OVERVIEW_CARD_CLASS = ''; export const OverviewSection = ({children}) => <section>{children}</section>`,
}
const names = Object.keys(modules)
const plugin: Plugin = {
  name: 'schedule-probe',
  enforce: 'pre',
  resolveId(source, importer) {
    if (source === ENTRY) return ENTRY
    if (
      source in modules &&
      (source === 'react-i18next' ||
        importer?.endsWith('/schedules/Conversation.tsx') ||
        importer?.endsWith('/schedules/Page.tsx') ||
        importer?.endsWith('/schedules/Batches.tsx') ||
        importer?.endsWith('/schedules/Proposal.tsx'))
    )
      return PREFIX + names.indexOf(source) + '.tsx'
    return null
  },
  async load(id) {
    const source =
      id === ENTRY
        ? `
      import React from 'react'
      import {createRoot} from 'react-dom/client'
      import {flushSync} from 'react-dom'
      import {ScheduleOverview as OverviewContent, ScheduleOverviewAnchor, ScheduleConversationTitle, ScheduleConversationEdit} from '/features/schedules/Conversation.tsx'
      import {SchedulesPage} from '/features/schedules/Page.tsx'
      import {Proposal} from '/features/schedules/Proposal.tsx'
      import {Records} from '/features/schedules/Records.tsx'
      import {Batches} from '/features/schedules/Batches.tsx'
      import {ToastProvider, Toaster} from '/components/ui'
      import {SCHEDULE_CHANGED} from '/features/schedules/model.ts'
      const task = {name: 'Task A', prompt: 'Weather', frequency: 'daily', time: '11:20',
        timezone: 'Asia/Shanghai', weekdays: [], month_day: 1, enabled: false, revision: 1,
        next_at: 1800000000, created_at: 1700000000}
      const root = createRoot(document.getElementById('root'))
      const ScheduleOverview = () => <ToastProvider><OverviewContent/><Toaster/></ToastProvider>
      const Shared = () => { const [open, setOpen] = React.useState(false); return <ToastProvider><ScheduleOverviewAnchor requestOverviewOpen={() => setOpen(true)}/>{open && <ScheduleOverview/>}</ToastProvider> }
      const runs = Array.from({length: 7}, (_, index) => ({id: 'run-' + index, task_id: 'a', session_id: 'session-' + index, name: 'Task A', title: index === 2 ? undefined : 'Result title ' + index, summary: index === 0 ? '**Found three papers** on A2UI.' : undefined, status: index === 1 ? 'interrupted' : 'completed', started_at: Date.now() / 1000 - index * 86400, finished_at: Date.now() / 1000, error: null}))
      const record = location.search.includes('missing-reference')
        ? {...runs[0], status: 'failed', error: 'schedule_reference_unavailable', error_detail: 'local_file_not_found (notes.txt)'}
        : {...runs[0], status: 'missed', error: 'schedule_missed_offline', session_id: null}
      const render = () => root.render(location.search.includes('toolbar') ? <><ScheduleConversationTitle>Conversation title</ScheduleConversationTitle><ScheduleConversationEdit/></> : location.search.includes('records') ? <Records runs={[record]} tasks={[task]} busy={false} isTaskRunning={()=>false} onOpen={()=>{window.probe.opened='unexpected'}} onRetry={()=>{}} onStop={()=>{}}/> : location.search.includes('batches') ? <Batches projectId='project' runs={runs} sessionId='session-0'/> : location.search.includes('receipt') ? <ToastProvider><Proposal cardId='new' content={{task_id: 'a'}}/></ToastProvider> : location.search.includes('draft') ? <ToastProvider><Proposal cardId='old' content={task}/></ToastProvider> : location.search.includes('shared') ? <Shared/> : location.search.includes('page') ? <ToastProvider><SchedulesPage/></ToastProvider> : <ScheduleOverview/>)
      window.probe = {session: 'a', runs, tasks: {a: {...task, id: 'a'}, b: {...task, id: 'b', name: 'Task B'}},
        reads: [], attempts: [], listReads: 0, groupReads: 0, conversationReads: 0, holdReads: false, save: null,
        control(action) {
          if (action === 'hold') this.holdReads = true
          if (action === 'refresh') window.dispatchEvent(new Event(SCHEDULE_CHANGED))
          if (action === 'saved') this.save(false)
          if (action === 'failed') this.save(true)
          if (action === 'release-old') this.reads.shift()?.()
          if (action === 'release-all') {this.holdReads = false; this.reads.splice(0).forEach(resolve => resolve())}
          if (action === 'switch') {this.session = 'b'; flushSync(render)}
          if (action === 'related-runs') {this.relatedRuns = true; window.dispatchEvent(new Event(SCHEDULE_CHANGED))}
          if (action === 'switch-related') {this.session = 'session-1'; flushSync(render)}
        }}
      render()
    `
        : id.startsWith(PREFIX)
          ? modules[names[Number(id.slice(PREFIX.length, -4))]]
          : null
    if (!source) return null
    return (
      await transformWithEsbuild(source, 'schedule-probe.tsx', {
        loader: 'tsx',
        jsx: 'automatic',
        tsconfigRaw: {},
      })
    ).code
  },
  configureServer(server) {
    server.middlewares.use('/__schedule', (_request, response, next) => {
      server
        .transformIndexHtml(
          '/__schedule',
          `<div id="root"></div><script type="module" src="${ENTRY}"></script>`
        )
        .then((html) => {
          response.setHeader('Content-Type', 'text/html')
          response.end(html)
        })
        .catch(next)
    })
  },
}

interface Probe {
  control(action: string): void
  reads: unknown[]
  attempts: { id: string; revision: number; enabled: boolean }[]
}
const command = (page: Page, action: string) =>
  page.evaluate((action) => (window as unknown as { probe: Probe }).probe.control(action), action)
const attempts = (page: Page) =>
  page.evaluate(() => (window as unknown as { probe: Probe }).probe.attempts)

async function withOverview(
  check: (page: Page) => Promise<void>,
  view = 'overview'
): Promise<void> {
  const server = await servers.create({
    configFile: false,
    root: ROOT,
    plugins: [plugin, react()],
    cacheKey: 'schedule',
    optimizeDeps: { include: ['react', 'react-dom/client', 'lucide-react'] },
    server: { host: '127.0.0.1', port: 0 },
  })
  await server.listen()
  const browser = await chromium.launch({ headless: true, channel: process.env.PLAYWRIGHT_CHANNEL })
  try {
    const page = await browser.newPage()
    await page.goto(`${server.resolvedUrls!.local[0]}__schedule?view=${view}`)
    if (
      !['receipt', 'draft', 'batches', 'records', 'records-missing-reference', 'toolbar'].includes(
        view
      )
    )
      await expect(page.getByRole('switch')).toBeVisible()
    await check(page)
  } finally {
    await browser.close()
    await server.close()
  }
}

test('overview records show the result excerpt or status fallback and keep navigation and expansion', async () => {
  await withOverview(async (page) => {
    const rows = page.getByTestId('schedule-overview-run')
    await expect(rows).toHaveCount(5)
    await expect(rows.first().getByTestId('schedule-overview-run-time')).toHaveText(
      'Result title 0'
    )
    await expect(rows.first().getByTestId('schedule-overview-run-description')).toHaveText(
      'Found three papers on A2UI.'
    )
    await expect(rows.nth(1).getByTestId('schedule-overview-run-description')).toHaveText(
      'overviewDescriptions.interrupted'
    )
    await expect(page.getByRole('button', { name: 'history', exact: true })).toHaveCount(0)
    await rows
      .first()
      .getByRole('button', { name: /Result title 0/ })
      .click()
    assert.equal(
      await page.evaluate(() => (window as unknown as { probe: { opened: string } }).probe.opened),
      'session-0'
    )
    await page.getByRole('button', { name: 'showMoreHistory', exact: true }).click()
    await expect(rows).toHaveCount(7)
    await page.getByRole('button', { name: 'showLessHistory', exact: true }).click()
    await expect(rows).toHaveCount(5)
  }, 'batches')
})

test('switching within a schedule retains the expanded history while fresh reads are pending', async () => {
  await withOverview(async (page) => {
    await command(page, 'related-runs')
    const history = page.getByTestId('schedule-overview-history')
    const rows = page.getByTestId('schedule-overview-run')
    await expect(rows).toHaveCount(5)
    await page.getByRole('button', { name: 'showMoreHistory', exact: true }).click()
    await expect(rows).toHaveCount(7)
    const originalHistory = await history.elementHandle()
    assert.ok(originalHistory)
    await command(page, 'hold')
    await command(page, 'switch-related')
    assert.equal(await originalHistory.evaluate((element) => element.isConnected), true)
    await expect(rows).toHaveCount(7)
    await expect(rows.nth(1)).toHaveAttribute('aria-current', 'true')
    await expect(page.getByTestId('schedule-overview-title')).toHaveText('Scheduled task: Task A')
    await command(page, 'release-all')
    await expect(rows).toHaveCount(7)
  })
})

test('batch rename receives the displayed name for renamed and default date records', async () => {
  await withOverview(async (page) => {
    const rows = page.getByTestId('schedule-overview-run')
    for (const index of [0, 1, 2]) {
      const row = rows.nth(index)
      const title = await row.getByTestId('schedule-overview-run-time').textContent()
      assert.ok(title)
      await row.getByRole('button', { name: /^batchActions$/ }).click()
      await page.getByRole('menuitem', { name: 'renameBatch', exact: true }).click()
      assert.deepEqual(
        await page.evaluate(
          () => (window as unknown as { probe: { sessionRename: unknown } }).probe.sessionRename
        ),
        { sessionId: `session-${index}`, originalTitle: title, mode: 'dialog' }
      )
    }
  }, 'batches')
})

test('batch archive confirmation uses danger actions and preserves selection on cancel', async () => {
  await withOverview(async (page) => {
    await page.getByRole('button', { name: 'batchActions', exact: true }).first().click()
    await page.getByRole('menuitem', { name: 'batchSelect', exact: true }).click()
    const archive = page.getByRole('button', { name: 'archiveSelected', exact: true })
    await expect(archive.locator('svg')).toHaveClass(/text-\[var\(--error-text-primary\)\]/)
    await archive.click()
    const dialog = page.getByRole('alertdialog')
    await expect(dialog.getByRole('button', { name: 'archiveBatch', exact: true })).toHaveClass(
      /vds-button--danger/
    )
    await dialog.getByRole('button', { name: 'cancel', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    await expect(
      page.getByRole('checkbox', { name: 'selectBatch', exact: true }).first()
    ).toBeChecked()
    await archive.click()
    await dialog.getByRole('button', { name: 'close', exact: true }).click()
    await expect(dialog).toHaveCount(0)
  }, 'batches')
})

test('list switches use the save response without waiting for another full list read', async () => {
  await withOverview(async (page) => {
    const toggle = page.getByRole('switch')
    await command(page, 'hold')
    await toggle.click()
    await command(page, 'saved')
    await expect(toggle).toBeChecked()
    await expect(toggle).toBeEnabled()
    await toggle.click()
    await command(page, 'saved')
    await expect(toggle).not.toBeChecked()
    assert.equal(
      await page.evaluate(
        () => (window as unknown as { probe: { listReads: number } }).probe.listReads
      ),
      1
    )
    assert.deepEqual(await attempts(page), [
      { id: 'a', revision: 1, enabled: true },
      { id: 'a', revision: 2, enabled: false },
    ])
  }, 'page')
})

test('list switches retain the confirmed state after a failed save and allow retry', async () => {
  await withOverview(async (page) => {
    const toggle = page.getByRole('switch')
    await toggle.click()
    await command(page, 'failed')
    await expect(toggle).not.toBeChecked()
    await expect(toggle).toBeEnabled()
    await toggle.click()
    await command(page, 'saved')
    await expect(toggle).toBeChecked()
  }, 'page')
})

test('empty execution history explains when records appear outside the list region', async () => {
  await withOverview(async (page) => {
    await page.getByRole('tab', { name: 'history', exact: true }).click()
    await expect(page.getByText('noRuns', { exact: true })).toBeVisible()
    await expect(page.getByText('noRunsDescription', { exact: true })).toBeVisible()
    await expect(page.locator('[data-slot="page-body"]')).toHaveClass(/flex-1/)
    await expect(page.getByRole('region', { name: 'history', exact: true })).toHaveCount(0)
    await page.getByRole('combobox', { name: 'filterStatus', exact: true }).click()
    await page.getByRole('option', { name: 'statuses.completed', exact: true }).click()
    await expect(page.getByText('noMatchingRuns', { exact: true })).toBeVisible()
    await expect(page.getByText('changeFilters', { exact: true })).toBeVisible()
    await expect(page.locator('[data-slot="page-body"]')).toHaveClass(/flex-1/)
    await expect(page.getByText('noRunsDescription', { exact: true })).toHaveCount(0)
    await page.getByRole('combobox', { name: 'filterStatus', exact: true }).click()
    await page.getByRole('option', { name: 'allStatuses', exact: true }).click()
    await expect(page.getByText('noRunsDescription', { exact: true })).toBeVisible()
    await page.getByRole('tab', { name: 'myTasks', exact: true }).click()
    await expect(page.getByRole('switch')).toBeVisible()
    await expect(page.locator('[data-slot="page-body"]')).not.toHaveClass(/flex-1/)
  }, 'page')
})

test('schedule switch adopts the saved revision before enabling another click, without waiting for history', async () => {
  await withOverview(async (page) => {
    const toggle = page.getByRole('switch')
    await command(page, 'hold')
    await toggle.click()
    await expect(toggle).toBeDisabled()
    await command(page, 'saved')
    await expect(toggle).toBeChecked()
    await expect(toggle).toBeEnabled()
    await toggle.click()
    await command(page, 'saved')
    await expect(toggle).not.toBeChecked()
    assert.deepEqual(await attempts(page), [
      { id: 'a', revision: 1, enabled: true },
      { id: 'a', revision: 2, enabled: false },
    ])
  })
})

test('a read started before a save cannot roll the schedule switch back', async () => {
  await withOverview(async (page) => {
    const toggle = page.getByRole('switch')
    await command(page, 'hold')
    await command(page, 'refresh')
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { probe: Probe }).probe.reads.length))
      .toBe(1)
    await toggle.click()
    await command(page, 'saved')
    await expect(toggle).toBeChecked()
    await command(page, 'release-old')
    await command(page, 'release-all')
    await expect(toggle).toBeChecked()
    await toggle.click()
    assert.equal((await attempts(page)).at(-1)?.revision, 2)
  })
})

test('failed saves keep the confirmed switch state and allow retry', async () => {
  await withOverview(async (page) => {
    const toggle = page.getByRole('switch')
    await toggle.click()
    await command(page, 'failed')
    await expect(page.getByText('actionFailed', { exact: true })).toBeVisible()
    await expect(toggle).not.toBeChecked()
    await expect(toggle).toBeEnabled()
    await expect(page.getByText('taskEnabled', { exact: true })).toHaveCount(0)
    await toggle.click()
    await command(page, 'saved')
    await expect(toggle).toBeChecked()
    await expect(page.getByText('actionFailed', { exact: true })).toHaveCount(0)
  })
})

test('overview switch explains its next action and confirms only successful saves', async () => {
  await withOverview(async (page) => {
    const toggle = page.getByRole('switch')
    await toggle.hover()
    await expect(page.getByRole('tooltip')).toContainText('turnOnTask')
    await toggle.press('Space')
    await page.mouse.move(0, 0)
    await expect(page.getByText('taskEnabled', { exact: true })).toHaveCount(0)
    await command(page, 'saved')
    await expect(page.getByText('taskEnabled', { exact: true })).toBeVisible()
    await toggle.hover()
    await expect(page.getByRole('tooltip')).toContainText('turnOffTask')
    await toggle.press('Space')
    await command(page, 'saved')
    await expect(page.getByText('taskDisabled', { exact: true })).toBeVisible()
  })
})

test('a save completing after navigation cannot replace the newly selected schedule', async () => {
  await withOverview(async (page) => {
    await page.getByRole('switch').click()
    await command(page, 'switch')
    await expect(page.getByTestId('schedule-overview-title')).toHaveText('Scheduled task: Task B')
    await command(page, 'saved')
    await expect(page.getByRole('switch')).toBeEnabled()
    await expect(page.getByRole('switch')).not.toBeChecked()
    await expect(page.getByTestId('schedule-overview-title')).toHaveText('Scheduled task: Task B')
  })
})

test('late overview consumers reuse the active conversation and share invalidation', async () => {
  await withOverview(async (page) => {
    const counts = () =>
      page.evaluate(() => {
        const probe = (
          window as unknown as { probe: { groupReads: number; conversationReads: number } }
        ).probe
        return [probe.groupReads, probe.conversationReads]
      })
    assert.deepEqual(await counts(), [1, 1])
    await command(page, 'refresh')
    await expect.poll(counts).toEqual([2, 2])
  }, 'shared')
})

test('creation receipts load saved tasks while old drafts never write or show confirmation', async () => {
  await withOverview(async (page) => {
    await expect(page.getByTestId('schedule-proposal')).toBeVisible()
    await expect(page.getByRole('button', { name: 'openTask', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'confirm', exact: true })).toHaveCount(0)
    assert.deepEqual(await attempts(page), [])
    await page.reload()
    await expect(page.getByTestId('schedule-proposal')).toBeVisible()
    assert.deepEqual(await attempts(page), [])
  }, 'receipt')
  await withOverview(async (page) => {
    await expect
      .poll(() =>
        page.evaluate(() => (window as unknown as { probe: { listReads: number } }).probe.listReads)
      )
      .toBe(1)
    await expect(page.getByTestId('schedule-proposal')).toHaveCount(0)
    assert.deepEqual(await attempts(page), [])
  }, 'draft')
})

test('execution history uses list rows and exposes offline failure on keyboard focus without a conversation link', async () => {
  await withOverview(async (page) => {
    await expect(page.getByRole('columnheader')).toHaveCount(0)
    await expect(page.getByRole('list', { name: 'history' })).toBeVisible()
    const row = page.getByTestId('schedule-run-row')
    await expect(row.getByText(/ -$/)).toBeVisible()
    const status = page.getByTestId('schedule-run-status')
    await status.focus()
    await expect(page.getByText('failureReasons.offline')).toBeVisible()
    await row.click()
    assert.equal(
      await page.evaluate(() => (window as unknown as { probe: { opened?: string } }).probe.opened),
      undefined
    )
    await expect(row).not.toHaveAttribute('tabindex', '0')
  }, 'records')
})

test('execution history exposes the original missing reference detail on focus', async () => {
  await withOverview(async (page) => {
    const status = page.getByTestId('schedule-run-status')
    await status.focus()
    const reason = 'failureReasons.reference local_file_not_found (notes.txt)'
    await expect(page.getByText(reason, { exact: true })).toBeVisible()
    await expect(status).toHaveAccessibleName(new RegExp('local_file_not_found'))
  }, 'records-missing-reference')
})

test('scheduled execution exposes a standalone edit action without a clickable title', async () => {
  await withOverview(async (page) => {
    await expect(page.getByTestId('schedule-toolbar-edit')).toBeVisible()
    await expect(page.getByTestId('schedule-title-edit-icon')).toHaveCount(0)
    await expect(page.getByRole('button')).toHaveCount(1)
    assert.equal(
      await page.evaluate(
        () =>
          (window as unknown as { probe: { conversationReads: number } }).probe.conversationReads
      ),
      1
    )
  }, 'toolbar')
})
