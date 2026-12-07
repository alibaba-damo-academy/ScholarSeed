import path from 'node:path'
import test, { after } from 'node:test'
import { chromium, expect } from '@playwright/test'
import react from '@vitejs/plugin-react'
import { transformWithEsbuild, type Plugin } from 'vite'
import { renderServers } from '../../../../../tests/helpers/render.ts'

const servers = renderServers({ after })
const ENTRY = '/schedule-editor-probe.tsx'
const modules: Record<string, string> = {
  'react-i18next': `export const useTranslation = () => ({t: key => key, i18n: {language: 'en'}}); export const I18nextProvider = ({children}) => children; export const initReactI18next = {type: '3rdParty', init() {}}`,
  '../../store': `export const useApp = () => ({state: {catalog: {models: [{key: 'model'}]}}})`,
  '../../catalog': `export const effectiveSessionModelKey = () => 'model'; export const selectableActionModelKey = () => 'model'`,
  '../../reasoning': `export const modelDefaultEffort = () => ''`,
  './Configuration': `export const Configuration = () => null`,
}
const names = Object.keys(modules)
const plugin: Plugin = {
  name: 'schedule-editor-probe',
  enforce: 'pre',
  resolveId(source, importer) {
    if (source === ENTRY) return ENTRY
    if (
      source in modules &&
      (source === 'react-i18next' || importer?.includes('/schedules/Editor.tsx'))
    )
      return '\0editor:' + names.indexOf(source) + '.tsx'
    return null
  },
  async load(id) {
    const source =
      id === ENTRY
        ? `
      import React from 'react'
      import {createRoot} from 'react-dom/client'
      import {Editor} from '/features/schedules/Editor.tsx'
      import {newSchedule} from '/features/schedules/model.ts'
      createRoot(document.getElementById('root')).render(<Editor
        initial={{...newSchedule(), frequency: 'interval', name: 'Check', prompt: 'Reply',
          execution: {model_key: 'model', reasoning_effort: '', references: [], contexts: []}}}
        project={{id: 'project', path: '/project', name: 'Project'}}
        onSave={async () => {}} onClose={() => {}}/>)
    `
        : id.startsWith('\0editor:')
          ? modules[names[Number(id.slice('\0editor:'.length, -4))]]
          : null
    if (!source) return null
    return (
      await transformWithEsbuild(source, 'editor-probe.tsx', {
        loader: 'tsx',
        jsx: 'automatic',
        tsconfigRaw: {},
      })
    ).code
  },
  configureServer(server) {
    server.middlewares.use('/__editor', (_request, response, next) => {
      server
        .transformIndexHtml(
          '/__editor',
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

test('cleared interval stays empty, signals required validation, and accepts replacement minutes', async () => {
  const server = await servers.create({
    configFile: false,
    root: path.resolve(import.meta.dirname, '../../..'),
    plugins: [plugin, react()],
    cacheKey: 'schedule-editor',
    optimizeDeps: { include: ['react', 'react-dom/client', 'lucide-react'] },
    server: { host: '127.0.0.1', port: 0 },
  })
  await server.listen()
  const browser = await chromium.launch({ headless: true, channel: process.env.PLAYWRIGHT_CHANNEL })
  try {
    const page = await browser.newPage()
    await page.goto(`${server.resolvedUrls!.local[0]}__editor`)
    const minutes = page.getByRole('spinbutton', { name: 'interval', exact: true })
    const save = page.getByRole('button', { name: 'createTask', exact: true })
    await expect(minutes).toHaveValue('30')
    await expect(save).toBeEnabled()
    await minutes.fill('')
    await minutes.blur()
    await expect(minutes).toHaveValue('')
    await expect(minutes).toHaveAttribute('aria-invalid', 'true')
    await expect(page.getByRole('alert')).toHaveText('intervalRequired')
    await expect(save).toBeDisabled()
    await expect
      .poll(() => minutes.evaluate((input: HTMLInputElement) => input.validity.valueMissing))
      .toBe(true)
    for (const [input, message] of [
      ['0', 'intervalMinimum'],
      ['525601', 'intervalMaximum'],
      ['1.5', 'intervalInteger'],
    ]) {
      await minutes.fill(input)
      await expect(page.getByRole('alert')).toHaveText(message)
      await expect(minutes).toHaveAttribute('aria-invalid', 'true')
      await expect(save).toBeDisabled()
    }
    await minutes.fill('15')
    await expect(minutes).toHaveValue('15')
    await expect(minutes).not.toHaveAttribute('aria-invalid', 'true')
    await expect(save).toBeEnabled()
    await expect(page.getByRole('alert')).toHaveCount(0)
  } finally {
    await browser.close()
    await server.close()
  }
})
