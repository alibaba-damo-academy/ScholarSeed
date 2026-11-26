import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import { chromium, expect } from '@playwright/test'
import { createServer, transformWithEsbuild, type Plugin } from 'vite'
import { renderFixture } from '../../../../test-helpers/render.ts'

const ROOT = path.resolve(import.meta.dirname, '../..')
const ENTRY = '\0composer-material.tsx'
const plugin: Plugin = {
  name: 'composer-material',
  resolveId: (source) => (source === 'composer-material' ? ENTRY : undefined),
  async load(id) {
    if (id !== ENTRY) return
    const source = `
      import '/browser.ts'
      import React from 'react'
      import {createRoot} from 'react-dom/client'
      import {I18nextProvider} from 'react-i18next'
      import {createLocalization} from '/@fs/${path.resolve(ROOT, '../../localization/engine.ts')}'
      import {resources} from '/@fs/${path.resolve(ROOT, '../../localization/resources.ts')}'
      import {ComposerScenes} from '/components/examples/Composer.tsx'
      import {ToastProvider,TooltipProvider} from '/components/ui'
      import {DocumentWorkspaceContext, documentWorkspaces} from '/features/workbench/workspace.ts'
      import '/styles.css'
      const localization = createLocalization('en', resources, {report: () => undefined})
      const catalog = {models:[{key:'material-one',label:'Model One',billing:'api',image_input:true},{key:'material-two',label:'Model Two',billing:'api'}],hiddenModels:[],subscriptionGroups:[],personalProfiles:null}
      const attachments = [{type:'file',id:'paper',title:'paper.pdf',path:'/tmp/paper.pdf',mediaType:'application/pdf',size:1234}]
      createRoot(document.getElementById('root')).render(
        <I18nextProvider i18n={localization}><TooltipProvider><ToastProvider>
          <DocumentWorkspaceContext.Provider value={documentWorkspaces.forProject(null)}>
            <ComposerScenes catalog={catalog} attachments={attachments}/>
          </DocumentWorkspaceContext.Provider>
        </ToastProvider></TooltipProvider></I18nextProvider>)
    `
    return (
      await transformWithEsbuild(source, 'composer-material.tsx', {
        loader: 'tsx',
        jsx: 'automatic',
        tsconfigRaw: {},
      })
    ).code
  },
  configureServer(server) {
    server.middlewares.use('/composer-material.html', async (_request, response) => {
      response.setHeader('Content-Type', 'text/html')
      response.end(
        await server.transformIndexHtml(
          '/composer-material.html',
          '<!doctype html><div id="root"></div><script type="module">import "composer-material"</script>'
        )
      )
    })
  },
}

test(
  'Composer materials preserve editing, submission validation, mode-specific controls and reset',
  { timeout: 90_000 },
  async (context) => {
    const fixture = await renderFixture(ROOT, {
      launch: () => chromium.launch({ headless: true, channel: process.env.PLAYWRIGHT_CHANNEL }),
      create: (config) => createServer({ ...config, plugins: [...(config.plugins ?? []), plugin] }),
    })
    context.after(() => fixture.close())
    const page = await fixture.page(context)
    await page.setViewportSize({ width: 1280, height: 1000 })
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.goto(new URL('/composer-material.html', fixture.url).href)
    const categories = page.getByRole('tablist', { name: 'Composer presentation', exact: true })
    await expect(categories.getByRole('tab')).toHaveCount(4)
    const choose = async (label: string, value: string) => {
      const dropdown = page.getByRole('combobox', { name: label, exact: true })
      if (await dropdown.count()) {
        await dropdown.click()
        await page.getByRole('option', { name: value, exact: true }).click()
        return
      }
      await page
        .getByRole('tablist', { name: label, exact: true })
        .getByRole('tab', { name: value, exact: true })
        .click()
    }
    await expect(page.getByTestId('composer-sample')).toHaveCSS('width', '430px')
    await expect(page.getByRole('tablist', { name: 'Content height', exact: true })).toHaveCount(0)
    await choose('Content', 'Empty')
    await expect(page.getByTestId('composer-send')).toBeDisabled()
    const editor = page.getByTestId('composer-input')
    await editor.fill('Explain this paper')
    await expect(page.getByTestId('composer-send')).toBeEnabled()
    await page.getByTestId('composer-send').click()
    await expect(page.getByTestId('composer-stop')).toBeVisible()
    await page.getByTestId('composer-stop').click()
    await expect(page.getByTestId('composer-send')).toBeVisible()
    await choose('Input state', 'Disabled')
    await expect(page.getByRole('combobox', { name: 'Content', exact: true })).toHaveCount(0)
    await expect(page.getByRole('tablist', { name: 'Task state', exact: true })).toHaveCount(0)
    await expect(editor).not.toBeEditable()
    await page.getByRole('button', { name: 'Reset', exact: true }).click()
    await expect(editor).toBeEditable()
    await choose('Content', 'Attachments')
    await expect(
      page.getByTestId('composer-reference-tray').getByLabel('paper.pdf', { exact: true })
    ).toBeVisible()
    await choose('Content', 'Quote')
    await expect(page.getByTestId('assistant-selection-quote')).toBeVisible()
    await categories.getByRole('tab', { name: 'Wide Composer', exact: true }).click()
    await expect(page.getByTestId('composer-sample')).toHaveAttribute('data-mode', 'wide')
    await categories.getByRole('tab', { name: 'Floating Composer', exact: true }).click()
    await expect(page.getByRole('tablist', { name: 'AI disclaimer', exact: true })).toHaveCount(0)
    await page.getByRole('button', { name: 'Collapse composer', exact: true }).click()
    await expect(page.getByTestId('composer-send')).toBeHidden()
    await expect(page.getByRole('combobox', { name: 'Content', exact: true })).toHaveCount(0)
    await expect(page.getByRole('tablist', { name: 'Task title', exact: true })).toHaveCount(0)
    await page.getByRole('button', { name: 'Expand composer', exact: true }).click()
    await expect(page.getByTestId('composer-send')).toBeVisible()
    await choose('Position', 'Free dragging')
    const panel = page.getByTestId('composer-floating-panel')
    const before = await panel.boundingBox()
    await page.getByRole('button', { name: 'Move composer (arrow keys supported)' }).focus()
    await page.keyboard.press('ArrowLeft')
    const after = await panel.boundingBox()
    assert.ok(before && after && after.x < before.x)
    await categories.getByRole('tab', { name: 'Bubble Composer', exact: true }).click()
    await expect(page.getByRole('tablist', { name: 'Content', exact: true })).toHaveCount(0)
    await expect(page.frameLocator('iframe').getByTestId('resource-ai-suggestion')).toBeVisible()
    assert.deepEqual(errors, [])
  }
)
