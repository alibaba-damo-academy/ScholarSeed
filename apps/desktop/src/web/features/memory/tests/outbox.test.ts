import assert from 'node:assert/strict'
import test from 'node:test'
import { Outbox } from '../outbox.ts'

test('unacknowledged events survive reconstruction and acknowledgement is idempotent', () => {
  const values = new Map<string, string>()
  const storage = {
    getItem: (k: string) => values.get(k) ?? null,
    setItem: (k: string, v: string) => {
      values.set(k, v)
    },
    removeItem: (k: string) => {
      values.delete(k)
    },
  }
  const first = new Outbox<{ event_id: string }>(storage, 'owner-a', 2)
  assert.equal(first.append({ event_id: 'one' }), true)
  assert.equal(first.append({ event_id: 'one' }), true)
  assert.equal(first.append({ event_id: 'two' }), true)
  assert.equal(first.append({ event_id: 'three' }), false)
  const restored = new Outbox<{ event_id: string }>(storage, 'owner-a', 2)
  assert.equal(restored.peek()?.event_id, 'one')
  restored.acknowledge('one')
  restored.acknowledge('one')
  assert.equal(new Outbox(storage, 'owner-a', 2).peek()?.event_id, 'two')
  assert.equal(new Outbox(storage, 'owner-b', 2).peek(), undefined)
  restored.clear()
  assert.equal(new Outbox(storage, 'owner-a', 2).peek(), undefined)
})

test('storage failure is reported and never silently acknowledges persistence', () => {
  const storage = {
    getItem: () => null,
    setItem: () => {
      throw new Error('quota')
    },
    removeItem: () => {},
  }
  const box = new Outbox<{ event_id: string }>(storage, 'owner')
  assert.throws(() => box.append({ event_id: 'one' }), /quota/)
  assert.equal(box.peek(), undefined)
})

test('action scope and context remain frozen across durable replay', () => {
  const values = new Map<string, string>()
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value)
    },
    removeItem: (key: string) => {
      values.delete(key)
    },
  }
  const event = {
    event_id: 'setting',
    project_id: '',
    context_project_id: 'project-a',
    subject_type: 'setting',
    before: { size: 12 },
    after: { size: 14 },
  }
  const box = new Outbox<typeof event>(storage, 'account')
  box.append(event)
  const expected = structuredClone(event)
  event.after.size = 99
  assert.deepEqual(box.peek(), expected)
  assert.deepEqual(new Outbox<typeof event>(storage, 'account').peek(), expected)
})
