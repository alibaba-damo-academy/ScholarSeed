import assert from 'node:assert/strict'
import test from 'node:test'
import { buildSessionOpenRequest } from '../../api.ts'
import {
  getSessionMemory,
  loadMemoryDocument,
  synchronizeMemoryChanges,
  memoryErrorKey,
  memoryJobRunning,
  memoryStatusKey,
  SessionMemoryError,
  type SessionMemoryState,
} from './memories.ts'

const state: SessionMemoryState = {
  ok: true,
  global_enabled: false,
  project_enabled: false,
  model_configured: true,
  published_revision: 1,
  project_id: 'project-one',
  can_clear: true,
  has_data: true,
  job: null,
  can_generate: true,
  busy: false,
}

test('memory document loading uses authorized library content and rejects absent or unreadable files', async () => {
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  Object.defineProperty(globalThis, 'window', { configurable: true, value: new EventTarget() })
  const originalFetch = globalThis.fetch
  let status = 'ok'
  globalThis.fetch = async (url) => {
    assert.match(String(url), /\/api\/serve\/memory\/libraries$/)
    return new Response(
      JSON.stringify({
        groups: [
          {
            id: 'project',
            scope: 'project',
            name: '',
            path: '/memory/',
            entries: [],
            files: [
              {
                name: 'expression.md',
                path: '/memory/expression.md',
                text: '# Saved preferences',
                status,
                entries: [],
                updatedAt: 'revision',
              },
            ],
          },
        ],
      })
    )
  }
  try {
    assert.equal(
      (await loadMemoryDocument({ kind: 'memory', path: '/memory/expression.md' })).text,
      '# Saved preferences'
    )
    await assert.rejects(
      loadMemoryDocument({ kind: 'memory', path: '/outside/secret.md' }),
      /memory_document_not_found/
    )
    status = 'unreadable'
    await assert.rejects(
      loadMemoryDocument({ kind: 'memory', path: '/memory/expression.md' }),
      /memory_document_unreadable/
    )
  } finally {
    globalThis.fetch = originalFetch
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow)
    else Reflect.deleteProperty(globalThis, 'window')
  }
})

test('new conversation uses the explicit draft memory choice without changing resume or fork identity', () => {
  assert.deepEqual(buildSessionOpenRequest(), {})
  for (const global_enabled of [false, true]) {
    for (const project_enabled of [false, true]) {
      const memory = { global_enabled, project_enabled }
      assert.deepEqual(buildSessionOpenRequest({ memory }), { memory })
      assert.deepEqual(buildSessionOpenRequest({ resumeSessionId: 'old', memory }), {
        resume_session_id: 'old',
      })
      assert.deepEqual(
        buildSessionOpenRequest({ forkSessionId: 'old', forkTurnId: 't1', memory }),
        {
          fork_session_id: 'old',
          fork_turn_id: 't1',
        }
      )
    }
  }
})

test('technical partial or failed memory jobs never display successful publication', () => {
  for (const terminal of ['failed', 'interrupted', 'partial'] as const) {
    const job = { job_id: 'job', state: terminal, stage: 'overview' }
    assert.equal(memoryStatusKey({ ...state, job }), 'memory.failed')
    assert.equal(memoryJobRunning(job), false)
  }
  assert.equal(
    memoryStatusKey({ ...state, job: { job_id: 'job', state: 'running', stage: 'overview' } }),
    'memory.overview'
  )
  assert.equal(
    memoryStatusKey({ ...state, job: { job_id: 'job', state: 'completed', stage: 'completed' } }),
    'memory.completed'
  )
})

test('memory model configuration error maps to the actionable configuration status', () => {
  assert.equal(
    memoryErrorKey(new SessionMemoryError('memory_model_unconfigured')),
    'memory.unconfigured'
  )
})

test('expired session auth uses the existing sign-in event without retrying memory requests', async () => {
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const originalFetch = globalThis.fetch
  const target = new EventTarget()
  let signInEvents = 0
  let requests = 0
  target.addEventListener('scholarseed:auth-required', () => {
    signInEvents += 1
  })
  Object.defineProperty(globalThis, 'window', { configurable: true, value: target })
  globalThis.fetch = async () => {
    requests += 1
    return new Response(JSON.stringify({ error: 'authentication_required' }), { status: 401 })
  }
  try {
    await assert.rejects(getSessionMemory('s1'))
    assert.equal(signInEvents, 1)
    assert.equal(requests, 1)
  } finally {
    globalThis.fetch = originalFetch
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow)
    else Reflect.deleteProperty(globalThis, 'window')
  }
})

test('a failed owner write is reported only after the other owner settles', async () => {
  let finish!: () => void
  let settled = false
  const slow = new Promise<void>((resolve) => {
    finish = resolve
  })
  const failure = new Error('perception_failed')
  const operation = synchronizeMemoryChanges([Promise.reject(failure), slow])
  void operation.catch(() => {
    settled = true
  })
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(settled, false)
  finish()
  await assert.rejects(operation, failure)
})
