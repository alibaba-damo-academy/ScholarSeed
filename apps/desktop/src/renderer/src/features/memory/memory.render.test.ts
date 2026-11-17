import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { chromium, expect } from '@playwright/test'
import { build } from 'esbuild'
import type { SessionMemoryState } from './memories.ts'

const desktop = fileURLToPath(new URL('../../../../../', import.meta.url))
const origin = 'http://127.0.0.1:18789'

test('the memory toolbar binds to the session, previews by scope and confirms scoped deletion', async (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'memory-controls-'))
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
        import { MemoryControls, DraftMemoryControls } from './src/renderer/src/features/memory/Controls'
        window.scholarseed = { getApiBase: () => '${origin}' }
        const i18n = createLocalization('en', resources)
        function Probe() {
          const [session, select] = useState('one')
          const [project, setProject] = useState(false)
          const [global, setGlobal] = useState(false)
          window.selectSession = select
          return <I18nextProvider i18n={i18n}>{session === 'draft'
            ? <DraftMemoryControls projectId={null} enabled={project} onChange={setProject}
                globalEnabled={global} onGlobalChange={setGlobal}/>
            : <MemoryControls key={session} sessionId={session} busy={false}/>}
          </I18nextProvider>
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
  const first: SessionMemoryState = {
    ok: true,
    project_id: 'project-one',
    global_enabled: false,
    project_enabled: false,
    model_configured: true,
    published_revision: 1,
    has_data: true,
    can_clear: true,
    busy: false,
    job: null,
    can_generate: false,
  }
  const second = { ...first, project_id: 'project-two' }
  const writes: string[] = []
  let projectCleared = false
  let globalCleared = false
  await page.route(origin + '/**', async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (path === '/') {
      return route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' })
    }
    const method = request.method()
    if (method !== 'GET') writes.push(method + ' ' + path)
    if (path.endsWith('/overview')) {
      const global = path.includes('/global/')
      const cleared = global ? globalCleared : projectCleared
      return route.fulfill({
        json: {
          ok: true,
          empty: cleared,
          has_data: !cleared,
          busy: false,
          can_clear: !cleared,
          overview_groups: cleared
            ? []
            : global
              ? [{ dimension: 'personal_context', title: null, texts: ['Researcher background'] }]
              : [
                  {
                    dimension: 'research_question',
                    title: 'Ocean circulation',
                    texts: ['Research scope', 'Study question'],
                  },
                ],
        },
      })
    }
    if (method === 'DELETE') {
      if (path.includes('/global/')) globalCleared = true
      else projectCleared = true
      return route.fulfill({ json: { ok: true } })
    }
    const state = path.includes('/one') ? first : second
    if (method === 'PUT') {
      Object.assign(state, request.postDataJSON())
      state.can_generate = state.project_enabled || state.global_enabled
    }
    if (path.endsWith('/generate')) {
      assert.equal(state.can_generate, true)
      state.job = { job_id: 'job', state: 'running', stage: 'extraction' }
      return route.fulfill({ status: 202, json: { ok: true, job_id: 'job', state: 'running' } })
    }
    return route.fulfill({ json: state })
  })

  await page.goto(origin)
  await page.addScriptTag({ path: bundle })
  const global = page.getByRole('switch', { name: 'Use global memory' })
  const project = page.getByRole('switch', { name: 'Use project memory' })
  const generate = page.getByRole('button', { name: 'Generate memory', exact: true })
  const status = page.getByTestId('conversation-memory-status')
  const metrics = page.getByTestId('conversation-memory-metrics')
  await expect(status).toContainText('Enable global or project memory')
  await expect(generate).toBeDisabled()
  await global.click()
  await expect(global).toBeChecked()
  await expect(project).not.toBeChecked()
  await project.click()
  await expect(project).toBeChecked()
  await generate.click()
  await expect(status).toHaveText('Extracting memory…')
  await expect(generate).toBeDisabled()
  first.job = {
    job_id: 'job',
    state: 'completed',
    stage: 'completed',
    metrics: {
      input_tokens: 12345,
      output_tokens: 678,
      elapsed_seconds: 84.26,
      usage_complete: true,
      model_calls: 3,
    },
  }
  await expect(status).toHaveText('Last memory generation completed', { timeout: 6000 })
  await expect(metrics).toContainText('Input tokens: 12,345')
  await expect(metrics).toContainText('Output tokens: 678')
  await expect(metrics).toContainText('Elapsed: 84.3 s')

  await page.getByTestId('memory-view-overview').click()
  const overview = page.getByTestId('memory-overview-content')
  await expect(overview.getByRole('heading')).toHaveText(['Research Focus', 'Ocean circulation'])
  await expect(overview.getByRole('listitem')).toHaveText(['Research scope', 'Study question'])
  await page.getByRole('button', { name: 'Global background', exact: true }).click()
  await expect(overview.getByRole('listitem')).toHaveText(['Researcher background'])
  await page.getByRole('button', { name: 'Close', exact: true }).click()

  const confirmation = page.getByTestId('memory-clear-confirm')
  await page.getByTestId('memory-clear-library').click()
  await confirmation.getByRole('button', { name: 'Cancel', exact: true }).click()
  assert.equal(projectCleared, false)
  await page.getByTestId('memory-clear-global-library').click()
  await confirmation.getByRole('button', { name: 'Clear memory', exact: true }).click()
  await expect(confirmation).toHaveCount(0)
  assert.equal(globalCleared, true)
  assert.equal(projectCleared, false)
  await page.getByTestId('memory-clear-library').click()
  await confirmation.getByRole('button', { name: 'Clear memory', exact: true }).click()
  await expect(confirmation).toHaveCount(0)
  assert.equal(projectCleared, true)

  const select = (session: string) =>
    page.evaluate((value) => {
      ;(window as unknown as { selectSession: (id: string) => void }).selectSession(value)
    }, session)
  await select('two')
  await expect(status).toContainText('Enable global or project memory')
  await expect(project).not.toBeChecked()
  await expect(metrics).toHaveCount(0)
  await select('draft')
  await expect(project).toBeDisabled()
  await expect(generate).toBeDisabled()
  await expect(global).toBeEnabled()
  await global.click()
  await expect(global).toBeChecked()
  assert.deepEqual(writes, [
    'PUT /api/serve/memory/sessions/one',
    'PUT /api/serve/memory/sessions/one',
    'POST /api/serve/memory/sessions/one/generate',
    'DELETE /api/serve/memory/global/library',
    'DELETE /api/serve/memory/sessions/one/library',
  ])
})
