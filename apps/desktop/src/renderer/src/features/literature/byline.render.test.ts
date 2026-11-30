import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { chromium, expect } from '@playwright/test'
import { build } from 'esbuild'

const DESKTOP = fileURLToPath(new URL('../../../../../', import.meta.url))

test('search metadata separates only present fields and keeps identifier links usable', async () => {
  const bundle = await build({
    stdin: {
      resolveDir: DESKTOP,
      loader: 'tsx',
      contents: `
        import React from 'react'
        import { createRoot } from 'react-dom/client'
        import { SearchSurface } from './src/renderer/src/features/literature/Matches'
        import { ToastProvider } from './src/renderer/src/components/ui'
        const base = {authors: [], title: 'Paper', abstract: '', reason: '', source: 'fixture'}
        const papers = [
          {...base, paper_id: 'full', year: 2026, venue: 'Nature', citation_count: 0, doi: '10.1234/example', arxiv_id: '2611.00001'},
          {...base, paper_id: 'year', year: 2026},
          {...base, paper_id: 'empty', year: null, venue: 'unknown', citation_count: null},
          {...base, paper_id: 'identifier', doi: '10.1234/only'},
        ]
        window.opened = []
        createRoot(document.getElementById('root')).render(<ToastProvider>
          <SearchSurface papers={papers} status="completed" output="" columnSet="search"
            actions={{receipts: new Map(), Join: () => null, openSource: async (_, url) => {window.opened.push(url)}}} />
        </ToastProvider>)
      `,
    },
    bundle: true,
    write: false,
    platform: 'browser',
    format: 'iife',
    jsx: 'automatic',
    define: { 'import.meta.env.DEV': 'false' },
    loader: {
      '.css': 'empty',
      '.png': 'dataurl',
      '.gif': 'dataurl',
      '.svg': 'dataurl',
      '.webp': 'dataurl',
    },
    plugins: [
      {
        name: 'metadata-translations',
        setup(builder) {
          builder.onResolve({ filter: /^react-i18next$/ }, () => ({
            path: 'i18n',
            namespace: 'fixture',
          }))
          builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
            loader: 'js',
            contents:
              'export const useTranslation = () => ({ t: (key, values) => values?.count != null ? values.count + " citations" : key })',
          }))
        },
      },
    ],
  })
  const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL })
  try {
    const page = await browser.newPage()
    await page.setContent('<div id="root"></div>')
    await page.addScriptTag({ content: bundle.outputFiles[0].text })
    const full = page.getByTestId('search-paper-full')
    await expect(full).toContainText('0 citations')
    await expect(full.locator('hr[aria-orientation="vertical"]')).toHaveCount(3)
    assert.ok(!(await full.innerText()).includes('·'))
    for (const id of ['year', 'empty', 'identifier']) {
      await expect(page.getByTestId('search-paper-' + id).locator('hr')).toHaveCount(0)
    }
    await expect(page.getByTestId('search-paper-empty')).not.toContainText('unknown')
    await full.getByRole('link', { name: 'columns.doi', exact: true }).click()
    assert.deepEqual(await page.evaluate('window.opened'), ['https://doi.org/10.1234/example'])
  } finally {
    await browser.close()
  }
})
