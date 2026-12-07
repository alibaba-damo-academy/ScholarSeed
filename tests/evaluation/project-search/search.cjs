const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const { mkdirSync, writeFileSync, appendFileSync, realpathSync, mkdtempSync, readFileSync } = require('node:fs')
const { join, resolve, relative } = require('node:path')
const { classify, controls } = require('./checks.cjs')

const { createHash } = require('node:crypto')
const [sourceArg, revision, manifest, scope, recipe = join(__dirname, 'frozen.json')] = process.argv.slice(2)
assert.ok(['functional', 'tool-acceptance'].includes(scope), 'Invalid evaluation scope')
const source = realpathSync(sourceArg)
const desktop = join(source, 'apps/desktop')
const { _electron, expect } = require(join(desktop, 'node_modules/@playwright/test'))
const executablePath = require(join(desktop, 'node_modules/electron'))
const recipeBytes = readFileSync(recipe)
const builds = JSON.parse(recipeBytes)
assert.match(revision, /^[a-f0-9]{40}$/)
assert.ok(Object.hasOwn(builds, revision), 'Expected a frozen Desktop revision')
const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim()
assert.equal(git(source, 'rev-parse', 'HEAD'), revision)
assert.equal(git(source, 'status', '--porcelain', '--untracked-files=no'), '')
const assetRoot = resolve(__dirname, '../../..')
const parent = join(assetRoot, 'tmp/evaluation/project-search')
mkdirSync(parent, { recursive: true })
const evidence = mkdtempSync(join(parent, revision.slice(0, 8) + '-'))
// Serve creates a Unix socket beneath its home. Keep the macOS path short.
const isolation = mkdtempSync('/private/tmp/ss-eval-')
const side = revision.slice(0, 8)
console.log(evidence)
const { manifestSha256, electronSha256 } = builds[revision]
assert.equal(createHash('sha256').update(readFileSync(manifest)).digest('hex'), manifestSha256)
execFileSync('shasum', ['-a', '256', '-c', resolve(manifest)], { cwd: source, stdio: 'ignore' })
const electronDigest = createHash('sha256').update(readFileSync(executablePath)).digest('hex')
assert.equal(electronDigest, electronSha256)
writeFileSync(join(evidence, 'recipe.json'), recipeBytes)
writeFileSync(join(evidence, 'identity.json'), JSON.stringify({
  sourceCommit: revision, manifestSha256, electronSha256,
  revision, buildManifest: manifestSha256, electronDigest, recipeSha256: createHash('sha256').update(recipeBytes).digest('hex'), assetCommit: git(assetRoot, 'rev-parse', 'HEAD'),
  dirty: Boolean(git(assetRoot, 'status', '--porcelain')), isolation, replay: process.argv.slice(2),
}))
const windowProbe = join(evidence, 'window')
const record = (event, details = {}) => appendFileSync(join(evidence, side + '-run.jsonl'), JSON.stringify({ at: new Date().toISOString(), event, ...details }) + '\n')
const rows = Object.fromEntries(['search-button', 'search-shortcut', 'workbench-navigation', 'notification-reopen'].map(id => [id, { status: 'INSUFFICIENT' }]))
let active
const summary = () => writeFileSync(join(evidence, 'summary.json'), JSON.stringify(rows, null, 2))
function observe(expected, facts) {
  const observationStatus = classify(expected, facts)
  const row = { status: observationStatus, observationStatus, expected, facts }
  if (observationStatus === 'PASS' && scope === 'tool-acceptance') {
    try {
      row.controls = controls(expected, facts)
    } catch (error) {
      row.status = 'FAIL'
      row.controls = { status: 'FAIL', reason: String(error.message ?? error) }
      rows[active] = row
      summary()
      throw error
    }
  }
  rows[active] = row
  summary()
  assert.equal(observationStatus, 'PASS')
}
summary()
const files = [
  { name: 'OrbitPilot-F7B-button.md', heading: 'OrbitPilot F7B Button Target' },
  { name: 'OrbitPilot-F7B-shortcut.md', heading: 'OrbitPilot F7B Shortcut Target' },
]
const projectName = 'OrbitPilot-F7B'
const controlName = 'OrbitPilot-Control'
const workspace = join(isolation, 'workspace')
let application
let processHandle
let page

async function main() {
  execFileSync('swiftc', [join(__dirname, 'window.swift'), '-o', windowProbe])
  mkdirSync(workspace, { recursive: true })
  const profile = join(isolation, 'profile')
  mkdirSync(profile)
  writeFileSync(join(profile, 'renderer-preferences.json'), JSON.stringify({
    language: 'zh', storageFirstLaunchSeen: true,
    onboarding: { seen: { home: true, project: true, globalLib: true, pdf: true } },
  }))
  const args = ['.', '--user-data-dir=' + join(isolation, 'profile')]
  const overrides = {
    SCHOLARSEED_HOME: join(isolation, 'home'),
    SCHOLARSEED_CODEX_HOME: join(isolation, 'home/codex'),
    SCHOLARSEED_DEFAULT_WORKSPACE: workspace,
    SCHOLARSEED_REPO: source,
    SCHOLARSEED_PYTHON: join(source, '.venv/bin/python'),
  }
  record('launch', { executablePath, args, cwd: desktop, overrides })
  application = await _electron.launch({ executablePath, args, cwd: desktop, env: { ...process.env, ...overrides }, timeout: 90000 })
  processHandle = application.process()
  processHandle.stdout?.on('data', chunk => appendFileSync(join(evidence, side + '-desktop.log'), chunk))
  processHandle.stderr?.on('data', chunk => appendFileSync(join(evidence, side + '-desktop.log'), chunk))
  const identity = await application.evaluate(({ app }) => ({
    pid: process.pid, executable: process.execPath, appPath: app.getAppPath(),
    name: app.getName(), version: app.getVersion(), electron: process.versions.electron,
    home: process.env.SCHOLARSEED_HOME, profile: app.getPath('userData'),
  }))
  assert.equal(identity.pid, processHandle.pid)
  assert.equal(identity.appPath, desktop)
  assert.equal(identity.profile, realpathSync(join(isolation, 'profile')))
  record('identity', identity)

  const deadline = Date.now() + 90000
  while (Date.now() < deadline) {
    page = application.windows().find(candidate => /^http:\/\/(127\.0\.0\.1|localhost):/.test(candidate.url()))
    if (page) break
    await new Promise(done => setTimeout(done, 250))
  }
  assert.ok(page, 'Desktop product renderer never appeared')
  const window = await application.browserWindow(page)
  const focus = async () => {
    await application.evaluate(({ app }) => app.focus({ steal: true }))
    await window.evaluate(win => { win.show(); win.focus() })
    await page.bringToFront()
  }
  await focus()
  record('window', await window.evaluate(win => ({ id: win.id, title: win.getTitle(), url: win.webContents.getURL(), visible: win.isVisible(), focused: win.isFocused(), bounds: win.getBounds() })))
  const screenshot = async (step) => {
    const base = join(evidence, side + '-' + step)
    await focus()
    await page.screenshot({ path: base + '-renderer.png' })
    let os
    for (let attempt = 0; attempt < 5; attempt++) {
      os = JSON.parse(execFileSync(windowProbe, [String(identity.pid)], { encoding: 'utf8' }))
      if (os.frontmostPID === identity.pid) break
      await focus()
    }
    record('native-window', { step, ...os })
    assert.ok(os.screenRecordingAllowed, 'Screen Recording permission is required for native window evidence')
    assert.equal(os.frontmostPID, identity.pid, 'Desktop lost foreground')
    const primary = os.windows[0]
    assert.ok(primary?.kCGWindowNumber, 'No visible macOS window')
    execFileSync('/usr/sbin/screencapture', ['-x', '-l', String(primary.kCGWindowNumber), base + '.png'])
    assert.ok(readFileSync(base + '.png').subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')), 'Missing native PNG')
  }
  page.setDefaultTimeout(20000)
  const id = name => page.getByTestId(name)
  const landing = id('landing-dialog')
  await page.addLocatorHandler(landing, () => id('landing-skip').click(), { times: 1 })
  await id('workbench-shell').waitFor({ state: 'visible', timeout: 60000 })
  const home = async () => {
    if (await id('home-project-create-top').isVisible()) return
    const projectHome = id('project-navigation-home')
    if (await projectHome.isVisible()) await projectHome.click()
    else await id('activity-home').click()
  }
  async function create(name) {
    await home()
    await id('home-project-create-top').click()
    await id('project-create-name').fill(name)
    const committed = page.waitForResponse(async response => response.url().includes('/api/content/operations/') &&
      response.ok() && (await response.json()).state === 'succeeded')
    await id('project-create').click()
    const { result } = await (await committed).json()
    assert.equal(result.name, name)
    assert.ok(relative(workspace, realpathSync(result.root)).split('/')[0] !== '..', result.root)
    record('project', { name, id: result.id, root: result.root })
    await expect(id('project-navigation-selector')).toContainText(name)
    return result
  }
  const target = await create(projectName)
  const control = await create(controlName)
  for (const project of [target, control]) {
    const resources = join(project.root, 'resources')
    mkdirSync(resources, { recursive: true })
    for (const { name, heading } of files) {
      writeFileSync(join(resources, name), '# ' + (project === target ? heading : 'Outside project control') + '\n\nProject scope test.\n')
    }
  }
  await page.reload()
  await home()
  await id('home-project-' + projectName).click()
  const button = id('project-search')
  await button.waitFor({ state: 'visible' })
  await screenshot('start')
  for (const [index, entry] of ['button', 'shortcut'].entries()) {
    active = 'search-' + entry
    const { name, heading } = files[index]
    const input = id('global-search-input')
    await input.waitFor({ state: 'hidden' })
    const tab = page.getByRole('tab', { name, exact: true })
    assert.equal(await tab.count(), 0)
    record('entry', { entry, query: name, expectedProject: target.id, expectedFile: 'resources/' + name })
    if (entry === 'button') await button.click()
    else await page.keyboard.press('Meta+k')
    await input.waitFor({ state: 'visible' })
    const search = page.waitForResponse(response => {
      const url = new URL(response.url())
      return url.pathname === '/api/search' && url.searchParams.get('q') === name
    })
    await input.fill(name)
    const response = await search
    const projectId = new URL(response.url()).searchParams.get('project')
    assert.equal(projectId, target.id)
    assert.equal(response.status(), 200)
    const result = await response.json()
    assert.deepEqual(result.hits.filter(hit => hit.domain === 'resource').map(hit => hit.id), ['resources/' + name])
    const hit = id('search-hit-resource-resources/' + name)
    await hit.waitFor({ state: 'visible' })
    record('hit', { entry, query: await input.inputValue(), project: projectId, payload: result.hits.map(({ id, domain, title }) => ({ id, domain, title })) })
    await screenshot(entry + '-result')
    await hit.click()
    await input.waitFor({ state: 'hidden' })
    await page.getByRole('tab', { name, exact: true, selected: true }).waitFor({ state: 'visible' })
    const documentHeading = page.locator('[data-testid="markdown-visual-editor"]:visible, [data-testid="markdown-preview"]:visible').getByRole('heading').first()
    await documentHeading.waitFor({ state: 'visible' }).catch(error => {
      if (error.name !== 'TimeoutError') throw error
    })
    await screenshot(entry + '-destination')
    observe({ file: 'resources/' + name, heading, projectId: target.id }, {
      file: result.hits.find(hit => hit.domain === 'resource').id,
      heading: (await documentHeading.allInnerTexts())[0],
      projectId,
    })
  }
  active = 'workbench-navigation'
  await home()
  await id('home-project-' + target.name).waitFor()
  await id('home-project-' + target.name).click()
  const selector = id('project-navigation-selector')
  await selector.waitFor()
  const selected = await selector.innerText()
  assert.ok(selected.includes(target.name), selected)
  await screenshot('project-return')
  observe({ selected: target.name }, { selected: selected.trim(), projectId: target.id })

  active = 'notification-reopen'
  async function surface(testId) {
    let found
    await expect.poll(async () => {
      for (const candidate of page.context().pages()) {
        if (await candidate.getByTestId(testId).isVisible()) {
          found = candidate
          return true
        }
      }
      return false
    }).toBe(true)
    return found
  }
  async function notifications() {
    await id('activity-account').click()
    const menu = await surface('account-menu-settings')
    await menu.getByTestId('account-menu-settings').click()
    const settings = await surface('account-settings-nav-notifications')
    await settings.getByTestId('account-settings-nav-notifications').click()
    return settings
  }
  const settings = await notifications()
  const sound = settings.getByTestId('notification-sound')
  const before = await sound.isChecked()
  await sound.press('Space')
  await expect(sound).toBeChecked({ checked: !before })
  await expect.poll(() => JSON.parse(readFileSync(join(isolation, 'profile/renderer-preferences.json'))).soundAlerts).toBe(!before)
  await settings.getByRole('button', { name: /^(关闭|Close)$/ }).click()
  await expect.poll(async () =>
    settings.isClosed() || !(await settings.getByTestId('account-settings-shell').isVisible().catch(error => {
      if (settings.isClosed()) return false
      throw error
    }))
  ).toBe(true)
  const reopened = await notifications()
  const after = await reopened.getByTestId('notification-sound').isChecked()
  await reopened.screenshot({ path: join(evidence, 'notification-reopened.png') })
  assert.equal(after, !before)
  observe({ saved: !before, reopened: !before }, {
    before, saved: JSON.parse(readFileSync(join(isolation, 'profile/renderer-preferences.json'))).soundAlerts,
    reopened: after,
  })
}

main().catch(async error => {
  if (active && error.code === 'ERR_ASSERTION' && !rows[active].facts) {
    rows[active] = { status: 'FAIL', reason: error.message }
  }
  summary()
  record('error', { error: String(error.stack || error) })
  console.error(error)
  if (page) {
    await page.screenshot({ path: join(evidence, side + '-failure.png'), timeout: 4000 }).catch(() => {})
    const snapshot = await page.locator('body').ariaSnapshot({ timeout: 4000 }).catch(() => '')
    writeFileSync(join(evidence, side + '-failure.txt'), snapshot)
  }
  process.exitCode = 1
}).finally(async () => {
  if (application && processHandle) {
    const pid = processHandle.pid
    if (processHandle.exitCode === null && processHandle.signalCode === null) {
      const timeout = setTimeout(() => processHandle.kill('SIGTERM'), 12000)
      try { await application.close() } catch (error) {
        record('close-error', { pid, error: String(error) })
        if (processHandle.exitCode === null && processHandle.signalCode === null) processHandle.kill('SIGTERM')
      } finally { clearTimeout(timeout) }
    }
    record('closed', { pid, exitCode: processHandle.exitCode, signal: processHandle.signalCode })
  }
})
