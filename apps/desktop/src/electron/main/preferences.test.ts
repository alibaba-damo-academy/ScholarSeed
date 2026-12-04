import assert from 'node:assert/strict'
import { copyFile, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build, type Plugin } from 'esbuild'
import { _electron } from '@playwright/test'
import { createPackageWithOptions } from '@electron/asar'
import type { RendererPreferences } from '../../common/contracts/preferences.ts'
import { PREFERENCE_DIAGNOSTIC_PREFIX } from '../../common/diagnostics/preferences.ts'

const DESKTOP = fileURLToPath(new URL('../../../', import.meta.url))

interface PreferenceFixture {
  ready: Promise<void>
  load(): RendererPreferences
  save(value: unknown): Promise<RendererPreferences>
  automation(enabled: boolean): Promise<RendererPreferences>
  corrupt(): void
  diagnostics: string[]
}

for (const mode of ['directory', 'asar'] as const)
  test(
    `${mode}: CDP preferences survive real file restarts and stale renderer saves cannot revive opt-out`,
    { timeout: 30_000 },
    async () => {
      const temporary = await realpath(await mkdtemp(join(tmpdir(), 'browser-preferences-')))
      await mkdir(join(temporary, 'profile'))
      const source = join(temporary, 'app')
      await mkdir(source)
      const entry = join(source, 'main.cjs')
      await copyFile(resolve(DESKTOP, 'out/main/lease.node'), join(source, 'lease.node'))
      const isolation: Plugin = {
        name: 'isolated-writer-account',
        setup(bundle) {
          bundle.onResolve({ filter: /^node:os$/ }, (args) =>
            args.importer === join(DESKTOP, 'src/electron/main/writer.ts')
              ? { path: 'writer-account', namespace: 'fixture' }
              : undefined
          )
          bundle.onLoad({ filter: /^writer-account$/, namespace: 'fixture' }, () => ({
            contents: `export const userInfo = () => ({ homedir: ${JSON.stringify(temporary)} })`,
          }))
        },
      }
      await build({
        entryPoints: [join(DESKTOP, 'src/electron/main/persistor.ts')],
        outfile: join(source, 'persistor.js'),
        platform: 'node',
        format: 'cjs',
        bundle: true,
        external: ['./lease.node'],
        plugins: [isolation],
      })
      await build({
        stdin: {
          contents: `
      import { app, BrowserWindow } from 'electron'
      import { writeFileSync } from 'node:fs'
      import { join } from 'node:path'
      import { loadRendererPreferences, saveRendererPreferences, saveBrowserAutomationPreference } from './src/electron/main/preferences.ts'
      import { PreferenceDiagnostics } from './src/common/diagnostics/preferences.ts'
      import { selectStorage, publishStorage } from './src/electron/main/storage.ts'
      app.setPath('userData', ${JSON.stringify(join(temporary, 'profile'))})
      const unexpectedPointer = () => { throw Error('Unexpected pointer') }
      publishStorage(selectStorage('preferences-probe', {
        pin: unexpectedPointer, readAt: unexpectedPointer, release: unexpectedPointer
      }))
      globalThis.ready = app.whenReady().then(() => { new BrowserWindow({ show: false }) })
      globalThis.load = loadRendererPreferences
      globalThis.diagnostics = []
      globalThis.save = (value) => saveRendererPreferences(value, new PreferenceDiagnostics('main', (line) => globalThis.diagnostics.push(line)))
      globalThis.automation = saveBrowserAutomationPreference
      globalThis.corrupt = () => writeFileSync(join(app.getPath('userData'), 'renderer-preferences.json'), '{invalid')
    `,
          resolveDir: DESKTOP,
        },
        outfile: entry,
        platform: 'node',
        format: 'cjs',
        bundle: true,
        external: ['electron', './lease.node'],
        plugins: [isolation],
      })
      let launchEntry = entry
      if (mode === 'asar') {
        await writeFile(join(source, 'package.json'), JSON.stringify({ main: 'main.cjs' }))
        launchEntry = join(temporary, 'app.asar')
        await createPackageWithOptions(source, launchEntry, { unpack: '*.node' })
      }
      const environment = Object.fromEntries(
        Object.entries(process.env).filter(
          (entry): entry is [string, string] => entry[1] !== undefined
        )
      )
      delete environment.ELECTRON_RUN_AS_NODE
      environment.SCHOLARSEED_HOME = join(temporary, 'home')
      let application: Awaited<ReturnType<typeof _electron.launch>> | null = null
      try {
        application = await _electron.launch({ args: [launchEntry], env: environment })
        const first = await application.evaluate(async () => {
          const fixture = globalThis as unknown as PreferenceFixture
          await fixture.ready
          const initial = fixture.load()
          await fixture.automation(false)
          const saved = await fixture.save({ ...initial, theme: 'dark' })
          return {
            initial: initial.browserAutomationEnabled,
            enabled: saved.browserAutomationEnabled,
            theme: saved.theme,
          }
        })
        assert.deepEqual(first, { initial: true, enabled: false, theme: 'dark' })
        const writeDiagnostics = await application.evaluate(() => {
          const fixture = globalThis as unknown as PreferenceFixture
          return fixture.diagnostics
        })
        const completedWrite = writeDiagnostics
          .map((line) => JSON.parse(line.slice(PREFERENCE_DIAGNOSTIC_PREFIX.length)))
          .find((record) => record.stage === 'write-detail' && record.operation === 'complete')
        assert.ok(completedWrite)
        assert.equal(completedWrite.result, 'completed')
        assert.equal(completedWrite.published, true)
        assert.equal(completedWrite.runtime.platform, process.platform)
        assert.ok(completedWrite.runtime.electron)
        assert.ok(completedWrite.runtime.pid > 0)
        assert.ok(completedWrite.elapsedMs >= 0)
        assert.doesNotMatch(writeDiagnostics.join(''), /profile|renderer-preferences\.json/)
        await application.close()
        application = await _electron.launch({ args: [launchEntry], env: environment })
        const restarted = await application.evaluate(async () => {
          const fixture = globalThis as unknown as PreferenceFixture
          await fixture.ready
          const restored = fixture.load()
          await fixture.automation(true)
          return { enabled: restored.browserAutomationEnabled, theme: restored.theme }
        })
        assert.deepEqual(restarted, { enabled: false, theme: 'dark' })
        await application.close()
        application = await _electron.launch({ args: [launchEntry], env: environment })
        assert.equal(
          await application.evaluate(async () => {
            const fixture = globalThis as unknown as PreferenceFixture
            await fixture.ready
            return fixture.load().browserAutomationEnabled
          }),
          true
        )
        const corrupted = await application.evaluate(async () => {
          const fixture = globalThis as unknown as PreferenceFixture
          fixture.corrupt()
          const enabled = fixture.load().browserAutomationEnabled
          let rejected = false
          try {
            await fixture.automation(true)
          } catch {
            rejected = true
          }
          let saveRejected = false
          try {
            await fixture.save({ language: 'en' })
          } catch {
            saveRejected = true
          }
          return { enabled, rejected, saveRejected, diagnostics: fixture.diagnostics }
        })
        assert.equal(corrupted.enabled, false)
        assert.equal(corrupted.rejected, true)
        assert.equal(corrupted.saveRejected, true)
        assert.ok(
          corrupted.diagnostics.some(
            (line) => line.includes('"stage":"read"') && line.includes('"name":"SyntaxError"')
          )
        )
        assert.doesNotMatch(
          corrupted.diagnostics.join(''),
          /invalid|profile|renderer-preferences\.json/
        )
      } finally {
        await application?.close()
        await rm(temporary, { recursive: true, force: true })
      }
    }
  )
