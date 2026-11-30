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

test('discovery reader keeps citations in supporting lists and discussion in the top toolbar', async () => {
  const bundle = await build({
    stdin: {
      resolveDir: DESKTOP,
      loader: 'tsx',
      contents: `
        import React, { useState } from 'react'
        import { createRoot } from 'react-dom/client'
        import { Reader } from './src/renderer/src/features/literature/Reader'
        import { Joining } from './src/renderer/src/features/literature/Joining'
        import { paperJoinKey } from './src/renderer/src/features/literature/hierarchy'
        import { ToastProvider } from './src/renderer/src/components/ui'
        import { HotSubjects } from './src/renderer/src/features/literature/Hot'
        import { Subjects } from './src/renderer/src/features/literature/Subjects'
        import { CURATED_PAPERS } from './src/renderer/src/features/literature/recommendations'
        window.language = 'zh'
        function App() {
          const [language, setLanguage] = useState('zh')
          const [discussion, setDiscussion] = useState(false)
          const [library, setLibrary] = useState(false)
          const [subject, setSubject] = useState('all')
          const [hotSubject, setHotSubject] = useState('all')
          const [hasAbstract, setHasAbstract] = useState(true)
          const [fulltextState, setFulltextState] = useState('idle')
          const [joined, setJoined] = useState(false)
          const [continueError, setContinueError] = useState(false)
          const [receipts, setReceipts] = useState(new Map())
          const paper = CURATED_PAPERS.find(paper => paper.id === 'psydepth')
          return <>
            <button onClick={() => { window.language = 'en'; setLanguage('en') }}>English</button>
            <button onClick={() => { setHasAbstract(false); setContinueError(false) }}>Missing abstract</button>
            <button onClick={() => setFulltextState('failed')}>Fulltext failed</button>
            <button onClick={() => setFulltextState('ready')}>Fulltext ready</button>
            <button onClick={() => setJoined(true)}>Already saved</button>
            <button onClick={() => setContinueError(true)}>Failed continuation</button>
            {discussion && <output>Discussion requested</output>}
            {library && <output>Library requested</output>}
            <div data-testid="hot-subjects"><HotSubjects
              categories={{'人工智能/人工智能|AI/AI': 2, '量子科技/量子计算|Quantum/Computing': 1}}
              value={hotSubject} onChange={setHotSubject} language={language} /></div>
            <output data-testid="hot-subject-value">{hotSubject}</output>
            <Subjects value={subject} onChange={setSubject} />
            <output data-testid="selected-subject">{subject}</output>
            <ToastProvider><div data-testid="fixture-joining">
              <Joining iconOnly label="Fixture join" icon={<span>+</span>} papers={[paper.metadata]}
                ports={{receipts, destinations: async () => ({collections: [], projects: []}),
                  admit: async (_, destination) => {
                    await new Promise((resolve, reject) => { window.finishAdmission = resolve; window.failAdmission = reject })
                    setReceipts(new Map([[paperJoinKey(paper.metadata), destination]]))
                  }, createCollection: async () => ({id: 'fixture', name: 'Fixture'}), created: () => {}}} />
            </div></ToastProvider>
            <Reader paper={{...paper, metadata: {...paper.metadata, abstract: hasAbstract ? 'Original abstract fixture, unchanged across interface languages.' : ''}}}
              onLibrary={() => setLibrary(true)} onFulltext={() => setFulltextState('fetching')}
              fetchingFulltext={fulltextState === 'fetching'} fulltextReady={fulltextState === 'ready'}
              fulltextError={fulltextState === 'failed' ? 'Full text download failed' : undefined}
              joined={joined} continueError={continueError}
              admission={(_, iconOnly) => <button>{iconOnly ? 'Add paper' : 'Save metadata'}</button>}
              admissionReference={(_, iconOnly) => <button>{iconOnly ? 'Add reference' : 'Reference metadata'}</button>}
              copyAction={() => <button>Copy original link</button>}
              onBack={() => {}} onOriginal={() => {}}
              onDiscuss={() => setDiscussion(true)} scroll={0} onScroll={() => {}} />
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
        name: 'discovery-translations',
        setup(builder) {
          builder.onResolve({ filter: /^react-i18next$/ }, () => ({
            path: 'i18n',
            namespace: 'fixture',
          }))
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
    const hotTrigger = page.getByTestId('hot-subjects').getByRole('button')
    await hotTrigger.click()
    const allCategory = page.getByRole('menuitemradio', { name: '全部学科', exact: true })
    await expect(allCategory).toHaveAttribute('aria-checked', 'true')
    await expect(allCategory.locator('svg')).toHaveCount(1)
    const aiPrimary = page.getByRole('menuitem', { name: '人工智能', exact: true })
    await aiPrimary.hover()
    const aiAll = page.getByRole('menuitemradio', { name: '全部', exact: true })
    const aiLeaf = page.getByRole('menuitemradio', { name: '人工智能', exact: true })
    await expect(aiAll).toBeVisible()
    await expect(aiLeaf).toBeVisible()
    await aiLeaf.click()
    await expect(page.getByTestId('hot-subject-value')).toHaveText('人工智能/人工智能|AI/AI')
    await hotTrigger.click()
    await expect(allCategory).toHaveAttribute('aria-checked', 'false')
    await expect(allCategory.locator('svg')).toHaveCount(0)
    await aiPrimary.hover()
    await expect(aiLeaf).toHaveAttribute('aria-checked', 'true')
    await aiAll.click()
    await expect(page.getByTestId('hot-subject-value')).toHaveText('人工智能|AI')
    await expect(hotTrigger).toContainText('人工智能')
    await hotTrigger.click()
    await expect(allCategory).toHaveAttribute('aria-checked', 'false')
    await allCategory.click()
    await expect(page.getByTestId('hot-subject-value')).toHaveText('all')
    await hotTrigger.click()
    await expect(allCategory).toHaveAttribute('aria-checked', 'true')
    await page.keyboard.press('Escape')
    const joining = page.getByTestId('fixture-joining')
    await joining.getByRole('button', { name: 'Fixture join' }).click()
    await page.getByRole('menuitem', { name: '直接加入', exact: true }).click()
    await expect(joining.getByRole('button')).toHaveAttribute('data-loading', 'true')
    await expect(joining.getByRole('status')).toHaveCount(1)
    await page.evaluate(() => (window as unknown as { failAdmission: () => void }).failAdmission())
    await expect(joining.getByRole('button')).toBeEnabled()
    await joining.getByRole('button', { name: 'Fixture join' }).click()
    await page.getByRole('menuitem', { name: '直接加入', exact: true }).click()
    await expect(joining.getByRole('button')).toHaveAttribute('data-loading', 'true')
    await page.evaluate(() =>
      (window as unknown as { finishAdmission: () => void }).finishAdmission()
    )
    await expect(joining.getByRole('img', { name: '已加入', exact: true })).toHaveCount(1)
    await expect(joining.getByRole('button')).toHaveCount(0)
    await expect(
      joining.getByTestId('literature-joined-icon').locator('.iconfont')
    ).toHaveAttribute('class', /line-operation-select/)
    await expect(page.getByRole('link', { name: 'arXiv：2611.09061' })).toBeVisible()
    await expect(
      page
        .getByRole('navigation', { name: '论文内容导航', exact: true })
        .getByRole('button', { name: '书深解读', exact: true })
    ).toHaveCount(0)
    await expect(page.getByTestId('discovery-paper-summary')).toBeVisible()
    await expect(page.getByTestId('discovery-original-abstract')).toBeVisible()
    const guide = page.getByTestId('discovery-reading-guide')
    await expect(guide.getByRole('list')).toHaveCount(0)
    await expect(guide.getByRole('button')).toHaveCount(3)
    await expect(guide.getByRole('button', { name: '获取全文', exact: true })).toBeEnabled()
    await expect(guide.getByRole('button', { name: 'Save metadata' })).toBeVisible()
    await expect(
      page.getByTestId('discovery-reading-toolbar').getByRole('button', { name: 'Save metadata' })
    ).toHaveCount(1)
    const toolbar = page.getByTestId('discovery-reading-toolbar')
    assert.deepEqual(await toolbar.getByRole('button').allTextContents(), [
      '返回论文发现',
      '',
      'Save metadata',
    ])
    await expect(page.getByRole('button', { name: '查看原文', exact: true })).toHaveCount(0)
    await expect(
      page.getByTestId('discovery-original-abstract').getByTestId('discovery-reading-guide')
    ).toBeVisible()
    await expect(guide.getByRole('button', { name: '加入文献库并继续' })).toBeEnabled()
    await guide.getByRole('button', { name: '加入文献库并继续' }).click()
    await expect(page.getByText('Library requested')).toBeVisible()
    await page.getByRole('button', { name: 'Already saved' }).click()
    await expect(guide.getByRole('button', { name: '在文献库中继续阅读' })).toBeVisible()
    await page.getByRole('button', { name: 'Failed continuation' }).click()
    await expect(guide.getByRole('alert')).toBeVisible()
    await expect(guide.getByRole('button', { name: '重试并继续阅读' })).toBeEnabled()
    const subjectsTrigger = page.getByRole('button', { name: '筛选', exact: true })
    await expect(subjectsTrigger).toHaveText('全部学科')
    await subjectsTrigger.click()
    await expect(page.getByRole('combobox')).toHaveCount(0)
    await expect(page.getByRole('menuitem')).toHaveCount(11)
    await page.getByRole('searchbox', { name: '搜索学科…' }).fill('人工智能')
    await page.getByRole('menuitem', { name: '人工智能与计算机', exact: true }).click()
    await expect(
      page.getByRole('menu', { name: '筛选', exact: true }).getByRole('searchbox')
    ).toHaveValue('人工智能')
    await expect(page.getByRole('menu', { name: '人工智能与计算机', exact: true })).toBeVisible()
    await expect(
      page.getByRole('menuitem', { name: '人工智能与计算机', exact: true })
    ).toBeVisible()
    await expect(page.getByTestId('selected-subject')).toHaveText('all')
    await page.getByRole('menuitem', { name: '人工智能', exact: true }).press('Enter')
    await expect(page.getByTestId('selected-subject')).toHaveText('52020')
    await expect(subjectsTrigger).toHaveText('人工智能')
    await expect(page.getByRole('menu', { name: '筛选', exact: true })).toHaveCount(0)
    await page.getByRole('button', { name: '筛选', exact: true }).click()
    await page.getByRole('searchbox', { name: '搜索学科…' }).fill('不存在的学科')
    await expect(page.getByText('未找到匹配的学科')).toBeVisible()
    await page.getByRole('searchbox', { name: '搜索学科…' }).fill('数学')
    await page.getByRole('menuitem', { name: '数学与统计', exact: true }).click()
    await expect(page.getByRole('menuitem', { name: '人工智能', exact: true })).toHaveCount(0)
    const mathMenu = page.getByRole('menu', { name: '数学与统计', exact: true })
    await expect(page.getByRole('menuitem', { name: '全部数学与统计', exact: true })).toHaveCount(0)
    await mathMenu.getByRole('searchbox').fill('不存在')
    await expect(mathMenu).toContainText('未找到匹配的学科')
    await mathMenu.getByRole('searchbox').fill('数学史')
    await expect(mathMenu.getByRole('menuitem')).toHaveCount(1)
    await mathMenu.getByRole('menuitem', { name: '数学史', exact: true }).press('Enter')
    await expect(subjectsTrigger).toHaveText('数学史')
    await subjectsTrigger.click()
    await page.getByRole('menuitem', { name: '全部', exact: true }).click()
    await expect(page.getByTestId('selected-subject')).toHaveText('all')
    await expect(subjectsTrigger).toHaveText('全部学科')
    await expect(page.getByRole('tab')).toHaveCount(0)
    const summary = page.getByTestId('discovery-paper-summary')
    const abstract = page.getByTestId('discovery-original-abstract')
    await expect(summary).toBeVisible()
    await expect(summary).toContainText('发现推理能力并不会普遍带来更好的创作')
    await expect(abstract).toBeVisible()
    await expect(abstract).toContainText(
      'Original abstract fixture, unchanged across interface languages.'
    )
    await expect(abstract.locator(':scope > p')).toHaveAttribute('lang', 'en')
    await expect(page.getByTestId('discovery-interpretation')).toHaveCount(0)
    await expect(page.locator('aside')).toHaveCount(0)
    await expect(page.locator('article > header [aria-label^="引用"]')).toHaveCount(0)
    await expect(page.getByLabel('引用 3250 次').first()).toBeVisible()
    await expect(
      page
        .getByTestId('discovery-reading')
        .locator('ol')
        .first()
        .locator('li')
        .first()
        .getByRole('button', { name: 'Reference metadata', exact: true })
    ).toBeVisible()
    await expect(page.getByLabel('引用 18 次')).toHaveCount(0)
    await expect(page.getByRole('heading', { name: /^推荐论文\s*4$/ })).toBeVisible()
    await expect(page.getByRole('article').getByRole('button', { name: '与书深对话' })).toHaveCount(
      0
    )
    await page.getByRole('button', { name: /^推荐论文\s*4$/ }).click()
    await expect(page.getByLabel('引用 18 次')).not.toBeVisible()
    const contents = page.getByRole('navigation', { name: '论文内容导航', exact: true })
    await expect(contents).toHaveCount(0)
    await page.getByRole('button', { name: '与书深对话', exact: true }).click()
    await expect(page.getByText('Discussion requested')).toBeVisible()
    await page.getByRole('button', { name: 'English', exact: true }).click()
    await expect(page.getByRole('navigation', { name: 'Paper contents', exact: true })).toHaveCount(
      0
    )
    await expect(page.getByRole('link', { name: 'arXiv:2611.09061' })).toBeVisible()
    await expect(page.getByRole('tab')).toHaveCount(0)
    await expect(abstract).toContainText(
      'Original abstract fixture, unchanged across interface languages.'
    )
    await page.getByRole('button', { name: 'Missing abstract' }).click()
    await expect(abstract).toContainText(TRANSLATIONS.en.discovery.prototype.abstractUnavailable)
    await expect(abstract).toContainText(TRANSLATIONS.en.discovery.guide.emptyHint)
    await expect(abstract.getByTestId('discovery-reading-guide')).toHaveCount(0)
    await expect(
      abstract.getByRole('button', { name: 'Fetch full text', exact: true })
    ).toBeEnabled()
    await expect(abstract.getByRole('button', { name: 'Save metadata' })).toHaveCount(0)
    await abstract.getByRole('button', { name: 'Fetch full text', exact: true }).click()
    await expect(abstract.getByRole('button')).toBeDisabled()
    await page.getByRole('button', { name: 'Fulltext failed', exact: true }).click()
    await expect(abstract.getByRole('alert')).toHaveText('Full text download failed')
    await expect(abstract.getByRole('button')).toBeEnabled()
    await page.getByRole('button', { name: 'Fulltext ready', exact: true }).click()
    await expect(
      abstract.getByRole('button', { name: 'Continue reading in library' })
    ).toBeEnabled()
    await expect(page.getByRole('heading', { name: /^Recommended papers\s*4$/ })).toBeVisible()
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})
