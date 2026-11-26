import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { chromium, expect } from '@playwright/test'
import { build } from 'esbuild'

const desktop = fileURLToPath(new URL('../../../../../', import.meta.url))
const origin = 'http://127.0.0.1:18789'

test('memory settings use saved switches, real documents and scoped confirmation; updates follow the session', async (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'memory-settings-'))
  context.after(() => rmSync(directory, { recursive: true, force: true }))
  const bundle = join(directory, 'probe.js')
  await build({
    stdin: {
      contents: `
        import React, { useState } from 'react'
        import { createRoot } from 'react-dom/client'
        import { I18nextProvider } from 'react-i18next'
        import { createLocalization } from './src/localization/engine'
        import { resources } from './src/localization/resources'
        import { MemoryProvider } from './src/renderer/src/features/memory/Provider'
        import { MemorySettings } from './src/renderer/src/features/memory/Settings'
        import { MemoryUpdates } from './src/renderer/src/features/memory/Updates'
        import { loadDocument } from './src/renderer/src/features/workbench/api'
        window.pathActions = []
        window.scholarseed = {
          getApiBase: () => '${origin}',
          addAuthorizedRoot: async (scope, path) => {
            window.pathActions.push(['authorize', scope, path])
            return true
          },
          openPath: async (path) => {
            window.pathActions.push(['open', path])
            return { ok: true, path }
          },
        }
        const i18n = createLocalization('en', resources)
        function Probe() {
          const [session, select] = useState('one')
          const [opened, setOpened] = useState('')
          window.selectSession = select
          return <I18nextProvider i18n={i18n}><MemoryProvider ready>
            <MemorySettings/><MemoryUpdates sessionId={session} onOpenFile={async (file) => {
              const document = await loadDocument({ kind: 'memory', path: file.path })
              setOpened(JSON.stringify({ id: document.documentId, editable: document.capabilities.can_edit, text: new TextDecoder().decode(document.bytes) }))
            }}/><output data-testid="opened-memory">{opened}</output>
          </MemoryProvider></I18nextProvider>
        }
        createRoot(document.getElementById('root')).render(<Probe/>)
      `,
      loader: 'tsx',
      resolveDir: desktop,
    },
    outfile: bundle,
    bundle: true,
    platform: 'browser',
    jsx: 'automatic',
    define: { 'import.meta.env.DEV': 'false' },
    loader: { '.css': 'empty', '.png': 'dataurl', '.svg': 'dataurl', '.webp': 'dataurl' },
  })
  const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL })
  context.after(() => browser.close())
  const page = await browser.newPage()
  const enabled = { global: true, project: true }
  const entry = {
    id: 'entry',
    dimension: 'background',
    content: 'A researcher',
    change: 'added',
    sessionId: 'one',
    sessionIds: ['one'],
    source: 'source',
    updatedAt: '2026-11-17T00:00:00Z',
  }
  let authenticated = true
  let memoryReads = 0
  let allowPerceptionRead = false
  let captureEnabled = false
  let unreadable = false
  const files = [
    {
      name: 'MEMORY.md',
      path: '/memory/MEMORY.md',
      text: '# Overview\nA researcher',
      entries: [entry],
      updatedAt: entry.updatedAt,
    },
    {
      name: 'background.md',
      path: '/memory/background.md',
      text: '# Full detail\nA researcher studies oceans',
      entries: [entry],
      updatedAt: entry.updatedAt,
      dimension: 'background',
    },
  ]
  let perceptionCleared = false
  let healthyProjectAvailable = true
  let healthyProjectCleared = false
  let emptyLibraries = false
  let cleared = false
  let rejectClear = true
  let rejectProjectClear = true
  const writes: string[] = []
  await page.route(origin + '/**', async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (path === '/api/auth/me') return route.fulfill({ json: { auth: authenticated } })
    if (
      emptyLibraries &&
      ['/api/serve/memory/libraries', '/api/serve/perception/groups'].includes(path)
    )
      return route.fulfill({
        json: {
          ok: true,
          enabled,
          captureEnabled: false,
          groups: [
            { id: 'global', scope: 'global', name: '', path: '/memory/', entries: [], files: [] },
          ],
        },
      })
    if (path.startsWith('/api/serve/memory/') || path.startsWith('/api/serve/perception/'))
      memoryReads++
    if (path === '/')
      return route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' })
    if (request.method() !== 'GET') writes.push(request.method() + ' ' + path)
    if (path.startsWith('/api/serve/perception/')) {
      if (path.endsWith('/groups') && !allowPerceptionRead)
        return route.fulfill({ status: 503, json: { error: 'unavailable' } })
      if (path.endsWith('/settings')) {
        if (request.method() === 'PUT') captureEnabled = request.postDataJSON().enabled
        return route.fulfill({ json: { enabled: captureEnabled, delivery_scope: 'fixture' } })
      }
      if (path.endsWith('/groups/B/clear') && rejectProjectClear)
        return route.fulfill({ status: 409, json: { detail: 'memory_file_changed' } })
      if (path.endsWith('/groups/global/clear')) perceptionCleared = true
      return route.fulfill({
        json: {
          enabled,
          captureEnabled,
          groups: [
            {
              id: 'A',
              scope: 'project',
              name: 'Project A',
              path: '/A/',
              entries: [
                {
                  ...entry,
                  updatedAt: 0,
                  source: { kind: 'file', object_id: 'one', project_id: 'A' },
                },
              ],
            },
            {
              id: 'global',
              scope: 'global',
              name: '',
              path: '/perception',
              entries: perceptionCleared
                ? []
                : [
                    {
                      ...entry,
                      id: 'perception',
                      content: 'Observed reading',
                      updatedAt: 0,
                      source: { kind: 'literature', object_id: 'paper', project_id: '' },
                    },
                  ],
              documents: [
                {
                  name: 'background.md',
                  path: '/memory/background.md',
                  content: perceptionCleared
                    ? '# Manual text'
                    : '# Manual text\nA researcher studies oceans\nObserved reading',
                  dimension: 'background',
                },
              ],
            },
          ],
        },
      })
    }
    if (path.endsWith('/settings')) {
      const body = request.postDataJSON()
      if ('global_enabled' in body) enabled.global = body.global_enabled
      if ('project_enabled' in body) enabled.project = body.project_enabled
      return route.fulfill({ json: { ok: true, enabled } })
    }
    if (path.endsWith('/changes')) {
      return route.fulfill({
        json: {
          ok: true,
          groups: [
            {
              id: 'global',
              scope: 'global',
              name: '',
              path: '/memory/',
              entries:
                cleared || !path.includes('/sessions/one/')
                  ? []
                  : [
                      { ...entry, id: 'first', content: 'A student' },
                      {
                        ...entry,
                        id: 'second',
                        change: 'updated',
                        previous: 'A student',
                        content: 'A researcher',
                      },
                    ],
            },
          ],
        },
      })
    }
    if (request.method() === 'DELETE') {
      if (path.endsWith('/projects/B/library')) {
        if (rejectProjectClear) {
          return route.fulfill({
            status: 503,
            contentType: 'text/plain',
            body: 'Service Unavailable',
          })
        }
        healthyProjectCleared = true
        return route.fulfill({ json: { ok: true } })
      }
      if (rejectClear) {
        rejectClear = false
        return route.fulfill({ status: 409, json: { error: 'memory_library_busy' } })
      }
      cleared = true
      return route.fulfill({ json: { ok: true } })
    }
    return route.fulfill({
      json: {
        ok: true,
        enabled,
        groups: [
          {
            id: 'A',
            scope: 'project',
            name: 'Project A',
            path: '/A/',
            entries: [],
            unavailable: true,
          },
          {
            id: 'empty',
            scope: 'project',
            name: 'Empty Project',
            path: '/empty/',
            entries: [],
          },
          {
            id: 'B',
            scope: 'project',
            name: 'Project B',
            path: '/B/',
            entries: healthyProjectCleared ? [] : [entry],
            unavailable: !healthyProjectAvailable,
          },
          {
            id: 'global',
            scope: 'global',
            name: '',
            path: '/memory/',
            entries: cleared ? [] : [entry],
            files: cleared
              ? []
              : files.map((file) => ({ ...file, status: unreadable ? 'unreadable' : 'ok' })),
          },
        ],
      },
    })
  })
  await page.goto(origin)
  await page.addScriptTag({ path: bundle })
  // Initial signed-in access has identity revision zero, which is still valid.
  await expect(page.getByTestId('session-memory')).toBeVisible()
  const settings = page.getByTestId('memory-settings')
  await expect(settings.getByTestId('memory-global-switch')).toBeDisabled()
  await expect(settings.getByRole('alert')).toHaveCount(0)
  await expect(settings.getByRole('button', { name: 'Refresh', exact: true })).toHaveCount(0)
  await expect(settings.getByText('Memory syncs after every five', { exact: false })).toHaveCount(0)
  allowPerceptionRead = true
  authenticated = false
  await page.evaluate(() => window.dispatchEvent(new Event('scholarseed:auth-required')))
  await expect(page.getByTestId('memory-login-required')).toBeVisible()
  await expect(page.getByTestId('session-memory')).toHaveCount(0)
  memoryReads = 0
  assert.equal(memoryReads, 0)
  authenticated = true
  await page.evaluate(() => window.dispatchEvent(new Event('scholarseed:auth-restored')))
  const global = page.getByTestId('memory-global-switch')
  await expect(global).toBeChecked()
  await expect(global).toBeEnabled()
  await expect(page.getByTestId('memory-capture-switch')).toBeEnabled()
  await expect(page.getByTestId('memory-clear-A')).toBeDisabled()
  await expect(page.getByTestId('memory-group-row-empty')).toContainText('No memories yet')
  await expect(page.getByTestId('memory-group-row-empty').getByRole('button')).toHaveCount(0)
  const projectActions = page.getByTestId('memory-group-row-B').getByRole('button')
  await expect(projectActions.last()).toHaveText('View')
  await expect(projectActions.nth(1)).toHaveAttribute('data-testid', 'memory-clear-B')
  await projectActions.last().click()
  await expect(page.getByTestId('memory-files')).toContainText('Project B')
  await expect(page.getByTestId('memory-files').getByText('/B/', { exact: true })).toBeVisible()
  await page.getByTestId('memory-files-back').click()
  await page.getByTestId('memory-clear-B').click()
  await expect(page.getByTestId('memory-clear-confirm')).toBeEnabled()
  healthyProjectAvailable = false
  await expect(page.getByTestId('memory-clear-confirm')).toBeDisabled({ timeout: 10000 })
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(page.getByTestId('memory-group-row-B')).toContainText('temporarily unreadable')
  healthyProjectAvailable = true
  await expect(page.getByTestId('memory-clear-B')).toBeEnabled({ timeout: 10000 })
  await page.getByTestId('memory-clear-B').click()
  await page.getByTestId('memory-clear-confirm').click()
  const projectResult = page.getByRole('alertdialog').getByRole('alert')
  await expect(projectResult).toContainText('Clear results for Project B')
  await expect(projectResult).toContainText(
    'Perception memory library could not be cleared. A memory file changed'
  )
  await expect(projectResult).toContainText(
    'Clear status unknown for Conversation memory library. The service returned HTTP 503.'
  )
  rejectProjectClear = false
  await page.getByTestId('memory-clear-confirm').click()
  await expect(page.getByTestId('memory-group-row-B').getByRole('button')).toHaveCount(0)
  await expect(page.getByTestId('memory-clear-A')).toBeDisabled()
  await page.getByTestId('memory-local-directory-global').click()
  assert.deepEqual(await page.evaluate('window.pathActions'), [
    ['authorize', 'external', '/memory/'],
    ['open', '/memory/'],
  ])
  await global.click()
  await expect(global).not.toBeChecked()
  await expect(page.getByTestId('memory-project-switch')).toBeChecked()
  await expect(page.getByTestId('session-memory')).toBeVisible()
  await expect(page.getByTestId('task-overview-memory')).toBeVisible()
  await page.getByTestId('memory-session-file-background').click()
  await expect(page.getByTestId('memory-file-preview')).toHaveCount(0)
  await expect(page.getByTestId('opened-memory')).toContainText('memory:/memory/background.md')
  await expect(page.getByTestId('opened-memory')).toContainText('Full detail')
  await expect(page.getByTestId('opened-memory')).toContainText('"editable":false')
  await page.evaluate(() =>
    (window as unknown as { selectSession: (id: string) => void }).selectSession('two')
  )
  await expect(page.getByTestId('session-memory')).toHaveCount(0)
  await page.evaluate(() =>
    (window as unknown as { selectSession: (id: string) => void }).selectSession('one')
  )
  await expect(page.getByTestId('session-memory')).toBeVisible()
  await page.getByTestId('memory-directory-global').click()
  await expect(page.getByTestId('memory-file-background.md')).toHaveCount(1)
  await expect(page.getByTestId('memory-file-list')).not.toContainText('/memory/background.md')
  await page.getByTestId('memory-local-file-background.md').click()
  assert.deepEqual(await page.evaluate('window.pathActions.slice(-2)'), [
    ['authorize', 'external', '/memory/background.md'],
    ['open', '/memory/background.md'],
  ])
  await page.getByTestId('memory-file-background.md').click()
  await expect(
    page.getByTestId('memory-file-preview').getByText('File path: /memory/background.md')
  ).toBeVisible()
  await expect(page.getByTestId('memory-document-content')).toContainText('Manual text')
  await expect(page.getByTestId('memory-document-content')).toContainText(
    'A researcher studies oceans'
  )
  unreadable = true
  await expect(page.getByTestId('memory-document-content')).toContainText(
    'The file is temporarily unreadable.',
    { timeout: 15000 }
  )
  await expect(page.getByTestId('memory-document-content')).not.toContainText(
    'A researcher studies oceans'
  )
  unreadable = false
  await expect(page.getByTestId('memory-document-content')).toContainText(
    'A researcher studies oceans',
    { timeout: 15000 }
  )
  await page.keyboard.press('Escape')
  await page.getByTestId('memory-files-back').click()
  await page.getByTestId('memory-clear-global').click()
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  assert.equal(cleared, false)
  await page.getByTestId('memory-clear-global').click()
  await page.getByTestId('memory-clear-confirm').click()
  await expect(page.getByRole('alertdialog')).toBeVisible()
  const clearResult = page.getByRole('alertdialog').getByRole('alert')
  await expect(clearResult).toContainText('Clear results for Global memory')
  await expect(clearResult).toContainText('Perception memory library cleared.')
  await expect(clearResult).toContainText('Conversation memory library')
  await expect(clearResult).toContainText(
    'Wait for active conversations or memory tasks to finish.'
  )
  assert.equal(cleared, false)
  await expect(page.getByTestId('memory-clear-confirm')).toBeEnabled()
  await page.getByTestId('memory-clear-confirm').click()
  await expect(page.getByTestId('session-memory')).toHaveCount(0)
  assert.equal(cleared, true)
  await page.getByTestId('memory-directory-global').click()
  await page.getByTestId('memory-file-background.md').click()
  await expect(page.getByTestId('memory-document-content')).toContainText('Manual text')
  await expect(page.getByTestId('memory-document-content')).not.toContainText('Observed reading')
  await page.keyboard.press('Escape')
  await page.getByTestId('memory-files-back').click()
  await page.getByTestId('memory-capture-switch').click()
  await expect(page.getByTestId('memory-capture-switch')).toBeChecked()
  await page.getByTestId('memory-project-switch').click()
  await expect(page.getByTestId('memory-project-switch')).not.toBeChecked()
  assert.equal(captureEnabled, true)
  assert.equal(enabled.project, false)
  emptyLibraries = true
  await expect(page.getByTestId('memory-global-empty')).toHaveText('No global memories yet')
  await expect(page.getByTestId('memory-project-empty')).toHaveText('No project memories yet')
  await expect(page.locator('[data-testid^="memory-group-row-"]')).toHaveCount(0)
  authenticated = false
  await page.evaluate(() => window.dispatchEvent(new Event('scholarseed:auth-required')))
  await expect(page.getByTestId('memory-login-required')).toBeVisible()
  await expect(page.getByTestId('memory-document-content')).toHaveCount(0)
  await expect(page.getByTestId('session-memory')).toHaveCount(0)
  assert.deepEqual(writes, [
    'POST /api/serve/perception/groups/B/clear',
    'DELETE /api/serve/memory/projects/B/library',
    'POST /api/serve/perception/groups/B/clear',
    'DELETE /api/serve/memory/projects/B/library',
    'PUT /api/serve/memory/settings',
    'PUT /api/serve/perception/modes',
    'POST /api/serve/perception/groups/global/clear',
    'DELETE /api/serve/memory/global/library',
    'POST /api/serve/perception/groups/global/clear',
    'DELETE /api/serve/memory/global/library',
    'PUT /api/serve/perception/settings',
    'PUT /api/serve/memory/settings',
    'PUT /api/serve/perception/modes',
  ])
})
