import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import type { DomainNative } from '../../native/domains.cjs'
import { downloadPoolLockName, REGISTRY_DIRECTORY } from '../../native/registry.cjs'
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
    const coordinator = join(directory, REGISTRY_DIRECTORY)
    const root = join(directory, 'profile')
    const other = join(directory, 'other-profile')
    const probe = (
      target: string,
      mode: 'normal' | 'uncertain' | 'admission-failure' | 'sync-failure' = 'normal'
    ) =>
      execFileSync(
        process.execPath,
        [
          '--experimental-transform-types',
          '--input-type=module',
          '-e',
          `
    import assert from 'node:assert/strict'
    import { createRequire } from 'node:module'
    import { execFileSync } from 'node:child_process'
    import { dirname, join } from 'node:path'
    import { acquireDownloadPool } from ${JSON.stringify(new URL('./writer.ts', import.meta.url).href)}
    const native = createRequire(import.meta.url)(process.argv[1])
    const mode = process.argv[4]
    try {
      let uncertain = false
      const ownedNative = Object.create(native, { acquireAt: {value(...args) {
        if (mode === 'sync-failure' && args[1].endsWith('-admission-b'))
          throw Object.assign(new Error('injected sync failure'), {code:'ERR_LEASE_SYNC'})
        if (mode === 'admission-failure' && args[1] === process.argv[5]) {
          uncertain = true
          throw Object.assign(new Error('injected admission failure'), {code:'ERR_LEASE_BUSY'})
        }
        return native.acquireAt(...args)
      }}, release: {value(handle) {
        if (uncertain) throw Object.assign(new Error('uncertain release'), { code: 'ERR_LEASE_RELEASE' })
        return native.release(handle)
      }} })
      const owner = acquireDownloadPool(ownedNative, process.argv[2], process.argv[3])
      if (mode === 'sync-failure') assert.throws(() => owner.check(), {code: 'ERR_LEASE_SYNC'})
      else owner.check()
      if (mode === 'uncertain' || mode === 'sync-failure') {
        uncertain = mode === 'uncertain'
        assert.throws(() => owner.close(), {code: 'ERR_DOMAIN_RELEASE'})
        const peer = execFileSync(process.execPath, [...process.execArgv, ...process.argv.slice(1,4)], {encoding:'utf8', timeout:5000})
        process.stdout.write('peer: ' + peer)
      } else process.stdout.write('owned')
    } catch (error) {
      if (process.argv[4] === 'admission-failure') {
        assert.throws(
          () => acquireDownloadPool(native, process.argv[2], join(dirname(process.argv[3]), 'next-profile')),
          /requires process exit/
        )
        process.stdout.write(JSON.stringify({code: error.code, causes: error.errors.map(cause => cause.code)}))
      } else process.stdout.write(error.code || error.message)
    }`,
          library,
          mode === 'admission-failure' || mode === 'sync-failure'
            ? join(directory, 'injected-coordination')
            : coordinator,
          target,
          mode,
          downloadPoolLockName(target),
        ],
        { encoding: 'utf8', timeout: 20_000 }
      )
    const first = acquireDownloadPool(native, coordinator, root)
    const lockName = downloadPoolLockName(first.root)
    const poolSlot = () => {
      const database = new DatabaseSync(join(coordinator, 'registry.sqlite'), { readOnly: true })
      try {
        return database.prepare('SELECT name FROM slots WHERE name = ?').get(lockName)
      } finally {
        database.close()
      }
    }
    try {
      assert.equal(poolSlot()?.name, lockName)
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
    assert.equal(probe(root, 'uncertain'), 'peer: ERR_LEASE_BUSY')
    assert.equal(probe(root, 'sync-failure'), 'peer: ERR_LEASE_BUSY')
    assert.deepEqual(JSON.parse(probe(root, 'admission-failure')), {
      code: 'ERR_DOMAIN_RELEASE',
      causes: ['ERR_LEASE_BUSY', 'ERR_LEASE_RELEASE'],
    })
    const next = acquireDownloadPool(native, coordinator, root)
    next.check()
    next.close()
    assert.equal(poolSlot(), undefined)
  }
)

test(
  'a reserved download pool permits cold-start maintenance until it is used',
  { skip: !process.env.SCHOLARSEED_LEASE_LIBRARY },
  (context) => {
    const library = process.env.SCHOLARSEED_LEASE_LIBRARY!
    const native = createRequire(import.meta.url)(library) as DomainNative
    const directory = realpathSync.native(mkdtempSync(join(tmpdir(), 'download-startup-')))
    context.after(() => rmSync(directory, { recursive: true, force: true }))
    const coordinator = join(directory, REGISTRY_DIRECTORY)
    const home = join(directory, 'home')
    const pool = acquireDownloadPool(native, coordinator, join(home, 'profile', 'downloads'))
    const maintainHome = () => acquireDirectoryWriter(native, coordinator, home, true)
    try {
      const maintenance = maintainHome()
      try {
        assert.throws(() => pool.check(), { code: 'ERR_LEASE_BUSY' })
      } finally {
        maintenance.close()
      }
      pool.check()
      assert.throws(maintainHome, { code: 'ERR_LEASE_BUSY' })
    } finally {
      pool.close()
    }
    maintainHome().close()
  }
)

test(
  'a failed first-use barrier check releases tree locks but retains the download pool reservation',
  { skip: !process.env.SCHOLARSEED_LEASE_LIBRARY },
  (context) => {
    const library = process.env.SCHOLARSEED_LEASE_LIBRARY!
    const native = createRequire(import.meta.url)(library) as DomainNative
    const directory = realpathSync.native(mkdtempSync(join(tmpdir(), 'download-barrier-')))
    context.after(() => rmSync(directory, { recursive: true, force: true }))
    const coordinator = join(directory, REGISTRY_DIRECTORY)
    const home = join(directory, 'home')
    const root = join(home, 'pool')
    const index = join(coordinator, 'mutations-v1')
    const pool = acquireDownloadPool(native, coordinator, root)
    try {
      writeFileSync(index, '', { flag: 'wx' })
      assert.throws(() => pool.check(), { code: 'ERR_LEASE_DIRECTORY' })
      rmSync(index)
      acquireDirectoryWriter(native, coordinator, home, true).close()
      assert.throws(() => acquireDownloadPool(native, coordinator, root), {
        code: 'ERR_LEASE_BUSY',
      })
    } finally {
      pool.close()
    }
    const next = acquireDownloadPool(native, coordinator, root)
    try {
      next.check()
    } finally {
      next.close()
    }
  }
)

test(
  'a reserved download pool rejects a replacement directory on first use',
  { skip: !process.env.SCHOLARSEED_LEASE_LIBRARY || process.platform !== 'darwin' },
  (context) => {
    const library = process.env.SCHOLARSEED_LEASE_LIBRARY!
    const native = createRequire(import.meta.url)(library) as DomainNative
    const directory = realpathSync.native(mkdtempSync(join(tmpdir(), 'download-binding-')))
    context.after(() => rmSync(directory, { recursive: true, force: true }))
    const root = join(directory, 'profile')
    const pool = acquireDownloadPool(native, join(directory, REGISTRY_DIRECTORY), root)
    try {
      renameSync(root, join(directory, 'original'))
      mkdirSync(root)
      assert.throws(() => pool.check(), { code: 'ERR_DOMAIN_CHANGED' })
    } finally {
      pool.close()
    }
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
