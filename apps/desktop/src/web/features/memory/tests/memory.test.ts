import assert from 'node:assert/strict'
import { clearFailureReason, MemoryClearError, settleMemoryClear } from '../errors.ts'
import test from 'node:test'
import { buildSessionOpenRequest } from '../../../api.ts'
import { loadDocument } from '../../workbench/api.ts'
import {
  getSessionMemory,
  loadMemoryDocument,
  openMemoryPath,
  synchronizeMemoryChanges,
  memoryErrorKey,
  memoryJobRunning,
  memoryStatusKey,
  SessionMemoryError,
  type SessionMemoryState,
} from '../memories.ts'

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

test('memory OS actions authorize the exact service path before opening on either platform', async () => {
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const calls: unknown[][] = []
  let authorized = true
  let authorizationError = false
  let openResult = { ok: true, error: '' }
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      scholarseed: {
        addAuthorizedRoot: async (scope: string, path: string) => {
          calls.push(['authorize', scope, path])
          if (authorizationError) throw new Error('authorization unavailable')
          return authorized
        },
        openPath: async (path: string) => {
          calls.push(['open', path])
          return openResult
        },
      },
    },
  })
  try {
    for (const path of [
      '/Users/researcher/.scholarseed/memory/',
      'C:\\Users\\researcher\\.scholarseed\\memory\\MEMORY.md',
    ]) {
      calls.length = 0
      assert.equal((await openMemoryPath(path)).ok, true)
      assert.deepEqual(calls, [
        ['authorize', 'external', path],
        ['open', path],
      ])
    }
    calls.length = 0
    authorized = false
    assert.equal((await openMemoryPath('/memory/')).ok, false)
    assert.deepEqual(calls, [['authorize', 'external', '/memory/']])
    authorizationError = true
    assert.equal((await openMemoryPath('/memory/')).error, 'authorization unavailable')
    authorizationError = false
    authorized = true
    openResult = { ok: false, error: 'file does not exist' }
    assert.deepEqual(await openMemoryPath('/memory/missing.md'), openResult)
    Reflect.deleteProperty(window.scholarseed, 'addAuthorizedRoot')
    assert.equal(
      (await openMemoryPath('/memory/')).applicationFailure?.code,
      'desktop_bridge_unavailable'
    )
  } finally {
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow)
    else Reflect.deleteProperty(globalThis, 'window')
  }
})

test('memory document loading uses authorized library content and rejects absent or unreadable files', async () => {
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  Object.defineProperty(globalThis, 'window', { configurable: true, value: new EventTarget() })
  const originalFetch = globalThis.fetch
  let status = 'ok'
  let path = '/memory/expression.md'
  let extraPath: string | undefined
  let httpStatus: number | undefined
  globalThis.fetch = async (url) => {
    assert.match(String(url), /\/api\/serve\/memory\/libraries$/)
    if (httpStatus) return Response.json({ error: 'memory_request_failed' }, { status: httpStatus })
    return new Response(
      JSON.stringify({
        groups: [
          {
            id: 'project',
            scope: 'project',
            name: '',
            path: '/memory/',
            entries: [],
            files: [path, ...(extraPath ? [extraPath] : [])].map((filePath) => ({
              name: 'expression.md',
              path: filePath,
              text: filePath === path ? '# Saved preferences' : '# Other preferences',
              status,
              entries: [],
              updatedAt: 'revision',
            })),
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
    path = 'C:\\memory\\project\\expression.md'
    extraPath = 'C:\\memory\\other\\expression.md'
    const source = { kind: 'memory', path: 'C:\\memory\\project/expression.md' } as const
    assert.equal((await loadMemoryDocument(source)).text, '# Saved preferences')
    extraPath = 'C:/memory/project/expression.md'
    assert.equal((await loadMemoryDocument({ ...source, path })).text, '# Saved preferences')
    await assert.rejects(loadMemoryDocument(source), /memory_document_not_found/)
    extraPath = undefined
    const missing = await loadDocument({ ...source, path: 'C:/outside/expression.md' })
    assert.ok('code' in missing)
    assert.equal(missing.code, 'memory_document_not_found')
    assert.equal(missing.retryable, false)
    status = 'unreadable'
    const unreadable = await loadDocument(source)
    assert.ok('code' in unreadable)
    assert.equal(unreadable.code, 'memory_document_unreadable')
    assert.equal(unreadable.retryable, false)
    httpStatus = 503
    const unavailable = await loadDocument(source)
    assert.ok('code' in unavailable)
    assert.equal(unavailable.status, 503)
    assert.equal(unavailable.retryable, true)
    globalThis.fetch = async () => {
      throw new TypeError('network offline')
    }
    const offline = await loadDocument(source)
    assert.ok('code' in offline)
    assert.equal(offline.code, 'document_network_error')
    assert.equal(offline.retryable, true)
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

test('a perception timeout preserves the confirmed conversation result', async () => {
  const failure = new DOMException('deadline', 'TimeoutError')
  await assert.rejects(settleMemoryClear(Promise.reject(failure), Promise.resolve()), (error) => {
    assert.ok(error instanceof MemoryClearError)
    const { perception, conversation } = error.results
    assert.equal(conversation.status, 'fulfilled')
    assert.equal(perception.status, 'rejected')
    assert.equal(clearFailureReason(perception.reason), 'clearTimeout')
    return true
  })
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
