import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'
import { expect } from '@playwright/test'
import { createServer, transformWithEsbuild } from 'vite'
import { renderFixture } from '../src/test-helpers/render.ts'
import { styles } from '../scripts/shared/styles.cjs'
import zh from '../src/pdfe/console/locales/zh.json' with { type: 'json' }

const ROOT = join(import.meta.dirname, '..')
const ENTRY = '/__layout.tsx'

test('controls reload releases the native overlay after theme selection', async context => {
  const source = (file: string) => '/@fs/' + join(ROOT, file).split('\\').join('/')
  const fixture = await renderFixture(join(ROOT, 'src/renderer'), {
    create: config => createServer({
      ...config,
      css: { postcss: styles('pdfe') },
      plugins: [...config.plugins ?? [], {
        name: 'pdfe-layout-regression',
        configureServer(server) {
          server.middlewares.use(async (request, response, next) => {
            if (!request.url?.startsWith('/__layout.html')) return next()
            response.setHeader('content-type', 'text/html')
            response.end(await server.transformIndexHtml(request.url, '<html><body><div id="root"></div><script type="module" src="' + ENTRY + '"></script></body></html>'))
          })
        },
        resolveId(id) { if (id === ENTRY) return ENTRY },
        async load(id) {
          if (id !== ENTRY) return
          return transformWithEsbuild(`
            import React from 'react'
            import { createRoot } from 'react-dom/client'
            import { PdfeControls } from ${JSON.stringify(source('src/pdfe/console/Controls.tsx'))}
            import { useWorkbenchLayout } from ${JSON.stringify(source('src/pdfe/console/Layout.tsx'))}
            import zh from ${JSON.stringify(source('src/pdfe/console/locales/zh.json'))}
            import ${JSON.stringify(source('src/renderer/src/styles.css'))}
            const theme = sessionStorage.getItem('theme') ?? 'light'
            document.documentElement.dataset.theme = theme
            const native = {
              workbench: { navigationVisible: true, navigationWidth: 420 },
              onWorkbenchChange: () => () => {},
              setWorkbenchOverlay: async open => {
                sessionStorage.setItem('native-overlay', String(open))
                document.documentElement.dataset.nativeOverlay = String(open)
              },
            }
            const fail = () => { throw new Error('Unexpected overlay failure') }
            function Fixture() {
              useWorkbenchLayout(native, fail)
              return <PdfeControls theme={theme} language="zh" login="ready" accountControl pending={false} translate={key => zh[key]} onLogin={() => {}} onLanguage={() => {}} onTheme={value => {
                sessionStorage.setItem('theme', value)
                location.reload()
              }} />
            }
            createRoot(document.getElementById('root')).render(<Fixture />)
          `, ENTRY, { loader: 'tsx', jsx: 'automatic' })
        },
      }],
    }),
  })
  context.after(() => fixture.close())
  const page = await fixture.page(context)
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(fixture.url + '__layout.html')
  await expect(page.locator('html')).toHaveAttribute('data-native-overlay', 'false')
  for (const [label, theme] of [[zh.dark, 'dark'], [zh.light, 'light']] as const) {
    await page.getByTestId('preview-settings-toggle').click()
    await expect(page.locator('html')).toHaveAttribute('data-native-overlay', 'true')
    await page.getByRole('combobox', { name: zh.theme, exact: true }).click()
    await page.getByRole('option', { name: label, exact: true }).click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
    await expect(page.getByTestId('preview-settings-menu')).toHaveCount(0)
    await expect(page.locator('html')).toHaveAttribute('data-native-overlay', 'false')
    assert.equal(await page.evaluate(() => sessionStorage.getItem('native-overlay')), 'false')
  }
  await page.getByTestId('preview-settings-toggle').click()
  await page.keyboard.press('Escape')
  await expect(page.locator('html')).toHaveAttribute('data-native-overlay', 'false')
  assert.deepEqual(errors, [])
})
