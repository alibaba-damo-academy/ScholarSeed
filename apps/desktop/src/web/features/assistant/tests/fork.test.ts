import assert from 'node:assert/strict'
import test from 'node:test'

import { editableForkAnchors, forkBoundaryIndex, parseForkOrigin } from '../fork.ts'
import type { ActivityRow } from '../../../activity.ts'
import type { ConvItem } from '../../../model.ts'
import { projectHistory, upsertUserMessageEvent } from '../../../transcript.ts'

const inherited = [{ turn_id: 'inherited', item_id: 'answer' }]

test('edit anchors target the immediately preceding completed turn, never the edited turn', () => {
  const first = { kind: 'user', text: 'first', turnId: 'one', itemId: 'prompt-one' } as const
  const second = { kind: 'user', text: 'second', turnId: 'two', itemId: 'prompt-two' } as const
  const third = { kind: 'user', text: 'third', turnId: 'three', itemId: 'prompt-three' } as const
  const conversation: ConvItem[] = [
    first,
    { kind: 'agent', text: 'answer one', turnId: 'one' },
    second,
    { kind: 'agent', text: 'answer two', turnId: 'two' },
    third,
  ]
  assert.deepEqual(
    [...editableForkAnchors(conversation, { one: 'completed', two: 'failed', three: 'completed' })],
    [['prompt-two', 'one']]
  )
  assert.deepEqual(
    [
      ...editableForkAnchors(conversation, {
        one: 'completed',
        two: 'completed',
        three: 'completed',
      }),
    ],
    [
      ['prompt-two', 'one'],
      ['prompt-three', 'two'],
    ]
  )
  assert.deepEqual([...editableForkAnchors([first], { one: 'completed' })], [])
  assert.equal(
    editableForkAnchors(
      [first, { ...second, refs: [{ type: 'file', id: 'file', title: 'File' }] }],
      { one: 'completed', two: 'completed' }
    ).size,
    0
  )
})

test('messages stopped before submission use the same fork anchor live and after reopening', () => {
  const previousTurn = [
    { kind: 'user', text: 'first', turn_id: 'one', item_id: 'prompt-one' },
    { kind: 'text', role: 'assistant', text: 'answer', turn_id: 'one' },
  ]
  const live = upsertUserMessageEvent(projectHistory(previousTurn), {
    v: 2,
    seq: 3,
    ts: 3,
    type: 'user_message',
    session_id: 'source',
    data: {
      text: 'stopped before sending',
      refs: [],
      client_turn_id: 'prompt-two',
      binding: 'cancelled',
    },
  })
  const reopened = projectHistory([
    ...previousTurn,
    {
      kind: 'user',
      text: 'stopped before sending',
      turn_id: 'prompt-two',
      item_id: 'prompt-two',
      status: 'cancelled',
    },
  ])

  for (const conversation of [live, reopened]) {
    assert.deepEqual(
      [...editableForkAnchors(conversation, { one: 'completed' })],
      [['prompt-two', 'one']]
    )
    assert.equal(editableForkAnchors(conversation, { one: 'interrupted' }).size, 0)
    assert.equal(editableForkAnchors(conversation.slice(-1), {}).size, 0)
  }
})

test('messages interrupted after submission fork from the previous completed turn', () => {
  const conversation: ConvItem[] = [
    { kind: 'user', text: 'first', turnId: 'one', itemId: 'prompt-one' },
    { kind: 'user', text: 'stopped during generation', turnId: 'two', itemId: 'prompt-two' },
    { kind: 'agent', text: 'partial answer', turnId: 'two' },
  ]

  assert.deepEqual(
    [...editableForkAnchors(conversation, { one: 'completed', two: 'interrupted' })],
    [['prompt-two', 'one']]
  )
})

test('fork boundary stays after inherited rows including grouped artifacts', () => {
  const rows: ActivityRow[] = [
    {
      kind: 'item',
      key: 'answer',
      item: { kind: 'agent', text: 'answer', turnId: 'inherited', itemId: 'answer' },
    },
    { kind: 'artifacts', key: 'files', turnId: 'inherited', items: [] },
    { kind: 'item', key: 'new', item: { kind: 'user', text: 'new', itemId: 'new' } },
  ]
  assert.equal(forkBoundaryIndex(rows, inherited), 2)
  assert.equal(forkBoundaryIndex(rows.slice(0, 2), inherited), 2)
  assert.equal(forkBoundaryIndex(rows, []), 0)
  assert.equal(forkBoundaryIndex(rows, [{ turn_id: '', item_id: 'new' }]), 3)
})

test('origin parsing rejects false available targets and malformed boundaries', () => {
  const origin = {
    source_session_id: 'actual-child',
    source_product_seq: 12,
    source_turn_id: null,
    inherited_messages: inherited,
    anchor: inherited[0],
    status: 'deleted',
    title: null,
    title_fallback: null,
    navigation: null,
  }
  assert.deepEqual(parseForkOrigin(origin), origin)
  const withFailure = { ...origin, inherited_failed_turn_ids: ['old-turn'] }
  assert.deepEqual(parseForkOrigin(withFailure), withFailure)
  assert.throws(() => parseForkOrigin({ ...origin, inherited_failed_turn_ids: [1] }))
  assert.throws(() => parseForkOrigin({ ...origin, status: 'available' }))
  assert.throws(() => parseForkOrigin({ ...origin, inherited_messages: [{ item_id: 1 }] }))
  assert.throws(() => parseForkOrigin({ ...origin, status: 'unknown' }))
  assert.equal(parseForkOrigin(null), null)
})
