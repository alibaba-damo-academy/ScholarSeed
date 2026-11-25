import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import type { DomainNative } from '../../native/domains.cjs'
import {
  acquireDirectoryWriter,
  acquireDownloadPool,
  acquireFileHandoff,
  assertDirectoryOwnership,
} from './writer.ts'

test(
  'only one process owns a download profile; exit releases it without deleting the pool',
  {
    skip: !process.env.SCHOLARSEED_LEASE_LIBRARY,
  },
  (context) => {
    const library = process.env.SCHOLARSEED_LEASE_LIBRARY!
    const native = createRequire(import.meta.url)(library) as DomainNative
    const directory = realpathSync.native(mkdtempSync(join(tmpdir(), 'download-pool-')))
    context.after(() => rmSync(directory, { recursive: true, force: true }))
    const coordinator = join(directory, 'coordination')
    const root = join(directory, 'profile')
    const other = join(directory, 'other-profile')
    const probe = (target: string, quarantine = false) =>
      execFileSync(
        process.execPath,
        [
          '--experimental-transform-types',
          '--input-type=module',
          '-e',
          `
    import { createRequire } from 'node:module'
    import { execFileSync } from 'node:child_process'
    import { acquireDownloadPool } from ${JSON.stringify(new URL('./writer.ts', import.meta.url).href)}
    const native = createRequire(import.meta.url)(process.argv[1])
    try {
      let uncertain = false
      const ownedNative = Object.create(native, { release: {value(handle) {
        if (uncertain) throw Object.assign(new Error('uncertain release'), { code: 'ERR_LEASE_RELEASE' })
        return native.release(handle)
      }} })
      const owner = acquireDownloadPool(ownedNative, process.argv[2], process.argv[3])
      owner.check()
      if (process.argv[4] === 'uncertain') {
        uncertain = true
        try { owner.close() } catch (error) {
          if (error.code !== 'ERR_DOMAIN_RELEASE') throw error
          process.stdout.write(execFileSync(process.execPath, [...process.execArgv, ...process.argv.slice(1,4)], {encoding:'utf8', timeout:5000}))
        }
      } else process.stdout.write('owned')
    } catch (error) {
      process.stdout.write(error.code || error.message)
    }`,
          library,
          coordinator,
          target,
          quarantine ? 'uncertain' : 'normal',
        ],
        { encoding: 'utf8', timeout: 20_000 }
      )
    const first = acquireDownloadPool(native, coordinator, root)
    try {
      assert.equal(probe(root), 'ERR_LEASE_BUSY')
      assert.equal(probe(other), 'owned')
      if (process.platform === 'darwin') {
        const alias = join(directory, 'alias')
        symlinkSync(root, alias, 'dir')
        assert.notEqual(probe(alias), 'owned')
      }
    } finally {
      first.close()
    }
    assert.equal(probe(root), 'owned')
    assert.equal(probe(root, true), 'ERR_LEASE_BUSY')
    const next = acquireDownloadPool(native, coordinator, root)
    next.check()
    next.close()
  }
)

test('handoff rejects missing native support and identical roots before taking ownership', () => {
  const native = {} as DomainNative
  assert.throws(
    () => acquireFileHandoff(native, '/registry', '/source', '/destination'),
    /unsupported/
  )
  assert.throws(
    () => acquireFileHandoff({ ...native, copyAt() {} }, '/registry', '/source', '/source'),
    /distinct/
  )
})

test('uncertain handoff initialization blocks every subsequent writer admission', () => {
  let pins = 0
  const native = {
    copyAt() {},
    pin() {
      pins += 1
      if (pins > 1)
        throw Object.assign(new Error('uncertain initialization'), { code: 'ERR_LEASE_RELEASE' })
      return {}
    },
    release() {},
  } as unknown as DomainNative
  assert.throws(() => acquireFileHandoff(native, '/registry', '/source', '/destination'), {
    code: 'ERR_DOMAIN_RELEASE',
  })
  assert.throws(assertDirectoryOwnership, /requires process exit/)
  assert.throws(
    () => acquireDirectoryWriter(native, '/registry', '/other'),
    /requires process exit/
  )
  assert.throws(
    () => acquireFileHandoff(native, '/registry', '/source', '/other'),
    /requires process exit/
  )
  assert.equal(pins, 2)
})
