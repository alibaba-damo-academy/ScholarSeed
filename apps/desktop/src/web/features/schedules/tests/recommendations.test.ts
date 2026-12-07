import assert from 'node:assert/strict'
import test from 'node:test'
import { FIXED_RECOMMENDATIONS, recommendationDraft } from '../recommendations.ts'

test('offers exactly the three default schedule templates in stable order', () => {
  assert.deepEqual(FIXED_RECOMMENDATIONS, [
    { example: 'papers', kind: 'paper' },
    { example: 'report', kind: 'session' },
    { example: 'files', kind: 'file' },
  ])
  const drafts = FIXED_RECOMMENDATIONS.map(({ example, kind }) =>
    recommendationDraft(kind, { name: example, prompt: `Run ${example}` })
  )
  assert.deepEqual(
    drafts.map((draft) => [draft.name, draft.frequency, draft.time]),
    [
      ['papers', 'weekly', '09:00'],
      ['report', 'weekly', '17:00'],
      ['files', 'monthly', '09:00'],
    ]
  )
  drafts[0].name = 'Edited draft'
  assert.equal(drafts[1].name, 'report')
})

test('drafts keep contextual instructions, limits and cadence without mutating inputs', () => {
  const text = { name: 'x'.repeat(250), prompt: 'Use the selected paper as a starting point.' }
  const draft = recommendationDraft('paper', text)
  assert.equal(draft.name.length, 200)
  assert.equal(draft.prompt, text.prompt)
  assert.equal(draft.frequency, 'weekly')
  assert.equal(recommendationDraft('session', text).time, '17:00')
  assert.equal(recommendationDraft('file', text).frequency, 'monthly')
  assert.equal(text.name.length, 250)
})
