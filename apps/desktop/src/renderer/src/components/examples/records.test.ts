import assert from 'node:assert/strict'
import { test } from 'node:test'
import { recordMaterial } from './tools.ts'
import { transcriptPresentationItems } from '../../hil.ts'

test('authorization history includes the executed command rather than only a hidden permission', () => {
  const sample = recordMaterial(
    { content: 'authorization', status: 'success', outcome: 'completed' },
    (key) => key,
    100_000
  )
  const visible = transcriptPresentationItems(sample.conversation!)
  assert.ok(
    visible.some(
      (item) => item.kind === 'tool' && JSON.stringify(item.input).includes('analyze_rna_seq.py')
    )
  )
})

test('clarification history preserves answered, cancelled and expired outcomes', () => {
  for (const status of ['success', 'error', 'expired'] as const) {
    const sample = recordMaterial(
      { content: 'clarification', status, outcome: 'completed' },
      (key) => key,
      100_000
    )
    const receipt = transcriptPresentationItems(sample.conversation!).find(
      (item) => item.kind === 'interaction_reply' || item.kind === 'hil'
    )!
    assert.ok(receipt)
    if (receipt.kind === 'interaction_reply')
      assert.equal(receipt.answers.cohort, 'processTemplate.cohortAnswer')
    else if (receipt.kind === 'hil')
      assert.equal(receipt.hilState, status === 'expired' ? 'stale' : 'cancelled')
  }
})

test('research records keep commands and source results aligned with the selected content', () => {
  for (const status of ['success', 'error', 'expired'] as const) {
    const tools = recordMaterial(
      { content: 'tool', status, outcome: 'completed' },
      (key) => key,
      100_000
    ).conversation!.filter((item) => item.kind === 'tool')
    assert.equal(tools.length, 1)
    assert.equal(tools[0].name, 'exec_command')
    assert.equal(
      tools[0].status,
      status === 'success' ? 'done' : status === 'error' ? 'error' : 'cancelled'
    )
    const search = recordMaterial(
      { content: 'search', status, outcome: 'completed' },
      (key) => key,
      100_000
    ).conversation!.find((item) => item.kind === 'web_search')!
    assert.equal(search.query, 'processTemplate.searchQuery')
    assert.equal(search.results.length, status === 'success' ? 6 : 0)
    assert.ok(
      search.results.every(
        (result) =>
          typeof result.url === 'string' && !new URL(result.url).hostname.startsWith('example.')
      )
    )
  }
})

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
