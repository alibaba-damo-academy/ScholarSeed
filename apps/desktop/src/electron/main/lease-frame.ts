import { createHmac, timingSafeEqual } from 'node:crypto'

const MAGIC = Buffer.from('DHL1', 'ascii')
const HEADER_BYTES = 7
const TAG_BYTES = 32
const KEY_BYTES = 32
const BINDING_BYTES = 96
const MAX_PAYLOAD = 8192

export const LEASE_FRAME = {
  workerProof: 1,
  clientProof: 2,
  navigation: 3,
  receipt: 4,
  launchProof: 5,
} as const
type Kind = (typeof LEASE_FRAME)[keyof typeof LEASE_FRAME]

function tag(key: Buffer, binding: Buffer, body: Buffer): Buffer {
  if (key.length !== KEY_BYTES || binding.length !== BINDING_BYTES)
    throw new Error('binding_mismatch')
  return createHmac('sha256', key).update(binding).update(body).digest()
}

export function sealLeaseFrame(key: Buffer, binding: Buffer, kind: Kind, payload: Buffer): Buffer {
  if (payload.length > MAX_PAYLOAD) throw new Error('invalid_frame')
  const header = Buffer.alloc(HEADER_BYTES)
  MAGIC.copy(header)
  header.writeUInt8(kind, MAGIC.length)
  header.writeUInt16BE(payload.length, MAGIC.length + 1)
  const body = Buffer.concat([header, payload])
  return Buffer.concat([body, tag(key, binding, body)])
}

export function openLeaseFrame(
  key: Buffer,
  binding: Buffer,
  expected: Kind,
  frame: Buffer
): Buffer {
  const size = frame.length - HEADER_BYTES - TAG_BYTES
  if (
    size < 0 ||
    size > MAX_PAYLOAD ||
    !frame.subarray(0, MAGIC.length).equals(MAGIC) ||
    frame.readUInt8(MAGIC.length) !== expected ||
    frame.readUInt16BE(MAGIC.length + 1) !== size
  ) {
    throw new Error('invalid_frame')
  }
  const body = frame.subarray(0, HEADER_BYTES + size)
  if (!timingSafeEqual(tag(key, binding, body), frame.subarray(body.length)))
    throw new Error('peer_rejected')
  return body.subarray(HEADER_BYTES)
}
