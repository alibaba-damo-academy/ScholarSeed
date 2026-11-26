import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { chromium, expect } from '@playwright/test'
import { build } from 'esbuild'

const DESKTOP = fileURLToPath(new URL('../../../../../', import.meta.url))
const TRANSLATIONS = Object.fromEntries(
  ['zh', 'en'].map((language) => [
    language,
    JSON.parse(
      readFileSync(join(DESKTOP, `src/localization/locales/${language}/literature.json`), 'utf8')
    ),
  ])
)

test('hot card shows the localized one-line interpretation or a placeholder', async () => {
  const bundle = await build({
    stdin: {
      resolveDir: DESKTOP,
      loader: 'tsx',
      contents: `
        import React, { useState } from 'react'
        import { createRoot } from 'react-dom/client'
        import { HotGrid } from './src/renderer/src/features/literature/Hot'
        window.language = 'zh'
        const base = {
          abstract: 'fixture abstract', authors: ['Ada Lovelace'], category: ['人工智能/人工智能|AI/AI'],
          doi: '', pubdate: '2026-11-18', score: 1, url: 'https://example.com', venue_name: 'arXiv', venue_id: 'arxiv',
        }
        const papers = [
          { ...base, id: 'both', title: 'Both locales', one_line_interpretation: { en: 'EN interpretation one', zh: '中文解读一' } },
          { ...base, id: 'absent', title: 'No interpretation' },
          { ...base, id: 'fallback', title: 'Only English', one_line_interpretation: { en: 'EN only fallback', zh: '' } },
        ]
        function App() {
          const [language, setLanguage] = useState('zh')
          return <>
            <button onClick={() => { window.language = 'en'; setLanguage('en') }}>English</button>
            <button onClick={() => { window.language = 'zh'; setLanguage('zh') }}>Chinese</button>
            <HotGrid papers={papers} loading={false} error={null} hasData language={language}
              saved={papers.map((paper) => paper.id)} onOpen={() => {}} onJoined={() => {}}
              onRetry={() => {}} dismissals={{}} onDismiss={() => {}} />
          </>
        }
        createRoot(document.getElementById('root')).render(<App />)
      `,
    },
    bundle: true,
    write: false,
    platform: 'browser',
    format: 'iife',
    jsx: 'automatic',
    define: { 'import.meta.env.DEV': 'false' },
    loader: { '.css': 'empty', '.png': 'dataurl', '.svg': 'dataurl', '.webp': 'dataurl' },
    plugins: [
      {
        name: 'hot-translations',
        setup(builder) {
          builder.onResolve({ filter: /^react-i18next$/ }, () => ({ path: 'i18n', namespace: 'fixture' }))
          builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
            loader: 'js',
            contents: `export const I18nextProvider = ({children}) => children;
            const translations = ${JSON.stringify(TRANSLATIONS)};
            export const useTranslation = () => ({
              i18n: { resolvedLanguage: window.language },
              t: (key, values = {}) => {
                const value = key.split('.').reduce((node, part) => node?.[part], translations[window.language]);
                return typeof value === 'string' ? value.replace(/{{(.*?)}}/g, (_, name) => values[name] ?? '') : key
              }
            })`,
          }))
        },
      },
    ],
  })
  const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || undefined })
  try {
    const page = await browser.newPage()
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.setContent('<div id="root"></div>')
    await page.addScriptTag({ content: bundle.outputFiles[0].text })
    const card = (id: string) => page.getByTestId(`hot-paper-${id}`)
    await expect(card('both')).toContainText('中文解读一')
    await expect(card('absent')).toContainText('暂无解读')
    await expect(card('fallback')).toContainText('EN only fallback')
    await page.getByRole('button', { name: 'English', exact: true }).click()
    await expect(card('both')).toContainText('EN interpretation one')
    await expect(card('absent')).toContainText('No interpretation yet')
    await expect(card('fallback')).toContainText('EN only fallback')
    await page.getByRole('button', { name: 'Chinese', exact: true }).click()
    await expect(card('both')).toContainText('中文解读一')
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})
