import assert from 'node:assert/strict'
import { test } from 'node:test'
import { recordMaterial } from './tools.ts'

test('record status and turn outcome are independent across all execution contents', () => {
  for (const content of [
    'tool',
    'authorization',
    'clarification',
    'compression',
    'search',
  ] as const) {
    for (const status of ['success', 'error', 'expired'] as const) {
      for (const outcome of ['completed', 'interrupted', 'failed'] as const) {
        const sample = recordMaterial({ content, status, outcome }, (key) => key, 100_000)
        assert.equal(Object.values(sample.turnOutcomes!)[0], outcome)
        assert.equal(sample.readOnly, true)
        assert.equal(sample.running, false)
        const items = sample.conversation!
        assert.ok(
          items.some((item) =>
            content === 'tool'
              ? item.kind === 'tool'
              : content === 'search'
                ? item.kind === 'web_search'
                : content === 'compression'
                  ? item.kind === 'status' && Boolean(item.compactionPhase)
                  : item.kind === 'hil'
          )
        )
        assert.ok(items.every((item) => item.kind !== 'hil' || item.hilState !== 'pending'))
      }
    }
  }
})
