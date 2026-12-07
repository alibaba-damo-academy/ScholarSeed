import assert from 'node:assert/strict'
import test from 'node:test'
import {
  HOT_DISCOVERY_PERIODS,
  visibleFeedMode,
  recommendationBatch,
  createInterest,
  mergeInterests,
  visibleInterestCount,
} from '../feed.ts'

test('keyword batches merge once, deduplicate existing and pending labels, and reject invalid batches', () => {
  const existing = [createInterest('AI', [])!]
  const result = mergeInterests([' ai ', '强化学习', '强化学习', '机器人'], existing)!
  assert.deepEqual(
    result.map((item) => item.label.zh),
    ['AI', '强化学习', '机器人']
  )
  assert.equal(result[0], existing[0])
  assert.deepEqual(
    existing.map((item) => item.label.zh),
    ['AI']
  )
  assert.equal(mergeInterests(['强化学习', '一二三四五六七八九十一'], existing), null)
  assert.deepEqual(mergeInterests([], existing), existing)
})

test('interest overflow reserves add and more controls, and returns all at an exact fit', () => {
  assert.equal(visibleInterestCount([80, 80, 80], 292, 8, 28, 64), 3)
  assert.equal(visibleInterestCount([80, 80, 80], 291, 8, 28, 64), 2)
  assert.equal(visibleInterestCount([80, 80, 80], 187, 8, 28, 64), 0)
  assert.equal(visibleInterestCount([80, 80, 80], 188, 8, 28, 64), 1)
  assert.equal(visibleInterestCount([400], 200, 8, 28, 64), 0)
  assert.equal(visibleInterestCount([], 28, 8, 28, 64), 0)
})

test('refresh switches batches, cycles safely and excludes dismissed papers', () => {
  const feed = {
    eligible: true,
    recommendations: ['a', 'b', 'c', 'd', 'e', 'f'].map((paperId) => ({
      paperId,
      reason: { zh: '', en: '' },
    })),
  }
  const ids = (batch: number, hidden: string[] = []) =>
    recommendationBatch(feed, batch, hidden).entries.map((entry) => entry.paperId)
  assert.deepEqual(ids(0), ['a', 'b', 'c'])
  assert.deepEqual(ids(1), ['d', 'e', 'f'])
  assert.deepEqual(ids(2), ids(0))
  assert.deepEqual(ids(1, ['d']), ['e', 'f'])
  assert.equal(recommendationBatch(feed, 0, ['d', 'e', 'f']).canRefresh, false)
  assert.deepEqual(recommendationBatch({ eligible: true, recommendations: [] }, 1, []).entries, [])
})

test('personal recommendations remain accessible before preferences are ready', () => {
  assert.equal(visibleFeedMode('personal', { eligible: false, recommendations: [] }), 'personal')
  assert.equal(visibleFeedMode('personal', { eligible: true, recommendations: [] }), 'personal')
  assert.equal(visibleFeedMode('hot', { eligible: true, recommendations: [] }), 'hot')
  assert.deepEqual(HOT_DISCOVERY_PERIODS, ['week', 'month'])
})

test('optional interests combine without duplicates and empty selection restores exploration', () => {
  const feed = {
    eligible: false,
    recommendations: ['a', 'b', 'c', 'd'].map((paperId) => ({
      paperId,
      reason: { zh: '探索', en: 'Explore' },
    })),
    interests: [
      { id: 'reasoning', label: { zh: '推理', en: 'Reasoning' }, paperIds: ['a', 'b'] },
      { id: 'agents', label: { zh: '智能体', en: 'Agents' }, paperIds: ['b', 'c'] },
    ],
  }
  const ids = (selected: string[], hidden: string[] = []) =>
    recommendationBatch(feed, 0, hidden, selected).entries.map((entry) => entry.paperId)
  assert.deepEqual(ids(['reasoning']), ['a', 'b'])
  assert.deepEqual(ids(['reasoning', 'agents']), ['a', 'b', 'c'])
  assert.deepEqual(ids(['reasoning', 'agents'], ['b']), ['a', 'c'])
  assert.deepEqual(ids([]), ['a', 'b', 'c'])
  assert.deepEqual(ids(['unknown']), ['a', 'b', 'c'])
  assert.deepEqual(ids(['reasoning'], ['a', 'b']), [])
})

test('custom interests trim input, reuse existing labels and only match declared sample terms', () => {
  const interests = [
    {
      id: 'reasoning',
      label: { zh: '推理模型', en: 'AI models' },
      paperIds: ['a'],
      matchTerms: ['强化学习', 'reinforcement learning'],
    },
  ]
  assert.equal(createInterest('   ', interests), null)
  assert.equal(createInterest(' AI   models ', interests), interests[0])
  assert.equal(createInterest('一二三四五六七八九十', interests)?.label.zh, '一二三四五六七八九十')
  assert.equal(createInterest('一二三四五六七八九十一', interests), null)
  const custom = createInterest('  强化学习  ', interests)!
  assert.equal(custom.label.zh, '强化学习')
  assert.deepEqual(custom.paperIds, ['a'])
  assert.equal(createInterest('强化学习', [...interests, custom]), custom)
  const unknown = createInterest('土壤微生物', interests)!
  assert.deepEqual(unknown.paperIds, [])
  assert.equal(unknown.label.en, '土壤微生物')
  assert.deepEqual(
    recommendationBatch(
      {
        eligible: false,
        interests: [unknown],
        recommendations: [{ paperId: 'a', reason: { zh: '', en: '' } }],
      },
      0,
      [],
      [unknown.id]
    ).entries,
    []
  )
})
