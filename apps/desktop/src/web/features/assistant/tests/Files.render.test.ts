import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { chromium, expect } from '@playwright/test'
import { build } from 'esbuild'

const DESKTOP = fileURLToPath(new URL('../../../../../', import.meta.url))
const ORIGIN = 'http://127.0.0.1:18776'

for (const mode of ['link', 'actions'] as const) {
  test(`output file ${mode} menus reuse project actions and protect unsaved documents`, async (context) => {
    const directory = mkdtempSync(join(tmpdir(), 'output-actions-'))
    context.after(() => rmSync(directory, { recursive: true, force: true }))
    const bundle = join(directory, 'probe.js')
    await build({
      stdin: {
        contents: `
        import React from 'react';
        import {createRoot} from 'react-dom/client';
        import {I18nextProvider} from 'react-i18next';
        import {createLocalization} from './src/common/localization/engine';
        import {resources} from './src/web/localization/resources';
        import {ToastProvider} from './src/web/components/ui';
        import {OutputFileLink} from './src/web/features/assistant/Files';
        window.calls = []; window.dirty = false;
        createRoot(document.getElementById('root')).render(<I18nextProvider i18n={createLocalization('zh', resources)}>
          <ToastProvider><OutputFileLink mode="${mode}" project="project" projectPath="sessions/session/results/paper.md" absolutePath="/project/sessions/session/results/paper.md" sessionId="session" path="results/paper.md" onOpen={() => window.calls.push(['open'])}>paper.md</OutputFileLink></ToastProvider>
        </I18nextProvider>);
      `,
        resolveDir: DESKTOP,
        loader: 'tsx',
      },
      plugins: [
        {
          name: 'output-boundaries',
          setup(builder) {
            const modules: Record<string, string> = {
              '../../store': `import {useState} from 'react'; export const useApp = () => {
              const [project, setProject] = useState('project'); window.changeProject = setProject;
              return {state: {homeSelectedProjectId:project}, act: {
            addAiContextRef: value => window.calls.push(['reference', value]),
            confirmResourceDelete: value => window.calls.push(['delete', value]),
            importResourceFiles: (...args) => window.calls.push(['import', ...args]),
            relocateProjectExplorerNode: async (...args) => {window.calls.push(['relocate', ...args]); return true;}
          }};};`,
              '../project/api': `export const mutateProjectNode = async (...args) => {window.calls.push(['rename', ...args]); return {ok:true,node:{path:'sessions/session/results/renamed.md',name:'renamed.md',kind:'file'}};};`,
              '../workbench/workspace': `export const documentWorkspaces = {forProject: () => ({hasDirtyProjectPath: () => window.dirty})};`,
              '../../api': `export const getSessionFiles = async () => ({root:'/project/sessions/session',items:[{name:'paper.md',dir:false}]}); export const appsForFile = async () => []; export const downloadSessionFile = async () => null; export const openPathWith = async () => ({ok:true}); export const revealSystemPath = async () => ({ok:true});`,
            }
            builder.onResolve(
              { filter: /^(\.\.\/\.\.\/(store|api)|\.\.\/(project\/api|workbench\/workspace))$/ },
              (args) => ({ path: args.path, namespace: 'boundary' })
            )
            builder.onLoad({ filter: /.*/, namespace: 'boundary' }, (args) => ({
              contents: modules[args.path],
              loader: 'js',
              resolveDir: DESKTOP,
            }))
          },
        },
      ],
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
    await page.route(`${ORIGIN}/`, (route) =>
      route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' })
    )
    await page.goto(ORIGIN)
    await page.addScriptTag({ path: bundle })
    const menu = async (): Promise<void> => {
      if (mode === 'actions') await page.getByTestId('session-file-actions').click()
      else await page.getByText('paper.md', { exact: true }).click({ button: 'right' })
    }
    if (mode === 'actions') {
      await page.getByTestId('session-file-actions').focus()
      await page.keyboard.press('Enter')
      await expect(page.getByTestId('session-file-link-menu')).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(page.getByTestId('session-file-actions')).toBeFocused()
    }
    await menu()
    await page.getByTestId('output-file-reference').click()
    await menu()
    await page.getByTestId('output-file-import').click()
    await menu()
    await page.getByTestId('output-file-delete').click()
    await menu()
    await page.getByTestId('output-file-rename').click()
    await page.getByRole('textbox').fill('renamed')
    await page.getByTestId('output-file-rename-confirm').click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    const calls = await page.evaluate(() => (window as unknown as { calls: unknown[] }).calls)
    assert.deepEqual(calls, [
      [
        'reference',
        {
          kind: 'file',
          sourceId: 'sessions/session/results/paper.md',
          projectId: 'project',
          label: 'paper.md',
        },
      ],
      ['import', 'copy', ['/project/sessions/session/results/paper.md']],
      ['delete', { path: 'sessions/session/results/paper.md', name: 'paper.md', kind: 'file' }],
      [
        'rename',
        'project',
        'rename',
        { path: 'sessions/session/results/paper.md', name: 'renamed.md' },
      ],
      [
        'relocate',
        'sessions/session/results/paper.md',
        'sessions/session/results/renamed.md',
        'renamed.md',
      ],
    ])
    await page.evaluate(() => {
      ;(window as unknown as { dirty: boolean }).dirty = true
    })
    await menu()
    await page.getByTestId('output-file-rename').click()
    await page.getByRole('textbox').fill('blocked')
    await page.getByTestId('output-file-rename-confirm').click()
    await expect(page.getByRole('dialog')).toHaveCount(1)
    assert.equal(
      await page.evaluate(() => (window as unknown as { calls: unknown[] }).calls.length),
      calls.length
    )
    await page.evaluate(() => {
      ;(window as unknown as { changeProject: (project: string) => void }).changeProject('other')
    })
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await menu()
    for (const action of ['reference', 'import', 'rename', 'delete']) {
      await expect(page.getByTestId(`output-file-${action}`)).toBeDisabled()
    }
    await expect(page.getByTestId('session-file-link-open')).not.toBeDisabled()
  })
}

test('conversation directory links focus project explorer when present, support context menu actions, and fall back to published read-only snapshot when moved', async (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'directory-link-actions-'))
  context.after(() => rmSync(directory, { recursive: true, force: true }))
  const bundle = join(directory, 'probe.js')
  await build({
    stdin: {
      contents: `
        import React from 'react';
        import {createRoot} from 'react-dom/client';
        import {I18nextProvider} from 'react-i18next';
        import {createLocalization} from './src/common/localization/engine';
        import {resources} from './src/web/localization/resources';
        import {ToastProvider} from './src/web/components/ui';
        import {AnnotatedAnswer} from './src/web/features/assistant/Annotations';
        window.calls = [];
        window.scholarseed = {
          platform: 'darwin',
          getApiBase: () => '',
          addAuthorizedRoot: async (scope, root) => { window.calls.push(['authorize', scope, root]); return true; },
          writeClipboard: async (value) => { window.calls.push(['clipboard', value]); return { ok: true }; },
        };
        createRoot(document.getElementById('root')).render(
          <I18nextProvider i18n={createLocalization('zh', resources)}>
            <ToastProvider>
              <AnnotatedAnswer
                citationEnabled={false}
                selectionEnabled={false}
                loadRemoteImage={false}
                text={"- 安装包：[plugin.zip](output/session（64）/image-annotation-check-0.1.1.zip)\\n- 可编辑源码：[image-annotation-check](output/session（64）/image-annotation-check)"}
              />
            </ToastProvider>
          </I18nextProvider>
        );
      `,
      resolveDir: DESKTOP,
      loader: 'tsx',
    },
    plugins: [
      {
        name: 'directory-link-boundaries',
        setup(builder) {
          const modules: Record<string, string> = {
            '../../store': `
              import {useState} from 'react';
              const thread = {
                sessionId: 'session-1',
                projectPath: '/project',
                workdir: '/project',
                conversation: [],
              };
              export const activeThread = () => thread;
              export const useApp = () => {
                const [state, setState] = useState({
                  projects: [{id: 'project-1', name: 'TestHub', path: '/project'}],
                  homeSelectedProjectId: 'project-1',
                  tabs: [],
                  activeTab: '',
                  mainView: 'resource',
                  workbenchLayout: {open: false, full: false, swapped: false, taskTab: false, conversationFull: false},
                  aiPanel: {annotations: [], refs: [], submittedRefIds: [], answerAnnotationFocus: null, cover: false},
                  resource: {tree: [], expanded: {}},
                });
                window.latestState = state;
                return {
                  state,
                  set: (patch) => setState((current) => ({...current, ...(typeof patch === 'function' ? patch(current) : patch)})),
                  act: {
                    openFilePreview: (target) => window.calls.push(['preview', target]),
                    openResourceFile: (...args) => window.calls.push(['resource', ...args]),
                    openLiteratureItem: async (...args) => window.calls.push(['literature', ...args]),
                    createAnswerAnnotation: async () => ({ok: false}),
                    clearAnswerAnnotationFocus: () => {},
                    reloadResourceTree: async () => {},
                    selectResourceFile: () => {},
                    noticeResource: () => {},
                  },
                };
              };
            `,
            '../workbench/workspace': `
              export const useWorkspaceController = () => ({});
              export const documentWorkspaces = {
                forProject: (projectId) => ({
                  openPageTab: (tabId) => { window.calls.push(['openPageTab', projectId, tabId]); return true; },
                }),
              };
            `,
            '../../api': `
              export const sessionFileRawUrl = (s, p) => '/raw/' + s + '/' + p;
              export const appsForFile = async () => [];
              export const downloadSessionFile = async () => null;
              export const getSessionFiles = async () => null;
              export const openPathWith = async () => ({ok: true});
              export const openSystemPath = async (p) => { window.calls.push(['openSystemPath', p]); return {ok: true}; };
              export const revealSystemPath = async (p) => { window.calls.push(['revealSystemPath', p]); return {ok: true}; };
            `,
          }
          builder.onResolve(
            { filter: /^(\.\.\/\.\.\/(store|api)|\.\.\/workbench\/workspace)$/ },
            (args) => ({ path: args.path, namespace: 'dir-link-boundary' })
          )
          builder.onLoad({ filter: /.*/, namespace: 'dir-link-boundary' }, (args) => ({
            contents: modules[args.path],
            loader: 'js',
            resolveDir: DESKTOP,
          }))
        },
      },
    ],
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
  let linkState: 'directory' | 'missing' = 'directory'
  const snapshot = {
    artifact_id: 'dir-snap-1',
    publication_id: 'dir-snap-1',
    kind: 'directory',
    path: 'output/session（64）/image-annotation-check',
    absolute_path: '/project/output/session（64）/image-annotation-check',
    name: 'image-annotation-check',
    title: 'image-annotation-check',
    status: 'available',
  }
  await page.route(`${ORIGIN}/**`, async (route) => {
    const url = new URL(route.request().url())
    if (url.pathname === '/api/serve/sessions/session-1/files/chat-link') {
      const targetPath = url.searchParams.get('path') ?? ''
      if (targetPath.endsWith('.zip')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            path: targetPath,
            kind: 'file',
            root: '/project',
            directory_artifact: null,
          }),
        })
        return
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(
          linkState === 'directory'
            ? {
                path: targetPath,
                kind: 'directory',
                root: '/project',
                directory_artifact: snapshot,
              }
            : { path: targetPath, kind: 'missing', root: null, directory_artifact: snapshot }
        ),
      })
      return
    }
    if (url.pathname === '/api/serve/sessions/session-1/artifacts/dir-snap-1/entries') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          artifact_id: 'dir-snap-1',
          kind: 'directory',
          sha256: 'sha-dir',
          version: 1,
          total_size: 42,
          entries: [
            {
              path: 'SKILL.md',
              kind: 'file',
              sha256: 'sha-skill',
              size: 42,
              media_type: 'text/markdown',
            },
          ],
        }),
      })
      return
    }
    await route.fulfill({
      status: 200,
      contentType: 'text/html; charset=utf-8',
      body: '<!doctype html><div id="root"></div>',
    })
  })
  await page.goto(ORIGIN)
  await page.addScriptTag({ path: bundle })

  const dirLink = page.getByRole('button', { name: 'image-annotation-check', exact: true })
  await expect(dirLink).toBeVisible()

  await dirLink.click({ button: 'right' })
  await expect(page.getByTestId('session-file-link-save-as')).toHaveCount(0)
  await expect(page.getByTestId('session-file-link-reveal')).toBeVisible()
  await page.getByTestId('session-file-link-reveal').click()

  await dirLink.click()
  await expect
    .poll(() =>
      page.evaluate(() => ({
        calls: (window as unknown as { calls: unknown[] }).calls,
        state: (window as unknown as { latestState: Record<string, unknown> }).latestState,
      }))
    )
    .toMatchObject({
      calls: [
        ['authorize', 'session', '/project'],
        ['authorize', 'session', '/project'],
        ['revealSystemPath', '/project/output/session（64）/image-annotation-check'],
        ['authorize', 'session', '/project'],
        ['openPageTab', 'project-1', 'explorer:project-1'],
      ],
      state: {
        activeTab: 'explorer:project-1',
        workbenchLayout: { open: true },
        tabs: [
          {
            id: 'explorer:project-1',
            kind: 'explorer',
            explorerDirectory: { path: 'output/session（64）/image-annotation-check' },
          },
        ],
      },
    })

  linkState = 'missing'
  await dirLink.click()
  const alert = page.getByTestId('artifact-directory-source-missing')
  await expect(alert).toBeVisible()
  await expect(alert).toContainText('image-annotation-check')
  const snapshotMember = page.getByRole('button', { name: 'SKILL.md' })
  await expect(snapshotMember).toBeVisible()
  await snapshotMember.click()

  const zipLink = page.getByRole('button', { name: 'plugin.zip', exact: true })
  await zipLink.click()
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as unknown as { calls: unknown[][] }).calls.filter((call) => call[0] === 'preview')
      )
    )
    .toEqual([
      [
        'preview',
        {
          sessionId: 'session-1',
          artifactId: 'dir-snap-1',
          memberPath: 'SKILL.md',
          path: 'SKILL.md',
          title: 'SKILL.md',
          revisionId: 'sha-skill',
          mediaType: 'text/markdown',
          size: 42,
        },
      ],
      [
        'preview',
        {
          sessionId: 'session-1',
          path: 'output/session（64）/image-annotation-check-0.1.1.zip',
        },
      ],
    ])
})
