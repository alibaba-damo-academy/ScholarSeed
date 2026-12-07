// This record identifies a proposed binding. Peer authentication is still required.
const MAX_RECORD_BYTES = 256
const RECORD = /^DHL1 ([0-9a-f]{32}) ([0-9a-f]{32}) (dh-login-[0-9a-f]{32}) ([A-Za-z0-9+/]{43}=)\n$/

export function parseLeaseBootstrap(bytes: Buffer) {
  if (bytes.length > MAX_RECORD_BYTES) throw new Error('binding_mismatch')
  const record = bytes.toString('latin1')
  const match = RECORD.exec(record)
  if (!match || match[0] !== record) throw new Error('binding_mismatch')
  const key = Buffer.from(match[4], 'base64')
  if (key.length !== 32 || key.toString('base64') !== match[4]) throw new Error('binding_mismatch')
  return {
    lease: Buffer.from(match[1], 'hex'),
    launch: Buffer.from(match[2], 'hex'),
    pipeName: match[3],
    key,
  }
}
