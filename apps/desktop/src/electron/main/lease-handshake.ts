import { randomBytes, type KeyObject } from 'node:crypto'

import { parseLeaseBootstrap } from './lease-bootstrap.ts'
import { LEASE_FRAME, openLeaseFrame, sealLeaseFrame } from './lease-frame.ts'
import { verifyLaunchProof } from './lease-proof.ts'

const NONCE_BYTES = 32
const FRAME_OVERHEAD = 39
const PROOF_BYTES = 80

export interface LeasePipe {
  readExactly(bytes: number): Promise<Buffer>
  write(bytes: Buffer): Promise<void>
}

// The caller bounds the lifetime of the entire handshake and closes the pipe on failure.
export async function authenticateLeasePipe(pipe: LeasePipe, raw: Buffer, issuer: KeyObject) {
  const { lease, launch, key } = parseLeaseBootstrap(raw)
  const nonce = randomBytes(NONCE_BYTES)
  await pipe.write(nonce)
  const workerNonce = await pipe.readExactly(NONCE_BYTES)
  const binding = Buffer.concat([lease, launch, nonce, workerNonce])
  openLeaseFrame(key, binding, LEASE_FRAME.workerProof, await pipe.readExactly(FRAME_OVERHEAD))
  const proof = openLeaseFrame(
    key,
    binding,
    LEASE_FRAME.launchProof,
    await pipe.readExactly(FRAME_OVERHEAD + PROOF_BYTES)
  )
  const issued = Number(proof.readBigUInt64BE())
  const expires = Number(proof.readBigUInt64BE(8))
  if (!verifyLaunchProof(issuer, raw, nonce, issued, expires, proof.subarray(16))) {
    throw new Error('peer_rejected')
  }
  await pipe.write(sealLeaseFrame(key, binding, LEASE_FRAME.clientProof, Buffer.alloc(0)))
  return { key, binding }
}

const ATTEMPT_BYTES = 16
const HEADER_BYTES = 7
const TAG_BYTES = 32
const DELIVERED = Buffer.from('navigation_delivered', 'ascii')
const MAX_RECEIPT_CODE_BYTES = 32

export async function deliverLeaseNavigation(
  pipe: LeasePipe,
  session: Awaited<ReturnType<typeof authenticateLeasePipe>>,
  navigation: URL
): Promise<void> {
  if (
    navigation.origin !== 'https://scholarseed.damo.alibaba.com' ||
    navigation.pathname !== '/web/login.html' ||
    navigation.username ||
    navigation.password ||
    navigation.hash ||
    navigation.searchParams.getAll('state').length !== 1 ||
    !navigation.searchParams.get('state')
  )
    throw new Error('navigation_rejected')

  const attempt = randomBytes(ATTEMPT_BYTES)
  const { key, binding } = session
  await pipe.write(
    sealLeaseFrame(
      key,
      binding,
      LEASE_FRAME.navigation,
      Buffer.concat([attempt, Buffer.from(navigation.href, 'utf8')])
    )
  )
  const header = await pipe.readExactly(HEADER_BYTES)
  const bytes = header.readUInt16BE(5)
  if (bytes <= ATTEMPT_BYTES || bytes > ATTEMPT_BYTES + MAX_RECEIPT_CODE_BYTES)
    throw new Error('invalid_frame')
  const frame = Buffer.concat([header, await pipe.readExactly(bytes + TAG_BYTES)])
  const receipt = openLeaseFrame(key, binding, LEASE_FRAME.receipt, frame)
  if (!attempt.equals(receipt.subarray(0, ATTEMPT_BYTES))) throw new Error('attempt_conflict')
  if (!DELIVERED.equals(receipt.subarray(ATTEMPT_BYTES))) throw new Error('navigation_rejected')
}
