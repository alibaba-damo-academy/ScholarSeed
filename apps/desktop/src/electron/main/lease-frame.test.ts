import assert from 'node:assert/strict'
import { test } from 'node:test'

import { LEASE_FRAME, openLeaseFrame, sealLeaseFrame } from './lease-frame.ts'

const key = Buffer.alloc(32, 1)
const binding = Buffer.alloc(96, 2)
const kind = LEASE_FRAME.navigation
const payload = Buffer.from('synthetic navigation')
const frame = sealLeaseFrame(key, binding, kind, payload)

test('receiver rejects a frame from another lease, launch, or handshake', () => {
  for (const offset of [0, 16, 32, 64]) {
    const other = Buffer.from(binding)
    other[offset] ^= 1
    assert.throws(() => openLeaseFrame(key, other, kind, frame), /peer_rejected/)
  }
})

test('receiver rejects tampered data, incorrect proof, and incomplete frames', () => {
  const altered = Buffer.from(frame)
  altered[7] ^= 1
  assert.throws(() => openLeaseFrame(key, binding, kind, altered), /peer_rejected/)
  assert.throws(() => openLeaseFrame(Buffer.alloc(32), binding, kind, frame), /peer_rejected/)
  assert.throws(() => openLeaseFrame(key, binding, LEASE_FRAME.receipt, frame), /invalid_frame/)
  assert.throws(() => openLeaseFrame(key, binding, kind, frame.subarray(0, -1)), /invalid_frame/)
  assert.deepEqual(openLeaseFrame(key, binding, kind, frame), payload)
})
