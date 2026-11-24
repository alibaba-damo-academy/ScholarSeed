import assert from 'node:assert/strict'
import test from 'node:test'
import type { DomainNative } from '../../native/domains.cjs'
import { acquireDirectoryWriter, acquireFileHandoff, assertDirectoryOwnership } from './writer.ts'

test('uncertain handoff initialization blocks every subsequent writer admission', () => {
  let pins = 0
  const native = {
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
