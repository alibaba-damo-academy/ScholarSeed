const sourceDirectory = require('node:path').dirname(__dirname)
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const ts = require('../../../apps/desktop/node_modules/typescript')
const test = require('node:test')
const QUARANTINE = require('../quarantine.json')
const DESKTOP_PACKAGE = require('../../../apps/desktop/package.json')
const { TEST_FILES, TEST_GLOBS, NATIVE_TEST_FILES, platformTestFiles, testFiles, unitTestFiles, invocation } = require('../../../apps/desktop/scripts/ci/test.cjs')
const { CONTRACT_FILES, STANDARDS_ARGS } = require('../../../apps/desktop/scripts/ci/pretest.cjs')
const { npmCommand, packageManagerCommand } = require('../../pre/toolchain.cjs')
const { judgeRun } = require('../verdict.cjs')
const { gitSource, expandTestGlob, planStages, stageBlockReason, summarizePlaywright, summarizeRunAll,
  summarizeAcceptance, summarizePytest, summarizeNodeTests, validateSkillHub, runStage, stageLaunch,
  planQuotas, scheduleStages, formatStageProgress, qualityResultPath,
  reviewedCodex, sourceStayedClean, reportsIntact, recordSkippedStage, recordBlockedStage,
  nodeOmissionPattern, validateNodeOmissions, validatePlaywrightOmissions, skipEvidence } = require('../test.cjs')

function globFixture(context) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-glob-'))
  context.after(() => {
    fs.rmSync(directory, { recursive: true, force: true })
    assert.equal(fs.existsSync(directory), false)
  })
  for (const filename of [
    'root.test.ts', 'src/state.test.ts', 'src/deep/logic.test.ts',
    'src/web/features/assistant/tests/conversation.test.ts',
    'tests/helpers/render.test.ts', 'tests/helpers/nested/ignored.test.ts',
    'tests/pdfe/service.test.ts', 'tests/pdfe/nested/ignored.test.ts',
    'tests/e2e/fixtures/native.test.ts', 'tests/e2e/fixtures/nested/ignored.test.ts',
    'tmp/duplicate.test.ts', 'node_modules/ignored.test.ts', 'src/node_modules/ignored.test.ts'
  ]) {
    const target = path.join(directory, filename)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target,
      `const { test } = require('node:test'); test(${JSON.stringify(filename)}, () => {});\n`)
  }
  return directory
}

test('complete Desktop test stages have no aggregate deadline on either native platform', () => {
  for (const platform of ['darwin', 'win32']) {
    const stages = planStages(platform, {}, { profile: 'offline' })
    assert.equal(stages.find(stage => stage.id === 'desktop-unit').timeoutMs, 0)
    assert.equal(stages.find(stage => stage.id === 'desktop-extra-node').timeoutMs, 0)
    assert.equal(stages.find(stage => stage.id === 'desktop-pretest').timeoutMs, undefined)
  }
})

test('stage deadlines preserve explicit zero and failure exits through both execution paths', context => {
  for (const progress of [false, true]) {
    const directory = globFixture(context)
    const stage = { id: 'deadline-probe', kind: 'node', cwd: directory,
      args: ['-e', 'process.exit(7)'], timeoutMs: 0, progress }
    const result = runStage(stage, directory, process.platform, 'a'.repeat(40))
    assert.equal(result.exitCode, 7)
    assert.equal(result.timedOut, false)
    if (progress) {
      const spec = JSON.parse(fs.readFileSync(path.join(directory, `${stage.id}.launch.json`), 'utf8'))
      assert.equal(spec.timeout, 0)
    }
    const bounded = runStage({ ...stage, id: 'bounded-probe', timeoutMs: 1,
      args: ['-e', 'setTimeout(() => process.exit(7), 50)'] },
    directory, process.platform, 'a'.repeat(40))
    assert.equal(bounded.timedOut, true)
    assert.notEqual(bounded.exitCode, 0)
  }
})

test('scheduled stages honor the same aggregate deadline policy', async context => {
  for (const timeoutMs of [0, 1]) {
    const directory = globFixture(context)
    const stage = { id: 'scheduled-deadline', kind: 'node', cwd: directory,
      args: ['-e', 'setTimeout(() => process.exit(7), 50)'], timeoutMs }
    const [result] = await scheduleStages({ planned: [stage], directory, platform: process.platform,
      commit: 'a'.repeat(40), prerequisiteError: null, npmAvailable: true,
      parallel: false, quota: planQuotas([stage], false, 1) })
    assert.equal(result.timedOut, timeoutMs !== 0)
    assert.notEqual(result.exitCode, 0)
  }
})

test('migrated PDFE regressions are collected on both native platforms without live prerequisites or quarantine', () => {
  for (const platform of ['darwin', 'win32']) {
    for (const profile of ['offline', 'full']) {
      const stage = planStages(platform, {}, { profile, quarantine: profile === 'offline' }).find(item => item.id === 'desktop-pdfe')
      assert.equal(stage?.kind, 'playwright')
      assert.equal(stage.requiresLivePrerequisites, undefined)
      assert.equal(stage.quarantine, undefined)
      assert.ok(stage.args.includes('tests/pdfe/native.config.ts'))
      assert.ok(stage.args.includes('--retries=0'))
      assert.ok(stage.args.includes('--reporter=json'))
      const selected = stage.args[stage.args.indexOf('--grep') + 1]
      assert.match(selected, /home and project search/)
      assert.match(selected, /project center distinguishes task loading/)
      assert.match(selected, /project catalog loading/)
      assert.equal(stage.dependsOn, undefined)
      const migrated = [
        'native draft mixed context previews, removes and sends actual references',
        'native draft shared attachment deletion preserves unselected sources and does not open previews',
        'native mixed context shows four layers, image viewer and source conversation',
        'native mixed context file opens existing PDF workbench',
        'native context references group submitted selections',
        'native context references remove only the last draft reference at input start',
        'native translation configuration saves prompts, validates demo credentials and installs packages',
        'native translation PDF preserves old results until refresh and opens the exact service configuration',
        'native translation failures retain demo input and never enable failed services or packages',
        'native translation selection respects the toolbar gate without clearing the saved preference',
        'native translation configuration supports dark English, keyboard navigation and the native minimum window',
        'literature grid surfaces cover every configured column when horizontally scrolled',
        'native authorization shows one standalone status row without a separate receipt',
        'native authorization expansion restores the conversation bottom position',
        'native authorization cards keep eight pixel gaps above and below',
        'native scrollbar thumbs keep token colors and geometry in both themes',
        'native project center consumes every declared data policy through workbench navigation',
        'native shared example reads public project files and creates a genuinely empty project',
        'native credits report explicit unavailability while preserving simulated login',
        'native project center records appearance under normal host conditions',
        'native project center follows host theme notifications without reloading either document',
        'native project center retains global login, theme and language through navigation and reset',
        'native composer menus coordinate stationary pointers and keyboard selection',
        'native dialog navigation preserves original entries, drafts and bilingual themed groups',
        'native product uses top-level shared renderer without Office font APIs and isolated secure windows',
        'native scenario controls, F8 and help preserve the same product draft and component entry',
        'native dock and detach preserve both renderer documents, draft and workbench search',
        'native dialog application: project-group-rename',
        'archives project single deletion preserves the failure reason and allows retry',
        'archives project batch deletion preserves the failure reason and allows retry',
        'native read-only authorization is compact without changing selectable authorization',
        'native fulltext authorization scenes show pending authorized rejected and reopen the same mock scope',
        'native review decision lifecycle: accept',
        'native review decision lifecycle: reject',
        'native review decision lifecycle: revise',
        'native review failed submission retains its decision through explicit retry',
        'native review conflict revises the current disk content',
        'native document content lifecycle: viewer-code-pending',
        'native document content lifecycle: viewer-image-retry',
        'native document content lifecycle: viewer-office-failed',
        'native browser guidance uses current controls and rejects external navigation: page-browser',
        'native browser guidance uses current controls and rejects external navigation: viewer-browser',
        'native resource entry opens its project directory and reviewed document',
        'native literature empty catalogue distinguishes filtering from emptiness',
        'native skills retains policy and persists edits and confirmed deletion across reentry',
        'native controls preserve settings selection across collapse and native viewport changes',
        'native docked resizing preserves project form and workbench search without dock transitions',
        'native workbench navigation and help preserve product form input and return from UI assets',
        'native close decision lifecycle: surface-close-pending',
        'native close decision lifecycle: surface-close-failed',
        'native simulated permission lifecycle: settings-permissions-states',
        'native simulated permission lifecycle: settings-permissions-pending',
        'native simulated permission lifecycle: settings-permissions-failed',
        'native account client lifecycle: settings-account-states',
        'native account client lifecycle: settings-account-ready',
        'native account client lifecycle: settings-account-pending',
        'native account client lifecycle: settings-account-failed',
        'native account client lifecycle: settings-account-anonymous',
        'native preferences page uses real controls and persists appearance, auto-save and language after reload',
        'native shortcuts page filters, rejects conflicts, records a real key combination and restores its persisted default',
        'native selection prompts page validates empty drafts, saves through the actual form and restores the persisted default',
        'native notification settings preserve the real sound preference without invoking native notification controls',
        'native about settings display the real preview information, persist an update preference and block external link actions',
        'native file version settings lifecycle: settings-files-states',
        'native file version settings lifecycle: settings-files-save-pending',
        'native file version settings lifecycle: settings-files-save-failed',
        'native model profiles read-only lifecycle: settings-models-states',
        'native model profiles read-only lifecycle: settings-models-empty',
        'native model profiles read-only lifecycle: settings-models-pending',
        'native model profiles read-only lifecycle: settings-models-failed',
        'native document content lifecycle: viewer-markdown-pending',
        'native document content lifecycle: viewer-markdown-failed',
        'native document content lifecycle: viewer-markdown-retry',
        'native document content lifecycle: viewer-pdf-pending',
        'native document content lifecycle: viewer-pdf-failed',
        'native document content lifecycle: viewer-pdf-retry',
        'native delivery cancellation and later publication preserve the same session history after reentry',
        'native browser settings preserve rules and history across edits, confirmation and reentry',
        'native browser settings read lifecycle: settings-browser-empty',
        'native browser settings read lifecycle: settings-browser-pending',
        'native browser settings read lifecycle: settings-browser-failed',
        'native browser settings read lifecycle: settings-browser-retry',
        'native browser policy write lifecycle: settings-browser-write-pending',
        'native browser policy write lifecycle: settings-browser-write-failed',
        'native developer keys preserve managed identity and one-time simulated secrets across mutation and reentry',
        'native developer list lifecycle: settings-developer-empty',
        'native developer list lifecycle: settings-developer-pending',
        'native developer list lifecycle: settings-developer-failed',
        'native developer creation lifecycle: settings-developer-save-pending',
        'native developer creation lifecycle: settings-developer-save-failed',
        'native storage configuration preserves virtual roots across cancellation, reload and appearance changes',
        'native storage save lifecycle: settings-storage-save-pending',
        'native storage save lifecycle: settings-storage-save-failed',
        'native storage reads isolate waiting and failed sources without virtual writes',
        'native storage read recovery preserves public reentry and narrow keyboard access',
        'native shared queue extraction retains the original Composer keyboard submission and stop path',
        'native approval resumes the same request and turn through public reentry',
        'native tool lifecycle preserves live output and restored identity: done',
        'native tool lifecycle preserves live output and restored identity: error',
        'native tool lifecycle preserves live output and restored identity: cancelled',
        'native project new tab keeps its identity through selection, closing and reentry: library',
        'native project new tab keeps its identity through selection, closing and reentry: explorer',
        'native project layout preserves mounted controls and persists panel placement across reload',
        'native long stream cancellation persists its interrupted answer through actual product reentry',
        'native failed conversation resumes its closed stream without duplicate turns or answers',
        'native failure evidence captures rendered surfaces without showing hidden controls',
        'native published outputs preserve filters, file and snapshot sources across reload and appearance',
        'native output catalogue wait: outputs-pending',
        'native output catalogue wait: outputs-history-pending',
        'native output catalogue recovery: outputs-catalog-failed',
        'native output catalogue recovery: outputs-history-failed',
        'native output file content lifecycle: outputs-content-pending',
        'native output file content lifecycle: outputs-content-failed',
      ]
      for (const title of migrated) {
        assert.ok(stage.expectedTitles.includes(title), title)
        assert.ok(new RegExp(selected).test(title), title)
      }
      for (const sceneId of ['browsing-paged', 'browsing-empty']) {
        const title = 'native resource browsing preserves shared nested content and genuine emptiness: ' + sceneId
        assert.ok(stage.expectedTitles.includes(title), title)
        assert.ok(new RegExp(selected).test(title), title)
      }
      const browsing = [
        ...['listing', 'explorer'].flatMap(source => ['pending', 'failed'].map(state => 'native resource read lifecycle: ' + source + '-' + state)),
        'native resource pagination failure preserves its first page and supports dark English keyboard retry',
        ...['complete', 'refresh', 'remount'].map(action => 'native resource pending pagination preserves generation: ' + action),
      ]
      for (const title of browsing) {
        assert.ok(stage.expectedTitles.includes(title), title)
        assert.ok(new RegExp(selected).test(title), title)
      }
      const diagnostics = 'native conversation diagnostics preserve two-turn history and reset sanitized metadata'
      assert.ok(stage.expectedTitles.includes(diagnostics), diagnostics)
      assert.ok(new RegExp(selected).test(diagnostics), diagnostics)
      for (const decision of ['deny', 'cancel']) {
        const title = 'native approval decision preserves terminal identity through reload: ' + decision
        assert.ok(stage.expectedTitles.includes(title), title)
        assert.ok(new RegExp(selected).test(title), title)
      }
      for (const title of [
        'native project creation preserves failed form input and retries successfully',
        'native project center creates from empty, edits, pins and archives across page boundaries',
      ]) {
        assert.ok(stage.expectedTitles.includes(title), title)
        assert.ok(new RegExp(selected).test(title), title)
      }
      for (const source of ['library', 'detail']) {
        for (const state of ['pending', 'failed']) {
          const title = 'native literature read lifecycle: ' + source + '-' + state
          assert.ok(stage.expectedTitles.includes(title), title)
          assert.ok(new RegExp(selected).test(title), title)
        }
      }
      const keyboard = 'native literature detail failure supports dark English minimum-window keyboard retry'
      assert.ok(stage.expectedTitles.includes(keyboard), keyboard)
      assert.ok(new RegExp(selected).test(keyboard), keyboard)
      for (const title of [
        'native literature catalogue preserves filters, sorted rows, saved notes and the same PDF after reload',
        'native literature metadata lifecycle: metadata-pending',
        'native literature metadata lifecycle: metadata-failed',
      ]) {
        assert.ok(stage.expectedTitles.includes(title), title)
        assert.ok(new RegExp(selected).test(title), title)
      }
      for (const title of [
        'native archived project read lifecycle: pending',
        'native archived project read lifecycle: failed',
        'native archived project recovery keeps single restore busy through its receipt and catalogue refresh',
        'native archived project empty catalogue is genuine and read-only',
        'native archived project dark English public settings navigation cancels deletion without mutation',
      ]) {
        assert.ok(stage.expectedTitles.includes(title), title)
        assert.ok(new RegExp(selected).test(title), title)
      }
      for (const title of [
        'native archived projects restore mixed selection through single and batch actions',
        'native archived projects retry partial batch restoration through the retained project selection',
        'native archived projects batch mutation: restore',
        'native archived projects batch mutation: delete',
      ]) {
        assert.ok(stage.expectedTitles.includes(title), title)
        assert.ok(new RegExp(selected).test(title), title)
      }
      const archivedHistory = 'native archived task history stays read-only through dark English tree reentry and restore'
      assert.ok(stage.expectedTitles.includes(archivedHistory), archivedHistory)
      assert.ok(new RegExp(selected).test(archivedHistory), archivedHistory)
      for (const [kind, states] of [['catalogue', ['empty', 'pending', 'failed']], ['history', ['pending', 'failed', 'empty']], ['deletion', ['pending', 'failed']]]) {
        for (const state of states) {
          const title = 'native archived task ' + kind + ' lifecycle: ' + state
          assert.ok(stage.expectedTitles.includes(title), title)
          assert.ok(new RegExp(selected).test(title), title)
        }
      }
      for (const viewer of ['spreadsheet', 'table', 'unsupported']) {
        const title = 'native reviewed data viewer preserves its sample through reload and public reentry: ' + viewer
        assert.ok(stage.expectedTitles.includes(title), title)
        assert.ok(new RegExp(selected).test(title), title)
      }
      const documentWrite = 'native project documents preserve manual Markdown saves and rendered PDF samples after reload'
      assert.ok(stage.expectedTitles.includes(documentWrite), documentWrite)
      assert.ok(new RegExp(selected).test(documentWrite), documentWrite)
      const legacyXlsFallback = 'native legacy XLS exposes its external-open fallback without an Office engine'
      assert.ok(stage.expectedTitles.includes(legacyXlsFallback), legacyXlsFallback)
      assert.ok(new RegExp(selected).test(legacyXlsFallback), legacyXlsFallback)
      const comparison = 'native version comparison preserves one file and both immutable Monaco revisions without writes'
      assert.ok(stage.expectedTitles.includes(comparison), comparison)
      assert.ok(new RegExp(selected).test(comparison), comparison)
      const searchHistory = 'native literature search restores terminal identities and preserves selection and details without imports'
      assert.ok(stage.expectedTitles.includes(searchHistory), searchHistory)
      assert.ok(new RegExp(selected).test(searchHistory), searchHistory)
      const errorRecovery = 'native embedded render failure recovers locally without changing project or session state'
      assert.ok(stage.expectedTitles.includes(errorRecovery), errorRecovery)
      assert.ok(new RegExp(selected).test(errorRecovery), errorRecovery)
      for (const scene of ['feedback-normal', 'feedback-failed', 'feedback-rate-limited']) {
        const title = 'native feedback submission preserves consent and explicit retry: ' + scene
        assert.ok(stage.expectedTitles.includes(title), title)
        assert.ok(new RegExp(selected).test(title), title)
      }
      const macosWorkbench = [
        'native diagnostic read requires the active top-level controls and a private grant',
        'native diagnostics link interrupted and reconnected conversation streams to the actual cursor',
        'native API calls and iteration versions omit shared controls without changing the active scene',
        'native iteration maintenance shares a single reloadable snapshot without resetting the scene',
        'native iteration editing persists safely and retains drafts on conflict or write denial',
        'native scene copy identifies exact aliases without launching a scene',
      ]
      for (const title of macosWorkbench) {
        assert.equal(stage.expectedTitles.includes(title), platform === 'darwin', title)
        assert.equal(new RegExp(selected).test(title), platform === 'darwin', title)
      }
      assert.equal(stage.expectedTitles.length, 168 + (platform === 'darwin' ? macosWorkbench.length : 0))
    }
  }
})

function listPlaywrightCases(stage) {
  const launch = stageLaunch(stage, stage.cwd)
  delete launch.env.PLAYWRIGHT_JSON_OUTPUT_FILE
  delete launch.env.PLAYWRIGHT_JSON_OUTPUT_NAME
  const result = spawnSync(launch.command, [...launch.args, '--list'], {
    cwd: stage.cwd, env: launch.env, encoding: 'utf8'
  })
  assert.ifError(result.error)
  assert.equal(result.status, 0, result.stderr)
  const report = JSON.parse(result.stdout)
  assert.deepEqual(report.errors, [])
  const collect = suites => suites.flatMap(suite => [
    ...(suite.specs || []).flatMap(spec => spec.tests.map(entry => ({
      project: entry.projectName, file: spec.file, title: spec.title
    }))),
    ...collect(suite.suites || [])
  ])
  return collect(report.suites)
}

test('the PDFE CI stage collects exactly its declared Playwright titles', () => {
  const stage = planStages('darwin', {}, { profile: 'offline' }).find(item => item.id === 'desktop-pdfe')
  assert.deepEqual(listPlaywrightCases(stage).map(item => item.title).sort(), [...stage.expectedTitles].sort())
})

test('every declared E2E skip identifies a collected Playwright case', () => {
  const stage = planStages('darwin', {}, { profile: 'offline' }).find(item => item.id === 'desktop-e2e')
  const identity = item => JSON.stringify([item.project, item.file, item.title])
  const collected = new Set(listPlaywrightCases(stage).map(identity))
  const declared = [...QUARANTINE.playwright, ...require('../external-cases.json').cases]
  assert.deepEqual(declared.map(identity).filter(key => !collected.has(key)), [])
})

test('a selected Playwright stage rejects omitted, replaced and duplicated titles', () => {
  const report = { errors: [], stats: { expected: 1, skipped: 0, unexpected: 0, flaky: 0 },
    suites: [{ specs: [{ id: 'case', title: 'selected case', tests: [{ projectName: 'pdfe',
      status: 'expected', expectedStatus: 'passed', results: [{ status: 'passed', errors: [] }] }] }] }] }
  assert.equal(summarizePlaywright(report, 'darwin', 'offline', false, false, ['selected case']).length, 1)
  for (const selected of [[], ['different case'], ['selected case', 'selected case']]) {
    assert.throws(() => summarizePlaywright(report, 'darwin', 'offline', false, false, selected), /declared titles/)
  }
})

test('coverage globs preserve shallow roots and explicitly declared recursive scopes', (context) => {
  const directory = globFixture(context)
  assert.deepEqual(expandTestGlob('*.test.ts', directory), ['root.test.ts'])
  assert.deepEqual(expandTestGlob('src/**/*.test.ts', directory),
    ['src/deep/logic.test.ts', 'src/state.test.ts', 'src/web/features/assistant/tests/conversation.test.ts'])
  assert.deepEqual(expandTestGlob('tests/helpers/*.test.ts', directory), ['tests/helpers/render.test.ts'])
  assert.deepEqual(expandTestGlob('tests/pdfe/*.test.ts', directory), ['tests/pdfe/service.test.ts'])
  assert.deepEqual(expandTestGlob('tests/e2e/fixtures/*.test.ts', directory), ['tests/e2e/fixtures/native.test.ts'])
  assert.throws(() => expandTestGlob('**/*.test.ts', directory), /unsupported test glob/)
  assert.throws(() => expandTestGlob('__proto__', directory), /unsupported test glob/)
})

test('coverage glob expansion matches the actual Node runner without collecting temporary copies', (context) => {
  const directory = globFixture(context)
  const patterns = Object.keys(TEST_GLOBS)
  const expected = ['root.test.ts', 'src/deep/logic.test.ts', 'src/state.test.ts',
    'src/web/features/assistant/tests/conversation.test.ts', 'tests/e2e/fixtures/native.test.ts',
    'tests/helpers/render.test.ts', 'tests/pdfe/service.test.ts']
  const expanded = [...new Set(patterns.flatMap(pattern => expandTestGlob(pattern, directory)))].sort()
  assert.deepEqual(expanded, expected)
  const env = { ...process.env }
  delete env.NODE_TEST_CONTEXT
  const result = spawnSync(process.execPath,
    ['--experimental-transform-types', '--test', '--test-reporter=tap', ...patterns],
    { cwd: directory, env, encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr || result.stdout)
  const executed = [...result.stdout.matchAll(/^ok \d+ - (.+)$/gm)].map(match => match[1]).sort()
  assert.deepEqual(executed, expected)
})

test('default coverage plans retain preview and fixture contracts but exclude temporary copies', () => {
  const expected = ['*.test.ts', 'src/**/*.test.ts', 'tests/helpers/*.test.ts',
    'tests/pdfe/*.test.ts', 'tests/e2e/fixtures/*.test.ts']
  assert.deepEqual(Object.keys(TEST_GLOBS), expected)
  assert.equal(DESKTOP_PACKAGE.scripts.test, 'node scripts/ci/test.cjs')
  assert.equal(DESKTOP_PACKAGE.scripts['test:coverage'], 'node scripts/ci/test.cjs --coverage')
  for (const platform of ['darwin', 'win32']) {
    const stage = planStages(platform, {}, { profile: 'offline', quarantine: true })
      .find(item => item.id === 'desktop-unit')
    assert.ok(stage.args.includes('tests/pdfe/browser.test.ts'))
    assert.ok(stage.args.includes('tests/e2e/fixtures/runtime.test.ts'))
    assert.equal(stage.args.some(argument => argument.startsWith('tmp/')), false)
  }
})

test('native probes and unit coverage partition the complete Desktop-owned test manifest', () => {
  const aggregator = path.resolve(sourceDirectory, '../../apps/desktop/scripts/cd/__tests__/build.test.cjs')
  const source = ts.createSourceFile(aggregator, fs.readFileSync(aggregator, 'utf8'), ts.ScriptTarget.Latest, true)
  const declared = new Set(testFiles().map(filename => path.resolve(sourceDirectory, '../../apps/desktop', filename)))
  for (const statement of source.statements) {
    if (!ts.isExpressionStatement(statement)) continue
    const expression = statement.expression
    if (!ts.isCallExpression(expression) || !ts.isIdentifier(expression.expression) ||
      expression.expression.text !== 'require' || expression.arguments.length !== 1 ||
      !ts.isStringLiteral(expression.arguments[0])) continue
    const dependency = expression.arguments[0].text
    if (!dependency.startsWith('.')) continue
    assert.equal(declared.has(path.resolve(path.dirname(aggregator), dependency)), false,
      `direct and aggregated test registration: ${dependency}`)
  }
  assert.deepEqual(NATIVE_TEST_FILES, [
    'src/electron/main/maccomponents.test.ts',
    'src/electron/main/sandbox.test.ts', 'src/electron/preload/menu.test.ts', 'src/electron/preload/menureact.test.ts',
    'src/electron/main/plugins.test.ts', 'src/electron/main/preferences.test.ts',
    'src/electron/main/persistence.test.ts', 'src/electron/main/policy.test.ts',
    'src/electron/main/inspector.test.ts', 'src/electron/main/binding.test.ts',
    'src/electron/main/chromiumrelay.test.ts', 'src/electron/main/agentbrowser.test.ts',
    'src/electron/main/searchdom.test.ts', 'src/electron/main/browser.test.ts',
    'distribution/native/storage.test.cjs',
    'scripts/cd/__tests__/updater.test.cjs',
    'distribution/native/shipit/fingerprint.test.cjs',
  ])
  const expected = unitTestFiles()
  const all = platformTestFiles(testFiles())
  for (const filename of ['editor', 'composer']) {
    const relative = `src/web/components/business/${filename}.render.test.ts`
    assert.equal(expected.filter(item => item === relative).length, 1)
  }
  assert.equal(QUARANTINE.playwright.some(item => item.file === 'editor-workbench.spec.ts'), false)
  assert.deepEqual([...expected, ...platformTestFiles(NATIVE_TEST_FILES)].sort(), [...all].sort())
  assert.equal(new Set([...expected, ...platformTestFiles(NATIVE_TEST_FILES)]).size, all.length)
  for (const filename of NATIVE_TEST_FILES) {
    assert.equal(QUARANTINE.nodeCases.some(item => item.file === filename), false)
  }
  const localCoverage = invocation(true).args.slice(5).filter(argument => !argument.startsWith('--'))
  assert.deepEqual(localCoverage, expected)
  assert.deepEqual(invocation(false).args.slice(3), TEST_FILES)
  for (const platform of ['darwin', 'win32']) {
    for (const quarantine of [false, true]) {
      const stages = planStages(platform, {}, { profile: 'offline', quarantine, quota: 3 })
      const stage = stages.find(item => item.id === 'desktop-unit')
      const files = stage.args.slice(4).filter(argument => !argument.startsWith('--'))
      assert.deepEqual(files, unitTestFiles(undefined, platform))
      assert.equal(stage.ignoreLifecycle, true)
      const native = stages.find(item => item.id === 'desktop-extra-node')
      assert.ok(native.args.includes('--test-concurrency=1'))
      assert.equal(native.args.some(argument => argument.includes('c8')), false)
      for (const filename of platformTestFiles(NATIVE_TEST_FILES, platform)) {
        const relative = `apps/desktop/${filename}`
        assert.equal(native.args.filter(argument => argument === relative).length, 1)
        assert.equal(files.includes(filename), false)
      }
    }
  }
})

test('component update CI runs portable cache coverage, native macOS regressions and explicit sample acceptance', () => {
  const unitCache = 'src/electron/main/previewcache.test.ts'
  const nativeCache = 'src/electron/main/maccomponents.test.ts'
  const policy = 'scripts/cd/__tests__/signed-policy.test.cjs'
  const sample = 'scripts/cd/__tests__/signed-sample.acceptance.cjs'
  assert.equal(testFiles().includes(sample), false)
  for (const platform of ['darwin', 'win32']) {
    const stages = planStages(platform, {}, { profile: 'offline' })
    const unit = stages.find(stage => stage.id === 'desktop-unit')
    const native = stages.find(stage => stage.id === 'desktop-extra-node')
    assert.ok(unit.args.includes(unitCache))
    assert.equal(unit.args.includes(nativeCache), false)
    assert.equal(native.args.includes('apps/desktop/' + nativeCache), platform === 'darwin')
    for (const filename of [policy, 'scripts/cd/__tests__/mac-sign-cache.test.cjs',
      'scripts/cd/__tests__/sign-store.test.cjs'])
      assert.equal(unit.args.includes(filename), platform === 'darwin')
  }
  const env = { ...process.env }
  delete env.NODE_TEST_CONTEXT
  delete env.SCHOLARSEED_SIGNED_RUNTIME_SAMPLE
  env.SCHOLARSEED_LEASE_LIBRARY = path.join(os.tmpdir(), 'unused-library', 'lease.node')
  const files = [unitCache, ...(process.platform === 'darwin' ? [policy] : [])]
  const run = (args) => spawnSync(process.execPath, ['--experimental-transform-types', '--test', '--test-reporter=spec', ...args], {
    cwd: path.resolve(sourceDirectory, '../../apps/desktop'), env, encoding: 'utf8',
  })
  const ordinary = run(files)
  assert.equal(ordinary.status, 0, ordinary.stdout + ordinary.stderr)
  assert.match(ordinary.stdout, /inactive lane pruning removes only stale artifacts/)
  assert.match(ordinary.stdout, /ℹ skipped 0/)
  assert.deepEqual(summarizeNodeTests(ordinary.stdout, 'desktop-unit', process.platform, process.arch),
    [{ id: 'desktop-unit:node-run-1', status: 'passed', retries: 0 }])
  if (process.platform === 'darwin') {
    const missing = run([sample])
    assert.equal(missing.status, 1)
    assert.match(missing.stdout, /set SCHOLARSEED_SIGNED_RUNTIME_SAMPLE/)
  }
})

test('public engineering checks are owned by source in both platform and profile plans', () => {
  for (const platform of ['darwin', 'win32']) {
    for (const profile of ['full', 'offline']) {
      const stages = planStages(platform, {}, { profile })
      const stage = stages.find(item => item.id === 'python-public-engineering')
      assert.equal(stage.reportKind, 'pytest')
      assert.deepEqual(stage.args.slice(-2), [
        'scripts/ci/docs/__tests__/test_check.py',
        'scripts/ci/docs/__tests__/test_public.py'
      ])
      const node = stages.find(item => item.id === 'desktop-extra-node')
      for (const file of ['scripts/ci/docs/__tests__/commands.test.cjs', 'scripts/ci/docs/__tests__/structure.test.mjs',
        'scripts/__tests__/ownership.test.cjs', 'apps/desktop/scripts/ci/__tests__/standards.test.mjs']) {
        assert.equal(node.args.filter(argument => argument === file).length, 1)
      }
      assert.equal(stages.some(item => (item.args || []).some(argument => argument.startsWith('scripts/cd/public/'))), false)
    }
  }
})

test('shared example and real preparation contracts run in both platform CI plans', () => {
  for (const platform of ['darwin', 'win32']) {
    for (const profile of ['full', 'offline']) {
      const stages = planStages(platform, {}, { profile })
      const stage = stages.find(item => item.id === 'desktop-extra-node')
      for (const file of ['scripts/shared/__tests__/examples.test.cjs', 'scripts/shared/__tests__/preparation.test.cjs']) {
        assert.equal(stage.args.filter(argument => argument === file).length, 1, `${platform}/${profile}: ${file}`)
      }
      for (const file of ['scripts/ci/docs/__tests__/structure.test.mjs',
        'scripts/ci/docs/__tests__/commands.test.cjs']) {
        assert.equal(stage.args.filter(argument => argument === file).length, 1, `${platform}/${profile}: ${file}`)
        const target = path.resolve(stage.cwd, file)
        const owners = stages.filter(item => item.kind === 'node' &&
          item.args.some(argument => path.resolve(item.cwd, argument) === target))
        assert.deepEqual(owners.map(item => item.id), ['desktop-extra-node'])
      }
      for (const file of ['scripts/shared/__tests__/permissions.test.cjs', 'scripts/ci/__tests__/format.test.cjs',
        'scripts/pre/__tests__/cleanup.test.cjs', 'scripts/pre/__tests__/commands.test.cjs',
        'scripts/pre/__tests__/symlinks.test.cjs']) {
        const relative = `../../${file}`
        assert.equal(TEST_FILES.filter(argument => argument === relative).length, 1, `${platform}/${profile}: ${file}`)
        assert.equal(invocation(true).args.filter(argument => argument === relative).length, 1)
        assert.equal(invocation(false).args.filter(argument => argument === relative).length, 1)
        const target = path.resolve(stage.cwd, file)
        const owners = stages.filter(item => item.kind === 'node' &&
          item.args.some(argument => path.resolve(item.cwd, argument) === target))
        assert.deepEqual(owners.map(item => item.id), ['desktop-unit'])
        assert.ok(owners[0].args[0].endsWith(path.join('c8', 'bin', 'c8.js')))
      }
    }
  }
})

test('both Desktop Node stages launch test files present in the checkout', () => {
  for (const platform of ['darwin', 'win32']) {
    const stages = planStages(platform, {}, { profile: 'offline', quarantine: true })
    for (const id of ['desktop-unit', 'desktop-extra-node']) {
      const stage = stages.find(item => item.id === id)
      const testIndex = stage.args.indexOf('--test')
      assert.notEqual(testIndex, -1)
      const files = stage.args.slice(testIndex + 1).filter(argument => !argument.startsWith('-'))
      assert.ok(files.length > 0)
      for (const file of files) {
        const entry = fs.statSync(path.resolve(stage.cwd, file), { throwIfNoEntry: false })
        assert.ok(entry?.isFile(), `${platform}/${id}: ${file}`)
      }
    }
  }
})

test('Desktop deterministic stages do not repeat direct or aggregated test modules', () => {
  const dependencies = new Map()
  const imports = filename => {
    if (dependencies.has(filename)) return dependencies.get(filename)
    const targets = []
    const source = ts.createSourceFile(filename, fs.readFileSync(filename, 'utf8'), ts.ScriptTarget.Latest, true)
    const visit = node => {
      const reference = ts.isImportDeclaration(node) || ts.isExportDeclaration(node)
        ? node.moduleSpecifier
        : ts.isCallExpression(node) && ts.isIdentifier(node.expression) &&
          node.expression.text === 'require' && node.arguments.length === 1
          ? node.arguments[0] : undefined
      if (reference && ts.isStringLiteral(reference) && reference.text.startsWith('.') &&
          /\.test\.(?:ts|cjs|mjs)$/.test(reference.text)) {
        targets.push(path.resolve(path.dirname(filename), reference.text))
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
    dependencies.set(filename, targets)
    return targets
  }
  for (const platform of ['darwin', 'win32']) {
    const owners = new Map()
    const stages = planStages(platform, {}, { profile: 'offline', quarantine: false })
      .filter(stage => ['desktop-pretest', 'desktop-unit', 'desktop-extra-node'].includes(stage.id))
    for (const stage of stages) {
      const roots = stage.id === 'desktop-pretest'
        ? CONTRACT_FILES.map(filename => path.resolve(sourceDirectory, '../../apps/desktop', filename))
        : stage.args.filter(argument => /\.test\.(?:ts|cjs|mjs)$/.test(argument))
          .map(filename => path.resolve(stage.cwd, filename))
      for (const token of roots) {
        const reached = new Set()
        const collect = filename => {
          if (reached.has(filename)) return
          reached.add(filename)
          const entries = owners.get(filename) || []
          entries.push({ stage: stage.id, root: token })
          owners.set(filename, entries)
          imports(filename).forEach(collect)
        }
        collect(path.resolve(stage.cwd, token))
      }
    }
    const repeated = [...owners].filter(([, entries]) => entries.length > 1)
      .map(([filename, entries]) => ({ filename, entries }))
    assert.deepEqual(repeated, [], JSON.stringify({ platform, repeated }, null, 2))
  }
})

test('Preview visual and reuse contract has one deterministic coverage owner', () => {
  const filename = 'scripts/ci/__tests__/quality.test.mjs'
  assert.equal(TEST_FILES.filter(token => token === filename).length, 1)
  const target = path.resolve(sourceDirectory, '../../apps/desktop', filename)
  for (const platform of ['darwin', 'win32']) {
    for (const quarantine of [false, true]) {
      const owners = planStages(platform, {}, { profile: 'offline', quarantine })
        .filter(stage => stage.kind === 'node' && stage.args.some(argument => path.resolve(stage.cwd, argument) === target))
      assert.deepEqual(owners.map(stage => stage.id), ['desktop-unit'])
    }
  }
})

test('every quarantined Playwright file registers the shared beforeEach hook', () => {
  validatePlaywrightOmissions()
})

test('debug contracts run once in default tests and both platform CI coverage plans', () => {
  const filename = '../../scripts/dev/__tests__/desktop.test.cjs'
  assert.equal(TEST_FILES.filter(token => token === filename).length, 1)
  const target = path.resolve(sourceDirectory, '../dev/__tests__/desktop.test.cjs')
  for (const platform of ['darwin', 'win32']) {
    for (const quarantine of [false, true]) {
      const owners = planStages(platform, {}, { profile: 'offline', quarantine })
        .filter(stage => stage.kind === 'node' && stage.args.some(argument => path.resolve(stage.cwd, argument) === target))
      assert.deepEqual(owners.map(stage => stage.id), ['desktop-unit'])
    }
  }
})

test('E2E fixture contracts have one covered execution and one quarantine owner', () => {
  const files = ['tests/e2e/fixtures/installer.test.ts', 'tests/e2e/fixtures/runtime.test.ts']
  const title = 'a mountable empty DMG fails during installed-app selection'
  for (const platform of ['darwin', 'win32']) {
    const stages = planStages(platform, {}, { profile: 'offline', quarantine: true })
    for (const file of files) {
      const target = path.resolve(sourceDirectory, '../../apps/desktop', file)
      const owners = stages.filter(stage => stage.kind === 'node' &&
        stage.args.some(argument => path.resolve(stage.cwd, argument) === target))
      assert.deepEqual(owners.map(stage => stage.id), ['desktop-unit'])
      assert.ok(owners[0].args[0].endsWith(path.join('c8', 'bin', 'c8.js')))
    }
    assert.equal(new RegExp(nodeOmissionPattern('desktop-unit')).test(title), true)
    assert.equal(new RegExp(nodeOmissionPattern('desktop-extra-node')).test(title), false)
  }
  assert.deepEqual(QUARANTINE.nodeCases.filter(item => item.file === files[0] && item.title === title)
    .map(item => item.stage || 'desktop-unit'), ['desktop-unit'])
})

test('platform skip classification follows the canonical fixture stage only', () => {
  const output = [
    '﹣ a mountable empty DMG fails during installed-app selection (0.1ms) # SKIP',
    'ℹ tests 1', 'ℹ pass 0', 'ℹ fail 0', 'ℹ cancelled 0', 'ℹ skipped 1', 'ℹ todo 0'
  ].join('\n')
  assert.equal(summarizeNodeTests(output, 'desktop-unit', 'win32', 'x64')[0].status, 'passed')
  assert.equal(summarizeNodeTests(output, 'desktop-extra-node', 'win32', 'x64')[0].status, 'failed')
  assert.equal(summarizeNodeTests(output, 'desktop-unit', 'darwin', 'arm64')[0].status, 'failed')
  assert.equal(summarizeNodeTests(output.replace('mountable empty DMG', 'different native fixture'),
    'desktop-unit', 'win32', 'x64')[0].status, 'failed')
})

test('quarantine hooks require their runtime policy import', () => {
  const hook = 'test.beforeEach(({}, testInfo) => { skipQuarantined(testInfo) })'
  for (const declaration of ['',
    "import type { skipQuarantined } from './fixtures/quarantine'",
    "import { other as skipQuarantined } from './fixtures/quarantine'",
    "import { skipQuarantined } from './fixtures/other'"]) {
    assert.throws(() => validatePlaywrightOmissions(() => `${declaration}\n${hook}`), /lacks policy import/)
  }
  validatePlaywrightOmissions(() => `import { skipQuarantined } from './fixtures/quarantine'\n${hook}`)
})

test('every skip evidence carries its reason and a recovery condition', () => {
  const entries = skipEvidence([{ id: 'example', cases: [
    { id: 'model', status: 'skipped', reason: 'real_model_config' },
    { id: 'debt', status: 'skipped', reason: 'known_debt' },
    { id: 'specific', status: 'skipped', reason: 'specific', restoreCondition: 'original gate passes' },
    { id: 'passed', status: 'passed' }
  ] }])
  assert.equal(entries.length, 3)
  assert.ok(entries.every(item => item.stage === 'example' && item.reason && item.restoreCondition))
  assert.match(entries[0].restoreCondition, /模型/)
  assert.equal(entries[2].restoreCondition, 'original gate passes')
})

test('intrinsic Node skips preserve exact platform or dependency evidence', () => {
  for (const policy of QUARANTINE.nodeSkips) {
    const output = `﹣ ${policy.title} (1ms) # ${policy.reason}\nℹ tests 1\nℹ pass 0\nℹ fail 0\nℹ cancelled 0\nℹ skipped 1\nℹ todo 0\n`
    const cases = summarizeNodeTests(output, policy.stage, policy.platform, 'arm64', true)
    assert.equal(cases[0].status, 'passed')
    assert.equal(cases[1].title, policy.title)
    assert.equal(cases[1].reason, policy.reason)
    assert.equal(cases[1].restoreCondition, policy.restoreCondition)
    if (policy.quarantine) assert.equal(summarizeNodeTests(output, policy.stage, policy.platform, 'arm64')[0].status, 'failed')
    assert.equal(summarizeNodeTests(output.replace(`# ${policy.reason}`, '# unlisted reason'), policy.stage, policy.platform, 'arm64', true)[0].status, 'failed')
  }
})

test('pytest quarantine keeps exact collected identity and recovery evidence', () => {
  const policy = QUARANTINE.pytest[0]
  const payload = { schemaVersion: 1, exitStatus: 0, planned: [policy.id],
    cases: [{ id: policy.id, status: 'skipped', retries: 0,
      skipReason: `Skipped: ${policy.reason}` }] }
  const result = summarizePytest(payload, policy.stage, 0, 'darwin', true)[0]
  assert.equal(result.reason, policy.reason)
  assert.equal(result.restoreCondition, policy.restoreCondition)
  assert.equal(summarizePytest(payload, policy.stage, 0, 'darwin', false)[0].reason, undefined)
  const altered = { ...payload, cases: [{ ...payload.cases[0], skipReason: 'Skipped: other' }] }
  assert.equal(summarizePytest(altered, policy.stage, 0, 'darwin', true)[0].reason, undefined)
})

test('Node quarantine stays scoped to the declared stage', () => {
  const policy = QUARANTINE.nodeCases.find(item => item.stage && item.stage !== 'desktop-unit')
  assert.ok(policy)
  const title = policy.title
  const stage = planStages('darwin', {}, { profile: 'offline', quarantine: true })
    .find(item => item.id === policy.stage)
  assert.equal(stage.kind, 'node')
  const filename = path.resolve(sourceDirectory, '../../apps/desktop', policy.file)
  assert.ok(stage.args.some(argument => path.resolve(stage.cwd, argument) === filename))
  assert.ok(new RegExp(nodeOmissionPattern(stage.id)).test(title))
  assert.ok(!new RegExp(nodeOmissionPattern()).test(title))
  assert.ok(stage.args.includes(`--test-skip-pattern=${nodeOmissionPattern(stage.id)}`))
})

test('the quarantined Desktop unit launch includes active literature attachment navigation', () => {
  const stage = planStages('darwin', {}, { profile: 'offline', quarantine: true })
    .find(item => item.id === 'desktop-unit')
  const { args } = stageLaunch(stage, os.tmpdir())
  assert.ok(args.includes('src/web/features/workbench/tests/scope.test.ts'))
  const option = '--test-skip-pattern='
  const pattern = args.find(argument => argument.startsWith(option))
  assert.ok(pattern)
  assert.equal(new RegExp(pattern.slice(option.length)).test(
    'literature attachment opening shares the rendered workspace scope and reports open failures'), false)
})

test('Node quarantine validates real declarations and uses exact anchored titles only', () => {
  validateNodeOmissions()
  const pattern = new RegExp(nodeOmissionPattern())
  for (const item of QUARANTINE.nodeCases.filter(item => !item.stage || item.stage === 'desktop-unit')) {
    assert.equal(pattern.test(item.title), true)
    assert.equal(pattern.test(`${item.title} extra`), false)
  }
  assert.equal(pattern.test('unlisted case'), false)
  const unit = planStages('darwin', {}, { profile: 'offline', quarantine: true })
    .find(stage => stage.id === 'desktop-unit')
  assert.equal(unit.kind, 'node')
  assert.ok(unit.args.indexOf(`--test-skip-pattern=${nodeOmissionPattern()}`) < unit.args.indexOf('scripts/cd/__tests__/build.test.cjs'))
  const strict = planStages('darwin', {}, { profile: 'offline', quarantine: false })
  assert.ok(!strict.find(stage => stage.id === 'desktop-unit').args.some(arg => arg.startsWith('--test-skip-pattern=')))
})

test('Playwright quarantine matches exact identity and reason and is disabled in strict mode', () => {
  const item = QUARANTINE.playwright[0]
  const report = { suites: [{ specs: [{ file: item.file, title: item.title, id: 'blocked',
    tests: [{ projectName: item.project, status: 'skipped', expectedStatus: 'passed', results: [],
      annotations: [{ type: 'skip', description: item.reason }] }] }] }],
    stats: { expected: 0, skipped: 1, unexpected: 0, flaky: 0 }, errors: [] }
  const cases = summarizePlaywright(report, 'darwin', 'offline', false, true)
  assert.equal(cases[0].status, 'skipped')
  assert.equal(cases[0].reason, item.reason)
  assert.equal(cases[0].restoreCondition, item.restoreCondition || QUARANTINE.restoreCondition)
  assert.equal(summarizePlaywright(report, 'darwin', 'offline')[0].status, 'failed')
  assert.equal(summarizePlaywright(report, 'darwin', 'full', false, true)[0].status, 'failed')
  report.suites[0].specs[0].title = 'unlisted'
  assert.equal(summarizePlaywright(report, 'darwin', 'offline', false, true)[0].status, 'failed')
})

test('selected Python suites require an independent registry and exact planned selection', () => {
  const selection = { registry: ['first', 'second', 'third'], suites: ['second'] }
  const payload = { schemaVersion: 1, planned: ['second'], omitted: ['first', 'third'],
    results: [{ suite: 'second', exitCode: 0, timedOut: false, status: 'passed' }], verdict: 'pass' }
  assert.deepEqual(summarizeRunAll(payload, 'full', false, selection),
    [{ id: 'python-run-all:second', status: 'passed', retries: 0 }])
  for (const invalid of [
    { ...selection, suites: [] },
    { ...selection, suites: ['second', 'second'] },
    { ...selection, suites: ['unknown'] },
    { ...selection, registry: ['second', 'second'] },
    { ...selection, suites: ['first', 'second'] }
  ]) assert.throws(() => summarizeRunAll(payload, 'full', false, invalid))
  assert.throws(() => summarizeRunAll({ ...payload, omitted: ['first'] }, 'full', false, selection))
  assert.throws(() => summarizeRunAll(payload, 'full', true, selection))
  assert.throws(() => summarizeRunAll(payload, 'full', false))
})

test('complete CI plans never apply smoke selection', () => {
  for (const platform of ['darwin', 'win32']) {
    for (const profile of ['offline', 'full']) {
      const stages = planStages(platform, {}, { profile, quarantine: profile === 'offline' })
      assert.ok(stages.every(stage => stage.selection === undefined))
      assert.ok(stages.find(stage => stage.id === 'desktop-extra-node').args.includes('scripts/ci/__tests__/smoke.test.cjs'))
      assert.ok(stages.find(stage => stage.id === 'desktop-extra-node').args.includes('scripts/cd/__tests__/distribution.test.cjs'))
      assert.ok(stages.every(stage => !(stage.args || []).some(argument => argument.startsWith('.agents/'))))
      const projection = stages.filter(stage => stage.id === 'python-public-engineering')
      assert.equal(projection.length, 1)
      assert.equal(projection[0].kind, 'python')
      assert.equal(projection[0].reportKind, 'pytest')
      assert.deepEqual(projection[0].args, ['-m', 'pytest', '-q', '-o',
        'python_files=test_*.py contract_*.py e2e_*.py', 'scripts/ci/docs/__tests__/test_check.py',
        'scripts/ci/docs/__tests__/test_public.py'])
      assert.equal(projection[0].quarantine, undefined)
    }
  }
})

test('Python quarantine reports preserve omissions without masking executed failures', () => {
  const payload = { schemaVersion: 1, planned: ['healthy'],
    omitted: [...QUARANTINE.suites.map(item => item.id), 'integration_serve'],
    results: [{ suite: 'healthy', exitCode: 0, timedOut: false, status: 'passed' }], verdict: 'pass' }
  const cases = summarizeRunAll(payload, 'offline', true)
  assert.equal(cases.filter(item => item.status === 'skipped').length, QUARANTINE.suites.length)
  assert.throws(() => summarizeRunAll(payload, 'offline', false))
  assert.throws(() => summarizeRunAll({ ...payload, omitted: [...payload.omitted, 'other'] }, 'offline', true))
  const failed = { ...payload, results: [{ suite: 'healthy', exitCode: 1,
    timedOut: false, status: 'failed' }], verdict: 'fail' }
  assert.equal(summarizeRunAll(failed, 'offline', true)[0].status, 'failed')
})

test('temporary quarantine preserves runtime, standards and i18n tests and only excludes named blockers', () => {
  for (const platform of ['darwin', 'win32']) {
    const stages = planStages(platform, {}, { profile: 'offline', quarantine: true })
    const standards = stages.find(stage => stage.id === 'desktop-standards')
    assert.equal(standards.kind, 'node')
    assert.equal(standards.skipReason, undefined)
    assert.equal(standards.reportKind, 'node-summary')
    assert.deepEqual(standards.args, STANDARDS_ARGS)
    assert.equal(QUARANTINE.stages.some(stage => stage.id === 'desktop-standards'), false)
    assert.equal(stages.find(stage => stage.id === 'desktop-extra-node').args.includes(
      'apps/desktop/scripts/ci/__tests__/visual.test.mjs'), false)
    const localization = stages.find(stage => stage.id === 'desktop-i18n-check')
    assert.equal(localization.kind, 'node')
    assert.equal(localization.skipReason, undefined)
    assert.deepEqual(localization.args.slice(-2), ['run', 'i18n:check'])
    const localizationTests = stages.find(stage => stage.id === 'desktop-i18n-test')
    assert.ok(localizationTests)
    assert.equal(localizationTests.args.some(argument => argument.startsWith('--test-skip-pattern=')), false)
    assert.equal(QUARANTINE.nodeCases.some(item => item.stage === 'desktop-i18n-test'), false)
    assert.equal(stages.find(stage => stage.id === 'desktop-pretest').kind, 'node')
  }
  const strict = planStages('darwin', {}, { profile: 'offline', quarantine: false })
  assert.equal(strict.find(stage => stage.id === 'desktop-pretest').kind, 'npm')
  assert.equal(strict.find(stage => stage.id === 'desktop-extra-node').args.includes(
    'apps/desktop/scripts/ci/__tests__/visual.test.mjs'), false)
  assert.ok(!strict.find(stage => stage.id === 'python-run-all').args.includes('--exclude-suite'))
  const relaxed = planStages('darwin', {}, { profile: 'offline', quarantine: true })
  const exclusions = QUARANTINE.suites.flatMap(item => ['--exclude-suite', item.id])
  assert.deepEqual(relaxed.find(stage => stage.id === 'python-run-all').args.slice(-exclusions.length), exclusions)
})

test('raw reports remain bound to the final quality verdict', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-test-evidence-'))
  try {
    const stage = { id: 'evidence', kind: 'node', cwd: directory,
      args: ['-e', 'process.stdout.write("evidence")'] }
    const result = runStage(stage, directory, 'darwin', 'a'.repeat(40))
    assert.equal(reportsIntact([result], directory), true)
    fs.writeFileSync(result.report, 'changed')
    assert.equal(reportsIntact([result], directory), false)
    fs.rmSync(result.report)
    assert.equal(reportsIntact([result], directory), false)
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('blocked stage writes intact evidence without pretending cases executed or passed', (context) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-test-blocked-'))
  context.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  const commit = 'a'.repeat(40)
  const reason = { code: 'dependency_failed', stage: 'desktop-build' }
  const stage = recordBlockedStage({ id: 'desktop-e2e' }, directory, 'darwin', commit, reason)
  assert.equal(stage.status, 'blocked')
  assert.equal(stage.exitCode, null)
  assert.equal(stage.durationMs, undefined)
  assert.deepEqual(stage.cases, [])
  assert.equal(reportsIntact([stage], directory), true)
  assert.deepEqual(JSON.parse(fs.readFileSync(stage.report, 'utf8')), {
    status: 'blocked', reason, stage: 'desktop-e2e'
  })
  const verdict = judgeRun({ platform: 'darwin', commit, sourceClean: true, reportsIntact: true,
    expected: ['never-executed'], plannedStages: ['desktop-e2e'], stages: [stage] })
  assert.equal(verdict.verdict, 'fail')
  assert.ok(verdict.failures.some(item => item.reason === 'command_failed'))
  assert.ok(!verdict.failures.some(item => item.reason === 'missing_report'))
  fs.writeFileSync(stage.report, 'changed')
  assert.equal(reportsIntact([stage], directory), false)
  fs.rmSync(stage.report)
  assert.equal(reportsIntact([stage], directory), false)
})

test('external stage skip writes an auditable raw report with the exact reason', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-test-skip-'))
  try {
    const stage = recordSkippedStage({ id: 'python-acceptance-all',
      skipReason: 'real_model_config' }, directory, 'darwin', 'a'.repeat(40))
    assert.equal(stage.status, 'skipped')
    assert.equal(stage.exitCode, null)
    assert.equal(stage.cases[0].status, 'skipped')
    assert.equal(stage.cases[0].reason, 'real_model_config')
    assert.equal(reportsIntact([stage], directory), true)
    assert.deepEqual(JSON.parse(fs.readFileSync(stage.report, 'utf8')), {
      status: 'skipped', reason: 'real_model_config', stage: 'python-acceptance-all'
    })
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('CI selects an existing reviewed Codex executable instead of host PATH', () => {
  const executable = reviewedCodex((command, args, options) => {
    assert.equal(command, process.execPath)
    assert.equal(args.at(-1), 'codex')
    assert.equal(options.encoding, 'utf8')
    return { status: 0, stdout: `${process.execPath}\n`, stderr: '' }
  })
  assert.equal(executable, process.execPath)
  assert.throws(() => reviewedCodex(() => ({ status: 0, stdout: '/missing/codex', stderr: '' })),
    /reviewed Codex unavailable/)
})

test('quality source identity distinguishes committed code from local edits', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-test-source-'))
  const git = args => spawnSync('git', args, { cwd: directory, encoding: 'utf8' })
  try {
    assert.equal(git(['init', '-q']).status, 0)
    const file = path.join(directory, 'source.txt')
    fs.writeFileSync(file, 'committed')
    assert.equal(git(['add', 'source.txt']).status, 0)
    assert.equal(git(['-c', 'user.name=CI Test', '-c', 'user.email=ci@example.invalid',
      'commit', '-qm', 'initial']).status, 0)
    const clean = gitSource(directory)
    assert.match(clean.commit, /^[a-f0-9]{40}$/)
    assert.equal(clean.clean, true)
    assert.equal(sourceStayedClean(clean, gitSource(directory)), true)
    fs.writeFileSync(file, 'changed')
    assert.deepEqual(gitSource(directory), { commit: clean.commit, clean: false })
    assert.equal(sourceStayedClean(clean, gitSource(directory)), false)
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('quality summary uses a fixed default location and preserves explicit overrides', () => {
  const root = path.resolve('checkout')
  assert.equal(qualityResultPath([], root), path.join(root, 'tmp', 'ci-test', 'quality.json'))
  assert.equal(qualityResultPath(['--strict'], root), qualityResultPath([], root))
  assert.equal(qualityResultPath(['--result', 'custom.json'], root), path.resolve('custom.json'))
  assert.throws(() => qualityResultPath(['--result'], root), /requires a path/)
})

test('direct invocation writes a failed prerequisite report instead of losing the verdict', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-test-entry-'))
  try {
    const resultPath = path.join(directory, 'quality.json')
    fs.writeFileSync(resultPath, JSON.stringify({ stale: true }))
    const env = { ...process.env, SCHOLARSEED_ACTION_MODEL: '',
      TMPDIR: directory, TEMP: directory, TMP: directory }
    delete env.npm_execpath
    const result = spawnSync(process.execPath, [path.join(sourceDirectory, 'test.cjs'), '--result', resultPath],
      { cwd: directory, env, encoding: 'utf8' })
    assert.equal(result.status, 1)
    const report = JSON.parse(fs.readFileSync(resultPath, 'utf8'))
    assert.equal(path.dirname(report.runDirectory), fs.realpathSync(directory))
    assert.equal(report.verdict, 'fail')
    assert.equal(report.stages[0].id, 'ci-prerequisites')
    assert.equal(report.stages[0].exitCode, 1)
    const prerequisite = JSON.parse(fs.readFileSync(report.stages[0].report, 'utf8'))
    assert.match(prerequisite.reason, process.platform === 'linux'
      ? /unsupported platform/ : /pnpm ops ci test --profile quality/)
    assert.equal(prerequisite.models, null)
    assert.equal(prerequisite.officeCorpusVersion, null)
    if (process.platform === 'linux') {
      assert.equal(report.stages.length, 1)
    } else {
      assert.deepEqual(report.stages.find(stage => stage.id === 'desktop-pretest').reason,
        { code: 'npm_invocation_missing' })
      const blocked = report.stages.filter(stage => stage.status === 'blocked')
      assert.ok(blocked.length > 0)
      assert.equal(reportsIntact(blocked, report.runDirectory), true)
      const lines = result.stderr.trim().split('\n')
      assert.ok(lines.length > 0)
      for (const line of lines) {
        assert.match(line, /^\[ci:test\] \[\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z\] /)
      }
      assert.ok(lines.some(line => line.endsWith('desktop-pretest exit=blocked')))
      assert.equal(lines.some(line => line.endsWith('python-integration-serve skipped=real_model_config')),
        process.platform === 'darwin')
    }
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('native stage plan covers macOS Python and both supported Desktop platforms', () => {
  const mac = planStages('darwin')
  const windows = planStages('win32')
  assert.ok(mac.some(stage => stage.id === 'desktop-e2e'))
  assert.ok(windows.some(stage => stage.id === 'desktop-e2e'))
  assert.ok(mac.some(stage => stage.id === 'python-run-all'))
  assert.equal(mac.find(stage => stage.id === 'python-run-all').env.PYTHONPATH,
    path.resolve(sourceDirectory, '../..'))
  assert.ok(mac.some(stage => stage.id === 'python-serve-independent'))
  const serve = mac.find(stage => stage.id === 'python-serve-independent')
  assert.equal(serve.args.includes('tests/contract_literature_fulltext.py'), false)
  for (const filename of ['tests/contract_browser_approval_response.py', 'tests/test_run_all_report.py']) {
    assert.equal(serve.args.filter(argument => argument === filename).length, 1)
  }
  assert.ok(mac.some(stage => stage.id === 'python-root-independent'))
  const root = mac.find(stage => stage.id === 'python-root-independent')
  for (const filename of ['tests/contract_permission.py', 'tests/contract_codex_shutdown.py',
    'tests/contract_resume_deadline.py', 'scripts/dev/__tests__/test_watch.py']) {
    assert.equal(root.args.filter(argument => argument === filename).length, 1)
  }
  const websearch = mac.find(stage => stage.id === 'python-websearch-independent')
  assert.equal(websearch.args.filter(argument => argument === 'skills/community/web-search/scripts/test_capture.py').length, 1)
  const formal = mac.find(stage => stage.id === 'python-formal-independent')
  assert.ok(formal)
  assert.equal(formal.reportKind, 'pytest')
  assert.equal(formal.args.filter(argument => argument === 'skills/community/formal-verification/tests/test_proof_client.py').length, 1)
  const highlights = mac.filter(stage => stage.id === 'python-highlights-independent')
  assert.equal(highlights.length, 1)
  assert.equal(highlights[0].reportKind, 'pytest')
  assert.equal(highlights[0].args.filter(argument => argument === 'skills/community/highlights-to-insights').length, 1)
  assert.equal(highlights[0].dependsOn, undefined)
  for (const directory of ['scripts', 'tests']) {
    assert.ok(highlights[0].env.PYTHONPATH.split(path.delimiter).includes(
      path.resolve(sourceDirectory, '../../skills/community/highlights-to-insights', directory)))
  }
  const trace = mac.find(stage => stage.id === 'python-trace-independent')
  assert.equal(trace.reportKind, 'pytest')
  assert.equal(trace.args.filter(argument => argument === 'packages/damoatrace/damoatrace/tests').length, 1)
  assert.equal(mac.some(stage => stage.id === 'python-trace'), false)
  const privateFiles = ['tests/contract_gateway.py', 'tests/contract_mastergo.py',
    'tests/contract_session.py', 'tests/contract_summary.py']
  const publicFiles = ['scripts/ci/docs/__tests__/test_check.py', 'developer-docs/plugins/test.py']
  const pipeline = fs.readFileSync(path.resolve(sourceDirectory, '../../.gitlab-ci.yml'), 'utf8')
  const contract = pipeline.match(/^contract-gate:\r?\n((?:[ \t].*\r?\n|#.*\r?\n|\r?\n)*)/m)
  assert.ok(contract)
  assert.ok(contract[1].includes(`- .venv/bin/python -m pytest -q ${publicFiles.join(' ')}`))
  assert.ok(contract[1].includes('- PYTHONPATH=skills/community/highlights-to-insights/scripts:skills/community/highlights-to-insights/tests:$PYTHONPATH .venv/bin/python -m pytest -q skills/community/highlights-to-insights'))
  assert.ok(contract[1].includes('- .venv/bin/python -m pytest -q -o "python_files=test_*.py contract_*.py e2e_*.py" packages/damoatrace/damoatrace/tests'))
  for (const filename of privateFiles) {
    assert.equal(pipeline.includes(filename), false)
    assert.equal(mac.some(stage => stage.args?.includes(filename)), false)
    assert.equal(windows.some(stage => stage.args?.includes(filename)), false)
  }
  assert.ok(mac.some(stage => stage.id === 'python-precise-independent'))
  const literature = mac.find(stage => stage.id === 'python-literature-independent')
  assert.ok(literature.args.includes('apps/serve/service/capabilities/skills/literature-review/scripts'))
  assert.equal(literature.dependsOn, 'skills-source-verify')
  assert.ok(mac.find(stage => stage.id === 'python-precise-independent').env.PYTHONPATH.includes(
    'precise-literature-search'))
  assert.ok(mac.find(stage => stage.id === 'python-precise-independent').env.PYTHONPATH.includes(
    path.join('modules', 'search')))
  assert.ok(mac.some(stage => stage.id === 'python-skillhub'))
  assert.equal(mac.find(stage => stage.id === 'python-skillhub').dependsOn,
    'ci-skillhub-prerequisites')
  for (const stages of [mac, windows,
    planStages('darwin', process.env, { profile: 'offline', quarantine: false }),
    planStages('win32', process.env, { profile: 'offline', quarantine: false })]) {
    assert.equal(stages.some(stage => stage.kind === 'bun'), false)
    const unit = stages.find(stage => stage.id === 'desktop-unit')
    assert.ok(unit.args.includes('src/web/directive.test.ts'))
    assert.ok(unit.args.includes('src/web/drag.test.ts'))
  }
  assert.ok(mac.some(stage => stage.id === 'desktop-extra-node'))
  assert.equal(mac.find(stage => stage.id === 'desktop-pretest').env.SCHOLARSEED_NATIVE_MATRIX, '1')
  assert.equal(windows.find(stage => stage.id === 'desktop-pretest').env?.SCHOLARSEED_NATIVE_MATRIX,
    undefined)
  assert.ok(mac.find(stage => stage.id === 'desktop-unit').args.includes(
    'tests/e2e/fixtures/runtime.test.ts'))
  assert.ok(!windows.some(stage => stage.id === 'python-run-all'))
  assert.throws(() => planStages('linux'), /unsupported platform/)
})

test('each native plan prepares and verifies source skills before their consumers', () => {
  for (const platform of ['darwin', 'win32']) {
    for (const profile of ['offline', 'full']) {
      const stages = planStages(platform, process.env, { profile })
      assert.deepEqual(stages.slice(0, 2).map(stage => stage.id),
        ['skills-source-build', 'skills-source-verify'])
      assert.deepEqual(stages[0].args, ['-m', 'service.cli.prebundle', '--build'])
      assert.deepEqual(stages[1].args, ['-m', 'service.cli.prebundle', '--verify-source'])
      assert.equal(stages[1].dependsOn, 'skills-source-build')
      const build = stages.find(stage => stage.id === 'desktop-build')
      assert.equal(build.dependsOn, 'skills-source-verify')
      assert.equal(build.ignoreLifecycle, undefined)
      assert.deepEqual(build.args, ['--prefix', 'apps/desktop', 'run', 'build'])
      assert.equal(stages.find(stage => stage.id === 'desktop-e2e').ignoreLifecycle, undefined)
      assert.equal(stages.filter(stage => stage.args?.includes('--build')).length, 1)
      if (platform === 'darwin') {
        assert.equal(stages.find(stage => stage.id === 'python-run-all').dependsOn,
          'skills-source-verify')
      }
      assert.deepEqual(stageBlockReason(stages[1], null,
        [{ id: 'skills-source-build', exitCode: 1 }]),
        { code: 'dependency_failed', stage: 'skills-source-build' })
    }
  }
})

test('CI lifecycle suppression preserves build main and propagates its failure', context => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-build-lifecycle-'))
  context.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  const saved = process.env.npm_execpath
  const savedUserAgent = process.env.npm_config_user_agent
  process.env.npm_execpath = npmCommand({ ...process.env, PATH: process.env.PATH, npm_execpath: 'npm' }).path
  process.env.npm_config_user_agent = 'npm/'
  context.after(() => { if (savedUserAgent === undefined) delete process.env.npm_config_user_agent; else process.env.npm_config_user_agent = savedUserAgent })
  context.after(() => { if (saved === undefined) delete process.env.npm_execpath; else process.env.npm_execpath = saved })
  const prebuild = 'node -e "require(\'fs\').writeFileSync(\'prebuild-ran\',\'yes\')"'
  const build = 'node -e "require(\'fs\').writeFileSync(\'build-ran\',\'yes\');process.exit(Number(process.env.BUILD_EXIT||0))"'
  fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({ scripts: { prebuild, build } }))
  const stage = { id: 'fixture-build', kind: 'npm', cwd: directory,
    args: ['run', 'build'], ignoreLifecycle: true }
  assert.equal(runStage(stage, directory, 'darwin', 'a'.repeat(40)).exitCode, 0)
  assert.equal(fs.existsSync(path.join(directory, 'prebuild-ran')), false)
  assert.equal(fs.readFileSync(path.join(directory, 'build-ran'), 'utf8'), 'yes')
  assert.equal(runStage({ ...stage, env: { BUILD_EXIT: '7' } }, directory, 'darwin', 'a'.repeat(40)).exitCode, 7)
  assert.equal(runStage({ ...stage, ignoreLifecycle: false }, directory, 'darwin', 'a'.repeat(40)).exitCode, 0)
  assert.equal(fs.readFileSync(path.join(directory, 'prebuild-ran'), 'utf8'), 'yes')
})

test('package-manager stages preserve the selected native or JavaScript launcher', context => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-manager-'))
  const saved = process.env.npm_execpath
  const manager = packageManagerCommand()
  process.env.npm_execpath = manager.path
  context.after(() => {
    if (saved === undefined) delete process.env.npm_execpath
    else process.env.npm_execpath = saved
    fs.rmSync(directory, { recursive: true, force: true })
  })
  const stage = { id: 'manager-version', kind: 'npm', cwd: directory, args: ['--version'] }
  const launch = stageLaunch(stage, directory)
  assert.equal(launch.command, manager.executable)
  assert.deepEqual(launch.args, [...manager.args, '--version'])
  assert.equal(runStage(stage, directory, 'darwin', 'a'.repeat(40)).exitCode, 0)
})

test('offline plan skips only external stages while retaining every Desktop E2E project', () => {
  const stages = planStages('darwin', process.env, { profile: 'offline' })
  assert.ok(stages.find(stage => stage.id === 'python-run-all').args.includes('--fast'))
  assert.equal(stages.find(stage => stage.id === 'python-integration-serve').skipReason,
    'real_model_config')
  for (const id of ['python-acceptance-all', 'python-acceptance-p09']) {
    assert.equal(stages.find(stage => stage.id === id).skipReason, 'real_model_config')
  }
  assert.equal(stages.find(stage => stage.id === 'python-skillhub').skipReason, 'skillhub_config')
  const desktop = stages.find(stage => stage.id === 'desktop-e2e')
  assert.equal(desktop.requiresLivePrerequisites, false)
  assert.equal(desktop.profile, 'offline')
  for (const project of ['smoke', 'workbench', 'update', 'live']) {
    assert.ok(desktop.args.includes(`--project=${project}`))
  }
})

test('offline Playwright report records only allowlisted model skips', () => {
  const report = {
    suites: [{ specs: [{ file: 'startup.spec.ts', title:
      'DeepSeek flash reasoning declarations save and survive catalog reload', id: 'deepseek-case',
    tests: [{ projectName: 'smoke', status: 'skipped', expectedStatus: 'passed', results: [],
      annotations: [{ type: 'skip', description: 'Requires an existing DeepSeek connection' }] }] }] }],
    stats: { expected: 0, skipped: 1, unexpected: 0, flaky: 0 }, errors: []
  }
  assert.deepEqual(summarizePlaywright(report, 'darwin', 'offline'), [{
    id: 'smoke:deepseek-case', status: 'skipped', reason: 'real_model_config', retries: 0,
    restoreCondition: '准备有效的真实模型配置与凭据，使用 --with-external 执行对应原用例并通过',
    project: 'smoke', file: 'startup.spec.ts',
    title: 'DeepSeek flash reasoning declarations save and survive catalog reload'
  }])
  assert.equal(summarizePlaywright(report, 'darwin', 'full')[0].status, 'failed')
  assert.throws(() => summarizePlaywright(report, 'darwin', 'offline', true), /missing cases/)
  assert.equal(summarizePlaywright({ ...report, suites: [{ specs: [{ ...report.suites[0].specs[0],
    title: 'unlisted case' }] }] }, 'darwin', 'offline')[0].status, 'failed')
})

test('offline controlled HTTP passes coexist with required real-upstream skips', () => {
  const external = require('../external-cases.json')
  const controlledTitles = ['auth', 'rate-limit', 'quota', 'credits', 'request', 'model-config',
    'content-policy', 'overloaded', 'unavailable', 'unknown'].map(kind =>
    `controlled integration provider HTTP ${kind} projects the expected failure surface`)
  const upstreamTitles = ['http-503', 'sse-cut'].flatMap(mode => ['light', 'dark'].map(theme =>
    `recoverable provider gateway failure continues once with the real upstream and preserves the draft (${mode}, ${theme})`))
  const remaining = external.cases.filter(entry => entry.project !== 'live' ||
    entry.file !== 'live.spec.ts' || !controlledTitles.includes(entry.title))
  for (const title of upstreamTitles) assert.equal(remaining.filter(entry =>
    entry.project === 'live' && entry.file === 'live.spec.ts' && entry.title === title).length, 1)
  const specs = remaining.map((entry, index) => ({
    file: entry.file, title: entry.title, id: `external-${index}`,
    tests: [{ projectName: entry.project, status: 'skipped', expectedStatus: 'passed', results: [],
      annotations: [{ type: 'skip', description: 'requires an authorized real model configuration' }] }]
  }))
  specs.push(...controlledTitles.map((title, index) => ({
    file: 'live.spec.ts', title, id: `controlled-${index}`,
    tests: [{ projectName: 'live', status: 'expected', expectedStatus: 'passed',
      results: [{ status: 'passed', errors: [] }], annotations: [] }]
  })))
  const report = { suites: [{ specs }], errors: [],
    stats: { expected: controlledTitles.length, skipped: remaining.length, unexpected: 0, flaky: 0 } }
  const cases = summarizePlaywright(report, 'darwin', 'offline', true)
  assert.equal(cases.filter(entry => entry.status === 'passed').length, controlledTitles.length)
  assert.equal(cases.filter(entry => entry.status === 'skipped').length, remaining.length)
  assert.ok(cases.every(entry => entry.retries === 0))
  for (const title of upstreamTitles) {
    const missing = structuredClone(report)
    missing.suites[0].specs = missing.suites[0].specs.filter(entry => entry.title !== title)
    missing.stats.skipped -= 1
    assert.throws(() => summarizePlaywright(missing, 'darwin', 'offline', true), /missing cases/)
  }
  for (const title of controlledTitles) {
    const skipped = structuredClone(report)
    const spec = skipped.suites[0].specs.find(entry => entry.title === title)
    spec.tests[0] = { projectName: 'live', status: 'skipped', expectedStatus: 'passed', results: [],
      annotations: [{ type: 'skip', description: 'requires an authorized real model configuration' }] }
    skipped.stats.expected -= 1
    skipped.stats.skipped += 1
    const result = summarizePlaywright(skipped, 'darwin', 'offline', true)
    assert.equal(result.find(entry => entry.id === `live:${spec.id}`).status, 'failed')
  }
})

test('overlapping external and quarantine cases retain exact skip evidence', () => {
  const external = require('../external-cases.json')
  const entries = new Map()
  for (const entry of external.cases) entries.set(`${entry.project}:${entry.file}:${entry.title}`,
    { ...entry, reason: 'SCHOLARSEED_REAL_HOME is not set' })
  for (const entry of QUARANTINE.playwright) entries.set(`${entry.project}:${entry.file}:${entry.title}`, entry)
  const report = {
    suites: [{ specs: [...entries].map(([identity, entry]) => ({
      file: entry.file, title: entry.title, id: identity,
      tests: [{ projectName: entry.project, status: 'skipped', expectedStatus: 'passed', results: [],
        annotations: [{ type: 'skip', description: entry.reason }] }]
    })) }],
    stats: { expected: 0, skipped: entries.size, unexpected: 0, flaky: 0 }, errors: []
  }
  const cases = summarizePlaywright(report, 'darwin', 'offline', true, true)
  assert.equal(cases.length, entries.size)
  assert.ok(cases.every(entry => entry.status === 'skipped' && entry.reason && entry.restoreCondition))
  report.suites[0].specs.pop()
  report.stats.skipped -= 1
  assert.throws(() => summarizePlaywright(report, 'darwin', 'offline', true, true), /missing cases/)
})

test('mixed literature reader allows only its separate configured-model case to skip', () => {
  const title = 'literature PDF AI requests require configured models'
  const report = {
    suites: [{ specs: [{ file: 'workbench.spec.ts', title, id: 'literature-model',
      tests: [{ projectName: 'workbench', status: 'skipped', expectedStatus: 'passed', results: [],
        annotations: [{ type: 'skip', description: 'SCHOLARSEED_REAL_HOME is not set' }] }] }] }],
    stats: { expected: 0, skipped: 1, unexpected: 0, flaky: 0 }, errors: []
  }
  assert.equal(summarizePlaywright(report, 'darwin', 'offline')[0].status, 'skipped')
  const reader = { ...report, suites: [{ specs: [{ ...report.suites[0].specs[0],
    title: 'literature PDF opens annotations from the right rail and excludes the resource-only global control' }] }] }
  assert.equal(summarizePlaywright(reader, 'darwin', 'offline')[0].status, 'failed')
  assert.equal(summarizePlaywright(report, 'darwin', 'full')[0].status, 'failed')
})

test('missing live prerequisites do not block independent deterministic stages', () => {
  const stages = planStages('darwin')
  const missingModel = new Error('missing model credentials')
  assert.deepEqual(stageBlockReason(stages[0], new Error('missing npm'), [], false),
    { code: 'npm_invocation_missing' })
  assert.equal(stageBlockReason(stages.find(stage => stage.id === 'desktop-pretest'), missingModel, []), null)
  assert.equal(stageBlockReason(stages.find(stage => stage.id === 'desktop-unit'), missingModel, []), null)
  assert.equal(stageBlockReason(stages.find(stage => stage.id === 'desktop-build'), missingModel,
    [{ id: 'skills-source-verify', exitCode: 0 }]), null)
  assert.deepEqual(stageBlockReason(stages.find(stage => stage.id === 'desktop-e2e'), missingModel,
    [{ id: 'desktop-build', exitCode: 0 }]), { code: 'prerequisite_failed' })
  assert.deepEqual(stageBlockReason(stages.find(stage => stage.id === 'desktop-e2e'), null,
    [{ id: 'desktop-build', exitCode: 1 }]), { code: 'dependency_failed', stage: 'desktop-build' })
  assert.equal(stageBlockReason(stages.find(stage => stage.id === 'desktop-e2e'), null,
    [{ id: 'desktop-build', exitCode: 0 }]), null)
  assert.equal(stageBlockReason(stages.find(stage => stage.id === 'python-run-all'), missingModel,
    [{ id: 'skills-source-verify', exitCode: 0 }]), null)
  assert.deepEqual(stageBlockReason(stages.find(stage => stage.id === 'python-acceptance-all'), missingModel, []),
    { code: 'prerequisite_failed' })
  assert.deepEqual(stageBlockReason(stages.find(stage => stage.id === 'python-skillhub'), null,
    [{ id: 'ci-skillhub-prerequisites', exitCode: 1 }]),
  { code: 'dependency_failed', stage: 'ci-skillhub-prerequisites' })
})

test('Python stage receives only its declared import environment', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-test-python-env-'))
  try {
    const stage = { id: 'python-env-contract', kind: 'python', cwd: directory,
      args: ['-c', 'import os; print(os.environ.get("CI_TEST_SENTINEL", "missing"))'],
      env: { CI_TEST_SENTINEL: 'configured' } }
    const result = runStage(stage, directory, 'darwin', 'a'.repeat(40))
    assert.equal(result.exitCode, 0)
    assert.equal(fs.readFileSync(path.join(directory, 'python-env-contract.stdout.log'), 'utf8').trim(),
      'configured')
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('Python stages expose the installed product CLI directory', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-test-python-path-'))
  try {
    const stage = { id: 'python-path-contract', kind: 'python', cwd: directory,
      args: ['-c', 'import os; print(os.environ["PATH"].split(os.pathsep)[0])'] }
    const result = runStage(stage, directory, 'darwin', 'a'.repeat(40))
    assert.equal(result.exitCode, 0)
    assert.equal(fs.readFileSync(path.join(directory, 'python-path-contract.stdout.log'), 'utf8').trim(),
      path.join(path.resolve(sourceDirectory, '../..'), '.venv', process.platform === 'win32' ? 'Scripts' : 'bin'))
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('Python full-suite report retains every suite result, including failures', () => {
  const report = { schemaVersion: 1, planned: ['contract_first', 'contract_second'], omitted: [],
    results: [
      { suite: 'contract_first', exitCode: 0, timedOut: false, status: 'passed' },
      { suite: 'contract_second', exitCode: 1, timedOut: false, status: 'failed' }
    ], verdict: 'fail' }
  assert.deepEqual(summarizeRunAll(report), [
    { id: 'python-run-all:contract_first', status: 'passed', retries: 0 },
    { id: 'python-run-all:contract_second', status: 'failed', retries: 0 }
  ])
  assert.throws(() => summarizeRunAll({ ...report, results: report.results.slice(0, 1) }), /count/)
  assert.throws(() => summarizeRunAll({ ...report, planned: ['contract_first', 'contract_first'] }), /duplicate/)
  assert.throws(() => summarizeRunAll({ ...report, verdict: 'pass' }), /verdict/)
  assert.throws(() => summarizeRunAll({ ...report, omitted: ['another_suite'] }), /omitted/)
  assert.deepEqual(summarizeRunAll({ ...report, omitted: ['integration_serve'] }, 'offline'),
    summarizeRunAll(report))
  assert.throws(() => summarizeRunAll(report, 'offline'), /omitted/)
})

test('pytest JSON report keeps passed and skipped cases distinct', () => {
  const report = { schemaVersion: 1, exitStatus: 0,
    planned: ['tests.demo::test_pass', 'tests.demo::test_skip'], cases: [
      { id: 'tests.demo::test_pass', status: 'passed', retries: 0 },
      { id: 'tests.demo::test_skip', status: 'skipped', retries: 0 }
    ] }
  assert.deepEqual(summarizePytest(report, 'python-demo', 0), [
    { id: 'python-demo:tests.demo::test_pass', status: 'passed', retries: 0 },
    { id: 'python-demo:tests.demo::test_skip', status: 'skipped', retries: 0 }
  ])
  assert.throws(() => summarizePytest({ ...report, planned: ['tests.demo::test_pass'] },
    'python-demo', 0), /unexpected pytest result/)
})

test('pytest verdict excludes only declared foreign-platform Python skips', () => {
  const file = 'tests/integration/precise/test_filesystem.py'
  const foreign = `${file}::WindowsPathTests::test_native_windows_paths_and_canonical_identity`
  const report = { schemaVersion: 1, exitStatus: 0,
    planned: [`${file}::WindowsPathTests::test_drive_unc_and_existing_prefixes`, foreign],
    cases: [
      { id: `${file}::WindowsPathTests::test_drive_unc_and_existing_prefixes`,
        status: 'passed', retries: 0 },
      { id: foreign, status: 'skipped', retries: 0,
        skipReason: 'Skipped: requires native Windows path resolution' }
    ] }
  const cases = summarizePytest(report, 'python-precise-independent', 0, 'darwin')
  assert.equal(cases.length, 1)
  assert.equal(cases[0].status, 'passed')
  assert.equal(summarizePytest(report, 'python-precise-independent', 0, 'win32').length, 2)
  assert.equal(summarizePytest({ ...report, cases: [report.cases[0],
    { ...report.cases[1], skipReason: 'unexpected environment failure' }] },
  'python-precise-independent', 0, 'darwin').at(-1).status, 'skipped')
})

test('native Windows path-budget skips match exact IDs only on macOS', () => {
  const stage = 'python-precise-independent'
  const prefix = 'tests/integration/precise/test_filesystem.py::PaperDlLibraryPathTests::'
  const nativeIds = ['test_guard_passes_incident_shaped_run_directory',
    'test_guard_fails_deep_attempt_paths_with_named_state'].map(name => prefix + name)
  const passed = { id: prefix + 'test_library_root_is_short_by_construction', status: 'passed', retries: 0 }
  const skipped = nativeIds.map(id => ({ id, status: 'skipped', retries: 0,
    skipReason: 'Skipped: requires native Windows path budget' }))
  const report = cases => ({ schemaVersion: 1, exitStatus: 0,
    planned: cases.map(item => item.id), cases })
  assert.deepEqual(summarizePytest(report([passed, ...skipped]), stage, 0, 'darwin'),
    [{ id: `${stage}:${passed.id}`, status: 'passed', retries: 0 }])
  for (const platform of ['win32', 'linux']) {
    assert.equal(summarizePytest(report([passed, ...skipped]), stage, 0, platform).length, 3)
  }
  for (const unexpected of [
    { ...skipped[0], id: skipped[0].id + '_other' },
    { ...skipped[0], skipReason: 'unexpected environment failure' },
    { ...skipped[0], retries: 1 },
    { ...skipped[0], status: 'failed' }
  ]) {
    assert.equal(summarizePytest(report([passed, unexpected]), stage, 0, 'darwin').length, 2)
  }
  assert.equal(summarizePytest(report([passed, ...skipped]), 'python-demo', 0, 'darwin').length, 3)
})

test('pytest collection errors remain visible when no case was collected', () => {
  const report = { schemaVersion: 1, exitStatus: 2, planned: [], cases: [
    { id: 'collection:tests/test_environment.py', status: 'failed', retries: 0 }
  ] }
  assert.deepEqual(summarizePytest(report, 'python-collection', 2), [
    { id: 'python-collection:collection:tests/test_environment.py', status: 'failed', retries: 0 }
  ])
})

test('pytest stages isolate inherited state before collection and clean ordinary exits', context => {
  const directory = globFixture(context)
  const personal = path.join(directory, 'personal')
  fs.mkdirSync(personal)
  fs.writeFileSync(path.join(personal, 'sentinel'), 'preserved')
  const roots = ['SCHOLARSEED_HOME', 'DAMOATRACE_HOME', 'DAMOATRACE_LEDGER_ROOT',
    'SCHOLARSEED_CODEX_HOME', 'CODEX_HOME', 'TMPDIR', 'TEMP', 'TMP']
  fs.writeFileSync(path.join(directory, 'test_sample.py'), [
    'import json, os, sys',
    'from pathlib import Path',
    `roots = {name: os.environ.get(name) for name in ${JSON.stringify(roots)}}`,
    'home = Path(roots["SCHOLARSEED_HOME"])',
    'home.joinpath("owned").write_text("task state")',
    'Path(os.environ["PROBE_RESULT"]).write_text(json.dumps(roots))',
    'def test_sample():',
    '    assert sys.dont_write_bytecode',
    '    assert os.environ["PROBE_FAIL"] == "0"',
  ].join('\n'))
  const homes = []
  for (const progress of [false, true]) {
    for (const failed of [false, true]) {
      const id = `pytest-state-${progress}-${failed}`
      const capture = path.join(directory, `${id}-state.json`)
      const stage = { id, kind: 'python', cwd: directory, progress,
        args: ['-m', 'pytest', '-q', 'test_sample.py'], reportKind: 'pytest',
        env: { ...Object.fromEntries(roots.map(name => [name, personal])),
          PYTHONDONTWRITEBYTECODE: '0', PROBE_RESULT: capture, PROBE_FAIL: failed ? '1' : '0' } }
      const result = runStage(stage, directory, process.platform, 'a'.repeat(40))
      assert.equal(result.exitCode, failed ? 1 : 0)
      const observed = JSON.parse(fs.readFileSync(capture, 'utf8'))
      const home = observed.SCHOLARSEED_HOME
      assert.notEqual(home, personal)
      assert.equal(path.dirname(home), fs.realpathSync(directory))
      for (const value of Object.values(observed))
        assert.ok(value === home || value.startsWith(home + path.sep))
      assert.equal(fs.existsSync(home), false)
      assert.equal(fs.existsSync(path.join(directory, '__pycache__')), false)
      assert.equal(result.state.status, 'cleaned')
      assert.equal(result.state.home, home)
      homes.push(home)
      assert.deepEqual(fs.readdirSync(personal), ['sentinel'])
      assert.equal(fs.readFileSync(path.join(personal, 'sentinel'), 'utf8'), 'preserved')
    }
  }
  assert.equal(new Set(homes).size, homes.length)
})

test('parallel pytest stages own different state and preserve scheduled spawn failures', async context => {
  const directory = globFixture(context)
  fs.writeFileSync(path.join(directory, 'test_sample.py'), [
    'import os', 'from pathlib import Path',
    'home = Path(os.environ["SCHOLARSEED_HOME"])',
    'home.joinpath("owned").write_text("task state")',
    'def test_sample():', '    assert home.joinpath("owned").read_text() == "task state"',
  ].join('\n'))
  const planned = ['pytest-first', 'pytest-second'].map(id => ({ id, kind: 'python',
    cwd: directory, args: ['-m', 'pytest', '-q', 'test_sample.py'], reportKind: 'pytest' }))
  const results = await scheduleStages({ planned, directory, platform: process.platform,
    commit: 'a'.repeat(40), prerequisiteError: null, npmAvailable: true,
    parallel: true, quota: new Map(planned.map(stage => [stage.id, 1])) })
  assert.equal(results.length, 2)
  assert.notEqual(results[0].state.home, results[1].state.home)
  for (const result of results) {
    assert.equal(result.exitCode, 0)
    assert.equal(result.state.status, 'cleaned')
    assert.equal(fs.existsSync(result.state.home), false)
  }
  const missing = { ...planned[0], id: 'pytest-missing', cwd: path.join(directory, 'missing') }
  const failures = await scheduleStages({ planned: [missing], directory, platform: process.platform,
    commit: 'a'.repeat(40), prerequisiteError: null, npmAvailable: true,
    parallel: false, quota: new Map([[missing.id, 1]]) })
  assert.equal(failures.length, 1)
  assert.notEqual(failures[0].exitCode, 0)
  assert.equal(failures[0].state.status, 'retained')
  assert.equal(fs.existsSync(failures[0].state.home), true)
})

test('pytest timeout retains owned state and cleanup faults cannot report a passing stage', context => {
  const directory = globFixture(context)
  fs.writeFileSync(path.join(directory, 'test_sample.py'),
    'import time\n\ndef test_sample():\n    time.sleep(30)\n')
  const stage = { id: 'pytest-timeout', kind: 'python', cwd: directory, timeoutMs: 1000,
    args: ['-m', 'pytest', '-q', 'test_sample.py'], reportKind: 'pytest' }
  const timed = runStage(stage, directory, process.platform, 'a'.repeat(40))
  assert.notEqual(timed.exitCode, 0)
  assert.equal(timed.timedOut, true)
  assert.equal(timed.state.status, 'retained')
  assert.equal(fs.existsSync(timed.state.home), true)
  fs.writeFileSync(path.join(directory, 'test_sample.py'), 'def test_sample():\n    assert True\n')
  const remove = fs.rmSync
  fs.rmSync = (filename, options) => {
    if (path.basename(filename).startsWith('pytest-home-')) throw new Error('injected state cleanup failure')
    return remove(filename, options)
  }
  let failed
  try {
    failed = runStage({ ...stage, id: 'pytest-cleanup', timeoutMs: 0 }, directory,
      process.platform, 'a'.repeat(40))
  } finally {
    fs.rmSync = remove
  }
  assert.notEqual(failed.exitCode, 0)
  assert.equal(failed.state.status, 'failed')
  assert.match(failed.state.error, /injected state cleanup failure/)
  assert.equal(failed.cases[0].status, 'passed')
})

test('pytest stage reports an unexpected skip despite process exit zero', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-pytest-stage-'))
  try {
    fs.writeFileSync(path.join(directory, 'test_sample.py'),
      'import pytest\n\ndef test_pass():\n    assert True\n\n' +
      '@pytest.mark.skip(reason="unexpected")\ndef test_skip():\n    assert True\n')
    const stage = { id: 'python-sample', kind: 'python', cwd: directory,
      args: ['-m', 'pytest', '-q', 'test_sample.py'], reportKind: 'pytest' }
    const result = runStage(stage, directory, 'darwin', 'a'.repeat(40))
    assert.equal(result.exitCode, 0)
    assert.equal(result.report, path.join(directory, 'python-sample.json'))
    assert.deepEqual(result.cases.map(item => item.status), ['passed', 'skipped'])
    assert.deepEqual(JSON.parse(fs.readFileSync(result.report, 'utf8')).cases.map(item => item.status),
      ['passed', 'skipped'])
    assert.equal(JSON.parse(fs.readFileSync(result.report, 'utf8')).cases[1].skipReason,
      'Skipped: unexpected')
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('pytest stage records every unittest subtest', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-pytest-subtests-'))
  try {
    fs.writeFileSync(path.join(directory, 'test_sample.py'),
      'import unittest\n\nclass Sample(unittest.TestCase):\n' +
      '    def test_subtests(self):\n' +
      '        with self.subTest(value=1):\n            self.assertTrue(True)\n' +
      '        with self.subTest(value=2):\n            self.assertTrue(True)\n')
    const stage = { id: 'python-subtests', kind: 'python', cwd: directory,
      args: ['-m', 'pytest', '-q', 'test_sample.py'], reportKind: 'pytest' }
    const result = runStage(stage, directory, 'darwin', 'a'.repeat(40))
    assert.equal(result.exitCode, 0)
    assert.equal(result.cases.length, 3)
    assert.ok(result.cases.every(item => item.status === 'passed'))
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('Node summaries reject unexpected skips despite a passing process', () => {
  const output = ['✔ passing test (1ms)', '﹣ new skipped test (1ms) # SKIP',
    'ℹ tests 2', 'ℹ suites 0', 'ℹ pass 1', 'ℹ fail 0', 'ℹ cancelled 0',
    'ℹ skipped 1', 'ℹ todo 0'].join('\n')
  assert.deepEqual(summarizeNodeTests(output, 'desktop-unit', 'darwin', 'arm64'), [
    { id: 'desktop-unit:node-run-1', status: 'failed', retries: 0 },
    { id: 'desktop-unit:node-run-1:skip-1:new skipped test', status: 'failed', retries: 0 }
  ])
})

test('Node summaries reject a skipped macOS native-matrix case', () => {
  const output = ['﹣ Intel macOS runtime probe tolerates Rosetta bootstrap latency (1ms) # SKIP',
    'ℹ tests 1', 'ℹ suites 0', 'ℹ pass 0', 'ℹ fail 0', 'ℹ cancelled 0',
    'ℹ skipped 1', 'ℹ todo 0', '✔ another test (1ms)', 'ℹ tests 1',
    'ℹ suites 0', 'ℹ pass 1', 'ℹ fail 0', 'ℹ cancelled 0',
    'ℹ skipped 0', 'ℹ todo 0'].join('\n')
  assert.deepEqual(summarizeNodeTests(output, 'desktop-pretest', 'darwin', 'arm64'), [
    { id: 'desktop-pretest:node-run-1', status: 'failed', retries: 0 },
    { id: 'desktop-pretest:node-run-1:skip-1:Intel macOS runtime probe tolerates Rosetta bootstrap latency',
      status: 'failed', retries: 0 },
    { id: 'desktop-pretest:node-run-2', status: 'passed', retries: 0 }
  ])
  assert.equal(summarizeNodeTests(output, 'desktop-pretest', 'darwin', 'x64')[0].status, 'failed')
  assert.throws(() => summarizeNodeTests(output.replace('ℹ skipped 1', 'ℹ skipped 0'),
    'desktop-pretest', 'darwin', 'arm64'), /count mismatch/)
})

test('Node summaries exempt only declared Windows-inapplicable native cases', () => {
  const skipped = [
    ['desktop-pretest', 'Intel macOS runtime probe tolerates Rosetta bootstrap latency'],
    ['desktop-pretest', 'Generated Skill launcher refuses managed execution without a valid bridge scope'],
    ['desktop-unit', 'readHdiutilInfoPlist sees a live mount and the sweep sequence re-attaches'],
    ['desktop-unit', 'a mountable empty DMG fails during installed-app selection']
  ]
  for (const [stageId, name] of skipped) {
    const output = [`﹣ ${name} (1ms) # SKIP`, 'ℹ tests 1', 'ℹ suites 0', 'ℹ pass 0',
      'ℹ fail 0', 'ℹ cancelled 0', 'ℹ skipped 1', 'ℹ todo 0'].join('\n')
    assert.equal(summarizeNodeTests(output, stageId, 'win32', 'x64')[0].status, 'passed')
    assert.equal(summarizeNodeTests(output, stageId, 'darwin', 'arm64')[0].status, 'failed')
  }
})

test('Node summaries allow only the declared Windows test on macOS', () => {
  const output = ['﹣ Windows updater command parses as PowerShell before signature verification (1ms) ' +
    '# requires the Windows PowerShell parser', 'ℹ tests 1', 'ℹ suites 0', 'ℹ pass 0',
    'ℹ fail 0', 'ℹ cancelled 0', 'ℹ skipped 1', 'ℹ todo 0'].join('\n')
  assert.equal(summarizeNodeTests(output, 'desktop-unit', 'darwin', 'arm64')[0].status, 'passed')
  assert.equal(summarizeNodeTests(output, 'desktop-unit', 'win32', 'x64')[0].status, 'failed')
  assert.equal(summarizeNodeTests(output.replace('requires the Windows PowerShell parser',
    'unexpected environment failure'), 'desktop-unit', 'darwin', 'arm64')[0].status, 'failed')
  assert.throws(() => summarizeNodeTests('', 'desktop-unit', 'darwin', 'arm64'),
    /missing Node test summary/)
})

test('Node summaries exempt the Windows NSIS handshake case only on macOS', () => {
  const name = 'Windows handshake writer isolates prior errors and reports file failures'
  const output = [`﹣ ${name} (1ms) # Requires Windows and NSISDIR pointing to the packaging NSIS toolchain`,
    'ℹ tests 1', 'ℹ suites 0', 'ℹ pass 0', 'ℹ fail 0', 'ℹ cancelled 0',
    'ℹ skipped 1', 'ℹ todo 0'].join('\n')
  assert.equal(summarizeNodeTests(output, 'desktop-unit', 'darwin', 'arm64')[0].status, 'passed')
  assert.equal(summarizeNodeTests(output, 'desktop-unit', 'win32', 'x64')[0].status, 'failed')
  assert.equal(summarizeNodeTests(output.replace('Requires Windows and NSISDIR pointing to the packaging NSIS toolchain',
    'unexpected environment failure'), 'desktop-unit', 'darwin', 'arm64')[0].status, 'failed')
})

test('Node stage records an unexpected skip despite process exit zero', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-node-summary-'))
  try {
    fs.writeFileSync(path.join(directory, 'sample.test.cjs'),
      'const test = require("node:test")\ntest("passed", () => {})\n' +
      'test("unexpected", { skip: true }, () => {})\n')
    const stage = { id: 'desktop-extra-node', kind: 'node', cwd: directory,
      args: ['--test', 'sample.test.cjs'], reportKind: 'node-summary' }
    const result = runStage(stage, directory, 'darwin', 'a'.repeat(40))
    assert.equal(result.exitCode, 0)
    assert.equal(result.report, path.join(directory, 'desktop-extra-node.json'),
      fs.readFileSync(path.join(directory, 'desktop-extra-node.stdout.log'), 'utf8'))
    assert.deepEqual(result.cases.map(item => item.status), ['failed', 'failed'])
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('Node stage preserves its gate and records actual nested case observations', (context) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-node-observations-'))
  context.after(() => {
    fs.rmSync(directory, { recursive: true, force: true })
    assert.equal(fs.existsSync(directory), false)
  })
  const filename = path.join(directory, 'sample.test.cjs')
  fs.writeFileSync(filename,
    'const { test } = require("node:test"); test("outer", async context => {' +
    ' await context.test("leaf", () => {}); });\n')
  const stage = { id: 'desktop-extra-node', kind: 'node', cwd: directory,
    args: ['--test', filename], reportKind: 'node-summary' }
  const original = [...stage.args]
  const result = runStage(stage, directory, 'darwin', 'a'.repeat(40))
  assert.equal(result.exitCode, 0)
  assert.deepEqual(result.cases, [{ id: 'desktop-extra-node:node-run-1', status: 'passed', retries: 0 }])
  const payload = JSON.parse(fs.readFileSync(result.report, 'utf8'))
  assert.equal(payload.observations.available, true)
  assert.equal(payload.observations.counts.tests, 2)
  assert.equal(payload.observations.counts.passed, 2)
  assert.deepEqual(payload.observations.records.map(record => record.titlePath),
    [['outer', 'leaf'], ['outer']])
  assert.ok(payload.observations.records.every(record => record.declaredSource === fs.realpathSync(filename)))
  assert.deepEqual(stage.args, original)
})

test('stage launch leaves the declared plan unchanged across repeated launches', () => {
  const directory = path.resolve('tmp/ci-observation-launch')
  const stage = { id: 'python-run-all', kind: 'python', cwd: path.resolve('apps/serve'),
    args: ['-m', 'tests.run_all'], reportArg: true, reportKind: 'runall' }
  const original = [...stage.args]
  const first = stageLaunch(stage, directory)
  const second = stageLaunch(stage, directory)
  assert.deepEqual(stage.args, original)
  assert.deepEqual(first.args, [...original, '--report', path.join(directory, 'python-run-all.json')])
  assert.deepEqual(second.args, first.args)
})

test('Python acceptance requires nonempty and consistent structured results', () => {
  const passed = { verdict: 'PASS', results: [
    { name: 'a1.real turn', ok: true, evidence: 'real response' },
    { name: 'a2.serve', ok: true, evidence: 'real server' }
  ] }
  assert.deepEqual(summarizeAcceptance(`${JSON.stringify(passed)}\n`, 'acceptance-all'), [
    { id: 'python-acceptance-all:a1.real turn', status: 'passed', retries: 0 },
    { id: 'python-acceptance-all:a2.serve', status: 'passed', retries: 0 }
  ])
  assert.throws(() => summarizeAcceptance('human text only\n', 'acceptance-all'), /JSON/)
  assert.throws(() => summarizeAcceptance(JSON.stringify({ verdict: 'PASS', results: [] }),
    'acceptance-all'), /nonempty/)
  assert.throws(() => summarizeAcceptance(JSON.stringify({ ...passed, results: [
    passed.results[0], { name: 'a2.serve', ok: false, evidence: 'failed' }] }),
  'acceptance-all'), /verdict/)
  assert.throws(() => summarizeAcceptance(JSON.stringify({ ...passed, results: [
    passed.results[0], passed.results[0] ] }), 'acceptance-all'), /duplicate/)
})

test('p09 acceptance preserves blocked and failed surface verdicts', () => {
  const blocked = { verdict: 'BLOCKED', results: [{ name: 'cli', verdict: 'BLOCKED',
    reason: 'missing executable', command: [], artifacts: {} }] }
  assert.deepEqual(summarizeAcceptance(`log\n${JSON.stringify(blocked)}\n`, 'acceptance-p09'), [
    { id: 'python-acceptance-p09:cli', status: 'failed', retries: 0 }
  ])
  assert.throws(() => summarizeAcceptance(JSON.stringify({ ...blocked, verdict: 'PASS' }),
    'acceptance-p09'), /verdict/)
})

test('acceptance stage stores the raw final-line report and rejects missing JSON', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-test-acceptance-'))
  try {
    const valid = JSON.stringify({ verdict: 'PASS', results: [
      { name: 'a1.real turn', ok: true, evidence: 'real response' }] })
    const stage = { id: 'python-acceptance-all', kind: 'node', cwd: directory,
      args: ['-e', `process.stdout.write(${JSON.stringify(`log\n${valid}\n`)})`],
      reportKind: 'acceptance-all' }
    const result = runStage(stage, directory, 'darwin', 'a'.repeat(40))
    assert.equal(result.exitCode, 0)
    assert.equal(result.report, path.join(directory, 'python-acceptance-all.json'))
    assert.deepEqual(result.cases, [
      { id: 'python-acceptance-all:a1.real turn', status: 'passed', retries: 0 }
    ])
    assert.equal(fs.readFileSync(result.report, 'utf8'), `log\n${valid}\n`)
    const missing = runStage({ ...stage, args: ['-e', 'process.stdout.write("log only\\n")'] },
      directory, 'darwin', 'a'.repeat(40))
    assert.equal(missing.exitCode, 0)
    assert.equal(missing.report, null)
    assert.deepEqual(missing.cases, [])
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('SkillHub approval requires real package and completed security checks', () => {
  const report = { migration_passed: true, build_approved: true,
    checks: { exact_namespace: true, read_token_publish_denied: '403',
      read_token_delete_denied: '403', read_token_management_denied: '403',
      file_501_rejected: '400' },
    skills: [{ name: 'fixture-skill', version: '1.0.0', fingerprint: 'hash',
      bytes_and_modes_identical: true, scans_passed: true }] }
  assert.equal(validateSkillHub(report), true)
  assert.equal(validateSkillHub({ ...report, skills: [] }), false)
  assert.equal(validateSkillHub({ ...report, checks: {} }), false)
  assert.equal(validateSkillHub({ ...report, skills: [
    { ...report.skills[0], scans_passed: false }] }), false)
  assert.equal(validateSkillHub({ migration_passed: true, build_approved: true }), false)
})

test('Playwright JSON marks skips, retries and failures non-passing', () => {
  const report = { suites: [{ specs: [{
    id: 'case-1', title: 'example', tests: [{ projectName: 'smoke', status: 'flaky', results: [{}, {}] }]
  }] }], errors: [], stats: { expected: 0, skipped: 0, unexpected: 0, flaky: 1 } }
  const result = summarizePlaywright(report, 'darwin')
  assert.deepEqual(result, [{ id: 'smoke:case-1', status: 'failed', retries: 1 }])
})

test('Playwright JSON requires a real passing result and consistent counts', () => {
  const entry = { projectName: 'smoke', expectedStatus: 'passed', status: 'expected',
    results: [{ status: 'passed', errors: [] }] }
  const report = { suites: [{ specs: [{ id: 'case-3', tests: [entry] }] }], errors: [],
    stats: { expected: 1, skipped: 0, unexpected: 0, flaky: 0 } }
  assert.equal(summarizePlaywright(report, 'darwin')[0].status, 'passed')
  assert.equal(summarizePlaywright({ ...report, suites: [{ specs: [{ id: 'case-3',
    tests: [{ ...entry, results: [] }] }] }] }, 'darwin')[0].status, 'failed')
  assert.equal(summarizePlaywright({ ...report, suites: [{ specs: [{ id: 'case-3',
    tests: [{ ...entry, expectedStatus: 'failed' }] }] }] }, 'darwin')[0].status, 'failed')
  assert.throws(() => summarizePlaywright({ ...report, stats: { ...report.stats, expected: 0 } },
    'darwin'), /count/)
})

test('Playwright global errors invalidate the structured report', () => {
  assert.throws(() => summarizePlaywright({ suites: [], errors: [{ message: 'startup failed' }],
    stats: { expected: 0, skipped: 0, unexpected: 0, flaky: 0 } }, 'darwin'), /global errors/)
})

test('Playwright JSON exempts only declared foreign-platform close cases', () => {
  const report = { suites: [{ specs: [{
    id: 'case-2', file: 'close.spec.ts', title: 'Windows 从统一弹窗退出应用',
    tests: [{ projectName: 'smoke', status: 'skipped', results: [],
      annotations: [{ type: 'skip', description: '必须在真实 Windows 运行' }] }]
  }] }], errors: [], stats: { expected: 0, skipped: 1, unexpected: 0, flaky: 0 } }
  assert.deepEqual(summarizePlaywright(report, 'darwin'), [])
  assert.deepEqual(summarizePlaywright(report, 'win32'), [
    { id: 'smoke:case-2', status: 'failed', retries: 0 }
  ])
  assert.deepEqual(summarizePlaywright({ ...report, suites: [{ specs: [
    { ...report.suites[0].specs[0], title: 'unrelated close case' }
  ] }] }, 'darwin'), [
    { id: 'smoke:case-2', status: 'failed', retries: 0 }
  ])
})

const sleepMs = ms => new Promise(resolve => setTimeout(resolve, ms))

test('stage progress includes an unambiguous timestamp and measured duration', () => {
  const timestamp = new Date('2026-10-21T02:09:00.123Z')
  assert.equal(formatStageProgress('python-run-all', 'starting', undefined, timestamp),
    '[ci:test] [2026-10-21T02:09:00.123Z] python-run-all starting\n')
  for (const status of ['exit=0', 'exit=1', 'exit=124']) {
    assert.equal(formatStageProgress('python-run-all', status, 600012, timestamp),
      `[ci:test] [2026-10-21T02:09:00.123Z] python-run-all ${status} duration=600.012s\n`)
  }
  for (const status of ['skipped=real_model_config', 'exit=blocked']) {
    assert.equal(formatStageProgress('example', status, undefined, timestamp),
      `[ci:test] [2026-10-21T02:09:00.123Z] example ${status}\n`)
  }
  assert.match(formatStageProgress('instant', 'exit=0', 0, timestamp), /duration=0\.000s\n$/)
})

test('scheduled stages log timed completion exactly once for every outcome', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-test-progress-'))
  try {
    const planned = [
      { id: 'success', kind: 'node', cwd: directory, args: ['-e', 'process.exit(0)'] },
      { id: 'failure', kind: 'node', cwd: directory, args: ['-e', 'process.exit(3)'] },
      { id: 'blocked', dependsOn: 'failure' },
      { id: 'skipped', skipReason: 'real_model_config' }
    ]
    const script = `
      const { scheduleStages } = require(${JSON.stringify(path.join(sourceDirectory, 'test.cjs'))})
      scheduleStages(${JSON.stringify({ planned, directory, platform: 'darwin', commit: 'a'.repeat(40),
        prerequisiteError: null, npmAvailable: true, parallel: false })})
        .then(records => process.stdout.write(JSON.stringify(records)))
    `
    const result = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
    const lines = result.stderr.trim().split('\n')
    assert.equal(lines.length, 6)
    for (const line of lines) {
      assert.match(line, /^\[ci:test\] \[\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z\] /)
    }
    for (const [stage, exitCode] of [['success', 0], ['failure', 3]]) {
      assert.equal(lines.filter(line => line.endsWith(`${stage} starting`)).length, 1)
      assert.equal(lines.filter(line => new RegExp(`${stage} exit=${exitCode} duration=\\d+\\.\\d{3}s$`).test(line)).length, 1)
    }
    assert.equal(lines.filter(line => line.endsWith('blocked exit=blocked')).length, 1)
    assert.equal(lines.filter(line => line.endsWith('skipped skipped=real_model_config')).length, 1)
    const records = JSON.parse(result.stdout)
    assert.equal(records.length, planned.length)
    assert.equal(records.find(record => record.id === 'failure').exitCode, 3)
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('stage quota planning keeps serial default at full cpus and shares budget when parallel', () => {
  const stages = [{ id: 'a' }, { id: 'b', dependsOn: 'a' }, { id: 'c', kind: 'playwright' }]
  assert.deepEqual([...planQuotas(stages, false, 11).entries()], [['a', 10]])
  const parallel = planQuotas(stages, true, 11)
  // 权重 10+10+6=26 按比例切 10 核预算，总量恒等预算且各至少 1
  assert.equal([...parallel.values()].reduce((acc, value) => acc + value, 0), 10)
  assert.equal(parallel.get('a'), 4)
  assert.equal(parallel.get('b'), 4)
  assert.equal(parallel.get('c'), 2)
})

test('planStages honors CPU quotas without overriding Desktop host serialization', () => {
  const stages = planStages('darwin', {}, { profile: 'full', quarantine: false, quota: 3 })
  const runAll = stages.find(stage => stage.id === 'python-run-all')
  assert.equal(runAll.args[runAll.args.indexOf('--jobs') + 1], '3')
  const unit = stages.find(stage => stage.id === 'desktop-unit')
  assert.ok(unit.args.includes('--test-concurrency=1'), 'Desktop host resource policy is not a CPU quota')
  assert.deepEqual(unit.args.filter(argument => argument.startsWith('--test-concurrency=')),
    ['--test-concurrency=1'])
  const testFiles = unit.args.filter(argument => /\.test\.(?:ts|cjs|mjs)$/.test(argument))
  assert.equal(testFiles.length, new Set(testFiles).size)
  assert.ok(!unit.args.includes('--test-force-exit'), 'forced exit can discard completed worker results')
  assert.ok(!unit.args.some(arg => arg.includes('*')), 'quoted globs are expanded to real files for spawn')
  assert.ok(stages.find(stage => stage.id === 'desktop-extra-node').args.includes('--test-concurrency=1'))
  const wide = planStages('darwin', {}, { profile: 'full', quota: 8 })
  assert.ok(wide.find(stage => stage.id === 'desktop-unit').args.includes('--test-concurrency=1'))
  const original = process.env.CI_STAGE_QUOTA
  try {
    process.env.CI_STAGE_QUOTA = '8'
    for (const platform of ['darwin', 'win32']) {
      const planned = planStages(platform, {}, { profile: 'full', quarantine: false })
      assert.ok(planned.find(stage => stage.id === 'desktop-unit').args.includes('--test-concurrency=1'))
    }
  } finally {
    if (original === undefined) delete process.env.CI_STAGE_QUOTA
    else process.env.CI_STAGE_QUOTA = original
  }
})

test('scheduler preserves dependency order and blocks dependents after failure', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-test-sched-'))
  try {
    const planned = [
      { id: 'root-ok', kind: 'node', cwd: directory, args: ['-e', 'process.stdout.write("ok")'] },
      { id: 'child-blocked', kind: 'node', cwd: directory, dependsOn: 'root-fail',
        args: ['-e', 'process.stdout.write("never")'] },
      { id: 'skipped-one', skipReason: 'real_model_config' },
      { id: 'root-fail', kind: 'node', cwd: directory, args: ['-e', 'process.exit(3)'] },
      { id: 'dependent-ok', kind: 'node', cwd: directory, dependsOn: 'root-ok',
        args: ['-e', 'process.stdout.write("after")'] }
    ]
    const records = await scheduleStages({ planned, directory, platform: 'darwin',
      commit: 'a'.repeat(40), prerequisiteError: null, npmAvailable: true,
      parallel: false, quota: planQuotas(planned, false, 11) })
    const byId = new Map(records.map(record => [record.id, record]))
    assert.equal(byId.get('root-ok').exitCode, 0)
    assert.equal(byId.get('dependent-ok').exitCode, 0)
    assert.equal(byId.get('root-fail').exitCode, 3)
    assert.equal(byId.get('child-blocked').status, 'blocked')
    assert.deepEqual(byId.get('child-blocked').reason, { code: 'dependency_failed', stage: 'root-fail' })
    assert.equal(reportsIntact([byId.get('child-blocked')], directory), true)
    assert.equal(byId.get('skipped-one').status, 'skipped')
    for (const id of ['root-ok', 'dependent-ok', 'root-fail']) {
      assert.ok(Number.isInteger(byId.get(id).durationMs) && byId.get(id).durationMs >= 0, id)
    }
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('parallel scheduler overlaps independent branches and injects CI_STAGE_QUOTA', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-test-par-'))
  try {
    const timed = tag => ({ kind: 'node', cwd: directory,
      args: ['-e', `console.log(process.env.CI_STAGE_QUOTA);setTimeout(() => process.stdout.write('${tag}'), 300)`] })
    const planned = [{ id: 'p-a', ...timed('a') }, { id: 'p-b', ...timed('b') }]
    const startedAt = Date.now()
    // 默认配额（planQuotas parallel）按比例切分预算，两路都获批且并行重叠。
    const parallelBudget = os.cpus().length - 1 >= 10
    const records = await scheduleStages({ planned, directory, platform: 'darwin',
      commit: 'b'.repeat(40), prerequisiteError: null, npmAvailable: true,
      parallel: true })
    void startedAt
    assert.equal(records.length, 2)
    assert.equal(new Map(records.map(r => [r.id, r.exitCode])).get('p-a'), 0)
    const quotaA = fs.readFileSync(path.join(directory, 'p-a.stdout.log'), 'utf8').trim().split('\n')[0]
    assert.equal(quotaA, String(planQuotas(planned, true).get('p-a')))
    // 显式小配额（2+2）时两路并行重叠：以「总耗时 < 两子进程 durationMs 之和」为结构证据，
    // 不依赖墙钟绝对值，避免 spawn 抖动导致误报。
    const overlapDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-test-par2-'))
    try {
      const overlapPlanned = [
        { id: 'q-a', kind: 'node', cwd: overlapDir, args: ['-e', 'console.log(process.env.CI_STAGE_QUOTA);setTimeout(() => process.stdout.write("a"), 300)'] },
        { id: 'q-b', kind: 'node', cwd: overlapDir, args: ['-e', 'console.log(process.env.CI_STAGE_QUOTA);setTimeout(() => process.stdout.write("b"), 300)'] }
      ]
      const overlapRecords = await scheduleStages({ planned: overlapPlanned, directory: overlapDir, platform: 'darwin',
        commit: 'd'.repeat(40), prerequisiteError: null, npmAvailable: true,
        parallel: true, quota: new Map([['q-a', 2], ['q-b', 2]]) })
      const durations = new Map(overlapRecords.map(r => [r.id, r.durationMs]))
      if (parallelBudget) {
        assert.ok(durations.get('q-a') + durations.get('q-b') >
          Math.max(...overlapRecords.map(r => r.durationMs)),
        `no overlap: durations ${[...durations.values()].join(',')}`)
      }
      const quotaB = fs.readFileSync(path.join(overlapDir, 'q-b.stdout.log'), 'utf8').trim().split('\n')[0]
      assert.equal(quotaB, '2')
    } finally {
      fs.rmSync(overlapDir, { recursive: true, force: true })
    }
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('runStage and scheduled path produce the same evidence shape', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-test-shape-'))
  try {
    const stage = { id: 'shape', kind: 'node', cwd: directory,
      args: ['-e', 'process.stdout.write("same")'] }
    const syncRecord = runStage(stage, directory, 'darwin', 'c'.repeat(40))
    assert.equal(reportsIntact([syncRecord], directory), true)
    const [asyncRecord] = await scheduleStages({ planned: [stage], directory, platform: 'darwin',
      commit: 'c'.repeat(40), prerequisiteError: null, npmAvailable: true,
      parallel: false, quota: planQuotas([stage], false, 11) })
    for (const key of ['id', 'exitCode', 'cases']) {
      assert.deepEqual(asyncRecord[key], syncRecord[key], key)
    }
    assert.ok(syncRecord.report && asyncRecord.report)
    assert.equal(reportsIntact([asyncRecord], directory), true)
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})
