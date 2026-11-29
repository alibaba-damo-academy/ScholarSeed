import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { setupPreviewCache as setup } from './previewcache.fixture.ts'
import { stagedInstallerName } from './staging.ts'
import { PREVIEW_STATE_FILE, PREVIEW_STATE_SCHEMA } from './preview.ts'
import { writeJson } from './journal.ts'

test('cleanup rechecks the shared preview generation under its directory writer before deleting files', (t) => {
  const h = setup(t)
  const before = h.observe()
  writeJson(join(h.root, 'state', PREVIEW_STATE_FILE), {
    schema: PREVIEW_STATE_SCHEMA,
    source: 'fixture',
    generation: 'peer',
    scope: 'current-version',
  })
  assert.equal(h.discard(undefined, before), false)
  assert.deepEqual(h.policyReads, [false, true])
  assert.equal(existsSync(h.partial), true)
  assert.equal(existsSync(join(h.state, 'preparation.json')), true)
  assert.equal(h.cleared(), 0)
  assert.equal(h.discard(undefined, h.observe()), true)
  assert.equal(existsSync(h.partial), false)
})

test('preview cancellation removes partial payload without ready state and preserves unrelated files', (t) => {
  const h = setup(t)
  h.discard()
  assert.equal(existsSync(h.partial), false)
  assert.equal(existsSync(join(h.state, 'preparation.json')), false)
  assert.equal(readFileSync(join(h.cache, 'user-notes.txt'), 'utf8'), 'keep')
  assert.equal(existsSync(join(h.cache, 'install-owned.sh')), true)
})

test('preview cancellation clears an unclaimed ready record and its prepared application', (t) => {
  const h = setup(t)
  const payload = h.stage()
  const prepared = `${payload}.prepared`
  const mount = join(h.cache, 'mount-active')
  mkdirSync(prepared)
  mkdirSync(mount)
  writeFileSync(join(prepared, 'application.zip'), 'prepared archive')
  writeFileSync(join(mount, 'in-use'), 'keep')
  assert.equal(h.readRetained(), null)

  assert.equal(h.discard(), true)
  assert.equal(h.cleared(), 1)
  assert.equal(existsSync(h.ready), false)
  assert.equal(existsSync(payload), false)
  assert.equal(existsSync(prepared), false)
  assert.equal(existsSync(h.partial), true)
  assert.equal(readFileSync(join(mount, 'in-use'), 'utf8'), 'keep')
})

test('release cleanup is unchanged and committed handoff cannot be revoked', (t) => {
  const release = setup(t, false)
  release.discard()
  assert.equal(existsSync(release.partial), true)
  assert.equal(existsSync(join(release.state, 'preparation.json')), true)
  assert.equal(release.cleared(), 0)
  const committed = setup(t, true, true)
  const staged = committed.readRetained()
  assert.ok(staged?.archive)
  assert.equal(staged.path, staged.archive.path)
  assert.equal(readFileSync(staged.path).length, staged.archive.size)
  assert.equal(staged.archive.sha512, committed.retained.sha512)
  assert.deepEqual(committed.readRetained(committed.retained), staged)
  assert.equal(committed.readRetained({ ...committed.retained, build_number: 'next' }), null)
  assert.throws(committed.discard, /handoff/)
  assert.equal(existsSync(committed.partial), true)
  assert.throws(
    () => committed.discard({ ...committed.retained, sha512: 'b'.repeat(128) }),
    /handoff/
  )
  committed.discard(committed.retained)
  assert.equal(existsSync(committed.partial), true)
  assert.equal(existsSync(join(committed.state, 'preparation.json')), false)
  assert.equal(committed.cleared(), 0)
  const reopened = setup(t)
  writeJson(join(reopened.root, 'state', 'native-handoff.json'), {
    candidate: reopened.retained.id,
    version: reopened.retained.version,
    buildNumber: reopened.retained.build_number,
    state: 'downloaded',
    at: 1,
  })
  reopened.discard()
  assert.equal(existsSync(reopened.partial), true)
  assert.equal(reopened.cleared(), 0)
})

test('unreadable native handoff evidence preserves the staged payload', (t) => {
  const h = setup(t)
  const record = join(h.root, 'state', 'native-handoff.json')
  writeFileSync(record, '{"state":"downloaded"}')
  assert.throws(h.discard, /Invalid Squirrel handoff/)
  writeFileSync(record, ' '.repeat(4097))
  assert.throws(h.discard, /oversized record/)
  assert.equal(existsSync(h.partial), true)
  assert.equal(h.cleared(), 0)
})

test('preview payload cleanup preserves the existing active-mount protection', (t) => {
  const h = setup(t)
  mkdirSync(join(h.cache, 'mount-active'))
  writeFileSync(join(h.cache, 'mount-active', 'in-use'), 'keep')
  h.discard()
  assert.equal(existsSync(h.partial), true)
})

test('preview paths cannot clear same-version release payloads, records or recovery journals', (t) => {
  const h = setup(t)
  const releaseCache = join(h.root, 'cache', 'scholarseed-update')
  const releaseState = join(h.root, 'state')
  const shared = [
    join(releaseCache, stagedInstallerName('0.3.0', '202610200001', 'darwin')),
    join(releaseState, 'ready.json'),
    join(releaseState, 'preparation.json'),
    join(releaseState, 'squirrel.json'),
  ]
  for (const path of shared) writeFileSync(path, 'release-or-legacy')
  assert.equal(h.cache, join(h.cacheRoot, 'preview'))
  assert.ok(h.state.startsWith(join(releaseState, 'profiles')))
  assert.equal(h.ready, join(h.state, 'ready.json'))
  h.discard()
  for (const path of shared) assert.equal(readFileSync(path, 'utf8'), 'release-or-legacy')
  const release = setup(t, false)
  assert.equal(release.cache, release.cacheRoot)
  assert.ok(release.state.startsWith(join(release.root, 'state', 'profiles')))
  assert.equal(release.ready, join(release.state, 'ready.json'))
})

test('inactive lane pruning removes only stale artifacts owned by the same profile', async (t) => {
  const active = setup(t, true)
  const other = setup(t, false, false, 'other-profile', active.root)
  assert.notEqual(other.state, active.state)
  const payload = join(active.cacheRoot, 'scholarseed-0.3.0-202610200001.dmg')
  const prepared = payload + '.prepared'
  writeFileSync(payload, 'stale download')
  mkdirSync(prepared)
  for (const path of [payload, prepared, other.partial]) utimesSync(path, 0, 0)
  const mount = join(active.cacheRoot, 'mount-active')
  mkdirSync(mount)
  const owned = join(mount, 'mounted')
  writeFileSync(owned, 'mounted')
  await active.pruneInactive()
  assert.equal(existsSync(payload), true)
  rmSync(owned)
  await active.pruneInactive()
  assert.equal(existsSync(payload), false)
  assert.equal(existsSync(prepared), false)
  assert.equal(existsSync(other.partial), true)
  assert.equal(existsSync(active.partial), true)
})
