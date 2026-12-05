import assert from 'node:assert/strict'
import test from 'node:test'

import { addHotDislike, hotDislikeIds } from '../dislikes.ts'

const STORAGE_KEY = 'hot_papers_i_dislike'
const DAY_MS = 24 * 60 * 60 * 1000

function installStorage(t: { after: (fn: () => void) => void }): Map<string, string> {
  const storage = new Map<string, string>()
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      localStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => {
          storage.set(key, value)
        },
      },
    },
  })
  t.after(() => {
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow)
    else Reflect.deleteProperty(globalThis, 'window')
  })
  return storage
}

test('dislike persists the paper id together with its store timestamp', (t) => {
  const storage = installStorage(t)
  t.mock.method(Date, 'now', () => 1_000_000)
  addHotDislike('arxiv:2611.24274v1')
  assert.deepEqual(JSON.parse(storage.get(STORAGE_KEY) ?? '[]'), [
    { id: 'arxiv:2611.24274v1', storedAt: 1_000_000 },
  ])
  assert.deepEqual(hotDislikeIds(), ['arxiv:2611.24274v1'])
})

test('re-disliking the same paper refreshes its timestamp without duplicating', (t) => {
  const storage = installStorage(t)
  let current = 1_000
  t.mock.method(Date, 'now', () => current)
  addHotDislike('arxiv:1')
  current = 5_000
  addHotDislike('arxiv:1')
  assert.deepEqual(JSON.parse(storage.get(STORAGE_KEY) ?? '[]'), [
    { id: 'arxiv:1', storedAt: 5_000 },
  ])
})

test('entries older than a month are pruned from storage on read', (t) => {
  const storage = installStorage(t)
  const now = 100 * DAY_MS
  t.mock.method(Date, 'now', () => now)
  storage.set(
    STORAGE_KEY,
    JSON.stringify([
      { id: 'arxiv:old', storedAt: now - 31 * DAY_MS },
      { id: 'arxiv:fresh', storedAt: now - DAY_MS },
    ])
  )
  assert.deepEqual(hotDislikeIds(), ['arxiv:fresh'])
  assert.deepEqual(JSON.parse(storage.get(STORAGE_KEY) ?? '[]'), [
    { id: 'arxiv:fresh', storedAt: now - DAY_MS },
  ])
})

test('corrupt or non-array storage degrades to an empty dislike list', (t) => {
  const storage = installStorage(t)
  storage.set(STORAGE_KEY, '{not json')
  assert.deepEqual(hotDislikeIds(), [])
  storage.set(STORAGE_KEY, '{"id":"arxiv:1"}')
  assert.deepEqual(hotDislikeIds(), [])
})

test('malformed entries are dropped while valid ones survive', (t) => {
  const storage = installStorage(t)
  t.mock.method(Date, 'now', () => 1_000_000)
  storage.set(
    STORAGE_KEY,
    JSON.stringify([{ id: 'arxiv:ok', storedAt: 999_000 }, { id: 7 }, null, { id: 'arxiv:no' }])
  )
  assert.deepEqual(hotDislikeIds(), ['arxiv:ok'])
})
