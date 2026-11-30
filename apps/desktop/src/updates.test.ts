import assert from 'node:assert/strict'
import test from 'node:test'

import {
  isPreviewUpdateChannel,
  PREVIEW_UPDATE_CHANNEL,
  sameUpdateArtifactIdentity,
  UPDATE_CHANNELS,
  updateHandoffAction,
  type UpdateInstallFallback,
} from './updates.ts'

test('update channels are exactly preview and release', () => {
  assert.deepEqual([...UPDATE_CHANNELS], ['preview', 'release'])
  assert.equal(PREVIEW_UPDATE_CHANNEL, 'preview')
})

test('only the preview channel labels itself in the about page', () => {
  assert.equal(isPreviewUpdateChannel('preview'), true)
  assert.equal(isPreviewUpdateChannel('release'), false)
  assert.equal(isPreviewUpdateChannel('web'), false)
  assert.equal(isPreviewUpdateChannel(''), false)
})

test('restart consent matches equivalent SHA-512 hex encodings for the same release', () => {
  const artifact = { id: 'target', sha512: 'af'.repeat(64) }
  const upper = { ...artifact, sha512: artifact.sha512.toUpperCase() }
  assert.equal(sameUpdateArtifactIdentity(artifact, upper), true)
  assert.equal(sameUpdateArtifactIdentity(upper, artifact), true)
  assert.equal(sameUpdateArtifactIdentity(artifact, { ...upper, id: 'other' }), false)
  assert.equal(sameUpdateArtifactIdentity(artifact, { ...upper, sha512: 'ab'.repeat(64) }), false)
  assert.equal(
    sameUpdateArtifactIdentity({ ...artifact, sha512: 'old' }, { ...artifact, sha512: 'OLD' }),
    false
  )
})

test('only a registered fallback can allow normal actions on a failed update', () => {
  assert.equal(updateHandoffAction('download_failed'), undefined)
  assert.equal(updateHandoffAction('preparation_probe_unavailable'), 'check')
  assert.equal(updateHandoffAction('activation_pending'), 'none')
  assert.equal(updateHandoffAction('future-error' as UpdateInstallFallback), 'none')
})
