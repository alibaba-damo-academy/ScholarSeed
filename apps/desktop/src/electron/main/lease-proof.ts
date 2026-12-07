import { createHash, type KeyObject, verify } from 'node:crypto'

const DOMAIN = Buffer.from('DeviceHub/19445/launch-proof/v1\0', 'ascii')
const MAX_VALIDITY_SECONDS = 60
const MAX_BOOTSTRAP_BYTES = 256
const LINE_FEED = 10
const NONCE_BYTES = 32
const SIGNATURE_BYTES = 64

export function verifyLaunchProof(
  trustedKey: KeyObject,
  bootstrap: Buffer,
  clientNonce: Buffer,
  issued: number,
  expires: number,
  signature: Buffer,
  now = Math.floor(Date.now() / 1000)
): boolean {
  if (
    trustedKey.type !== 'public' ||
    trustedKey.asymmetricKeyType !== 'ed25519' ||
    !bootstrap.length ||
    bootstrap.length > MAX_BOOTSTRAP_BYTES ||
    bootstrap.at(-1) !== LINE_FEED ||
    clientNonce.length !== NONCE_BYTES ||
    signature.length !== SIGNATURE_BYTES ||
    !Number.isSafeInteger(issued) ||
    !Number.isSafeInteger(expires) ||
    issued < 0 ||
    expires <= issued ||
    expires - issued > MAX_VALIDITY_SECONDS ||
    now < issued ||
    now >= expires
  )
    return false
  const timestamps = Buffer.alloc(16)
  timestamps.writeBigUInt64BE(BigInt(issued))
  timestamps.writeBigUInt64BE(BigInt(expires), 8)
  const message = Buffer.concat([
    DOMAIN,
    createHash('sha256').update(bootstrap).digest(),
    clientNonce,
    timestamps,
  ])
  return verify(null, message, trustedKey, signature)
}
