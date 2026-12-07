import assert from 'node:assert/strict'
import test from 'node:test'

import type { AnswerAnnotation } from '../../../contracts/assistant.ts'
import type { ConvItem } from '../../../model.ts'
import {
  ANSWER_ANNOTATION_LOCATION,
  locateAnswerAnnotation,
  reusableAnswerAnnotation,
  sha256Text,
} from '../anchors.ts'

const ANSWER_TEXT = '甲😀乙，保留这一段。'

test('only the identical persisted answer selection can be re-enqueued without losing its note', async () => {
  const existing = await annotation()
  const input = { ...existing, enqueue: true }
  assert.equal(
    reusableAnswerAnnotation([existing], existing.session_id, existing.answer_id, input),
    existing
  )
  for (const patch of [
    { start_utf16: 0 },
    { end_utf16: 4 },
    { answer_revision: 'changed' },
    { selected_text_hash: 'changed' },
    { enqueue: false },
  ]) {
    assert.equal(
      reusableAnswerAnnotation([existing], existing.session_id, existing.answer_id, {
        ...input,
        ...patch,
      }),
      undefined
    )
  }
  assert.equal(
    reusableAnswerAnnotation([existing], 'another-session', existing.answer_id, input),
    undefined
  )
  assert.equal(
    reusableAnswerAnnotation([existing], existing.session_id, 'another-answer', input),
    undefined
  )
  assert.equal(existing.comment, '保留表情')
})

async function annotation(overrides: Partial<AnswerAnnotation> = {}): Promise<AnswerAnnotation> {
  return {
    annotation_id: 'annotation-1',
    client_annotation_id: 'client-annotation-1',
    session_id: 'session-1',
    answer_id: 'answer:12',
    source_product_seq: 12,
    source_turn_id: 'turn-1',
    source_item_id: 'item-old',
    answer_revision: await sha256Text(ANSWER_TEXT),
    start_utf16: 1,
    end_utf16: 3,
    selected_text_hash: await sha256Text('😀'),
    preview_text: '😀',
    comment: '保留表情',
    revision: 1,
    created_at: 1,
    updated_at: 1,
    ...overrides,
  }
}

function conversation(text = ANSWER_TEXT): ConvItem[] {
  return [
    {
      kind: 'agent',
      text,
      eventSeq: 12,
      turnId: 'turn-restored',
      itemId: 'item-restored',
    },
  ]
}

test('locates an immutable answer annotation by product sequence and UTF-16 hashes', async () => {
  const result = await locateAnswerAnnotation(await annotation(), conversation())
  assert.equal(result.status, ANSWER_ANNOTATION_LOCATION.AVAILABLE)
  assert.equal(result.item?.itemId, 'item-restored')
})

test('keeps an annotation located when the answer grows after selection', async () => {
  const result = await locateAnswerAnnotation(
    await annotation(),
    conversation(`${ANSWER_TEXT}后续内容`)
  )
  assert.equal(result.status, ANSWER_ANNOTATION_LOCATION.AVAILABLE)
})

test('locates commentary annotated before its turn completes', async () => {
  const result = await locateAnswerAnnotation(await annotation(), [
    {
      kind: 'thinking',
      text: `${ANSWER_TEXT}后续内容`,
      turnId: 'turn-1',
      itemId: 'item-old',
    },
  ])
  assert.equal(result.status, ANSWER_ANNOTATION_LOCATION.AVAILABLE)
})

test('reports a lost position instead of fuzzy matching changed answer text', async () => {
  const result = await locateAnswerAnnotation(
    await annotation(),
    conversation(`前缀${ANSWER_TEXT}`)
  )
  assert.equal(result.status, ANSWER_ANNOTATION_LOCATION.POSITION_LOST)
})

test('reports an unavailable answer when the product event is not accessible', async () => {
  const result = await locateAnswerAnnotation(await annotation(), [
    {
      kind: 'agent',
      text: ANSWER_TEXT,
      eventSeq: 99,
    },
  ])
  assert.equal(result.status, ANSWER_ANNOTATION_LOCATION.UNAVAILABLE)
})

test('falls back to the exact runtime identity before a product sequence is projected', async () => {
  const item: ConvItem = {
    kind: 'agent',
    text: ANSWER_TEXT,
    turnId: 'turn-1',
    itemId: 'item-old',
  }
  const result = await locateAnswerAnnotation(await annotation(), [item])
  assert.equal(result.status, ANSWER_ANNOTATION_LOCATION.AVAILABLE)
})
