import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { projectRuns } from '../history.ts'
import { newSchedule, schedulePayload } from '../model.ts'
import type * as Api from '../api.ts'

const tick = () => new Promise<void>((resolve) => setImmediate(resolve))
const task = { ...newSchedule(), id: 'task', revision: 1, enabled: true, next_at: 1, created_at: 1 }
const session = (id: string) => ({ session_id: id, title: id, archived: false })
const run = (id: string) => ({ id, task_id: 'task', session_id: id, name: id, status: 'completed' })

function probe() {
  const requests: Array<{
    path: string
    method: string
    reply(value: unknown, ok?: boolean): void
  }> = []
  const statuses: Array<{ ids: string[]; reply(value: unknown): void }> = []
  const source = readFileSync(new URL('../api.ts', import.meta.url), 'utf8')
  const parsed = ts.createSourceFile('api.ts', source, ts.ScriptTarget.Latest, true)
  const context = {
    exports: {},
    AbortSignal,
    URLSearchParams,
    ALL_FILTER: 'all',
    setTimeout,
    projectRuns,
    schedulePayload,
    apiFetch: (path: string, options: { method: string }) =>
      new Promise((resolve) => {
        requests.push({
          path,
          method: options.method,
          reply: (value, ok = true) => resolve({ ok, json: async () => value }),
        })
      }),
    loadSessionStatus: (ids: string[]) =>
      new Promise((resolve) => statuses.push({ ids: Array.from(ids), reply: resolve })),
  }
  runInNewContext(
    ts.transpileModule(
      parsed.statements
        .filter((node) => !ts.isImportDeclaration(node))
        .map((node) => node.getText(parsed))
        .join('\n'),
      { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }
    ).outputText,
    context
  )
  return { api: context.exports as typeof Api, requests, statuses }
}

test('history pages skip hidden sessions and continue from the last visible row', async () => {
  const { api, requests, statuses } = probe()
  const controller = new AbortController()
  const pending = api.loadRunPage('project', 'old', 'failed', null, controller.signal)
  const batch = (count: number, offset: number) =>
    Array.from({ length: count }, (_, index) => ({
      ...run(String(index + offset)),
      started_at: 100 - offset - index,
    }))
  assert.match(requests[0].path, /task_id=old/)
  assert.match(requests[0].path, /status=failed/)
  requests[0].reply({ runs: batch(21, 0), tasks: [{ task_id: 'old', name: 'Old task' }] })
  await tick()
  statuses[0].reply(
    statuses[0].ids.slice(1).map((id) => ({ ...session(id), archived: id === '1' }))
  )
  await tick()
  assert.match(requests[1].path, /before=20&before_time=80/)
  requests[1].reply({ runs: batch(2, 21), tasks: [] })
  await tick()
  statuses[1].reply(statuses[1].ids.map(session))
  const first = await pending
  assert.equal(first.runs.length, 20)
  assert.equal(first.next?.id, '21')
  const next = api.loadRunPage('project', 'old', 'failed', first.next, controller.signal)
  assert.match(requests[2].path, /before=21&before_time=79/)
  requests[2].reply({ runs: batch(1, 22), tasks: [] })
  await tick()
  statuses[2].reply([session('22')])
  const last = await next
  assert.equal(last.next, null)
  assert.equal(last.runs[0].id, '22')
})

test('concurrent schedule consumers share the complete read, without caching later polls', async () => {
  const { api, requests, statuses } = probe()
  const pending = Array.from({ length: 5 }, () => api.loadScheduleGroups('project'))
  await tick()
  assert.equal(requests.length, 1)
  requests[0].reply([{ id: 'task', sessionIds: ['session'] }])
  await tick()
  assert.equal(statuses.length, 1)
  statuses[0].reply([session('session')])
  const results = await Promise.all(pending)
  assert.ok(results.every((value) => value === results[0]))
  const next = api.loadScheduleGroups('project')
  await tick()
  assert.equal(requests.length, 2)
  requests[1].reply([])
  await next
})

test('navigation and schedule snapshots share equivalent session status reads', async () => {
  const { api, requests, statuses } = probe()
  const groups = api.loadScheduleGroups('project')
  const snapshot = api.loadSchedules('project')
  await tick()
  requests
    .find((item) => item.path.endsWith('/groups'))!
    .reply([{ id: 'task', sessionIds: ['b', 'a'] }])
  requests
    .find((item) => !item.path.endsWith('/groups'))!
    .reply({ tasks: [task], runs: [run('a'), run('b'), run('a')] })
  await tick()
  assert.equal(statuses.length, 1)
  statuses[0].reply([session('a'), session('b')])
  await Promise.all([groups, snapshot])
})

test('failed shared reads can retry and different projects stay isolated', async () => {
  const { api, requests } = probe()
  const reads = [api.loadSchedules('a'), api.loadSchedules('a'), api.loadSchedules('b')]
  const settled = Promise.allSettled(reads)
  await tick()
  assert.equal(requests.length, 2)
  requests.find((item) => item.path.includes('/a/'))!.reply({ detail: 'unavailable' }, false)
  requests.find((item) => item.path.includes('/b/'))!.reply({ tasks: [], runs: [] })
  assert.deepEqual(
    (await settled).map((value) => value.status),
    ['rejected', 'rejected', 'fulfilled']
  )
  const retry = api.loadSchedules('a')
  await tick()
  assert.equal(requests.length, 3)
  requests[2].reply({ tasks: [task], runs: [] })
  await retry
})

test('a successful save separates new reads from old in-flight data and protects the snapshot', async () => {
  const { api, requests } = probe()
  const old = api.loadSchedules('project')
  await tick()
  const save = api.saveSchedule('project', task.id, task, 1, false)
  await tick()
  const saved = { ...task, revision: 2, enabled: false }
  requests[1].reply(saved)
  await save
  const fresh = api.loadSchedules('project')
  await tick()
  assert.equal(requests.length, 3)
  requests[2].reply({ tasks: [saved], runs: [] })
  await fresh
  requests[0].reply({ tasks: [task], runs: [] })
  await old
  assert.equal(api.cachedSchedules('project')?.tasks[0].revision, 2)
})

test('a failed pinned model run reports the model error before opening a conversation', async () => {
  const { api, requests } = probe()
  const pending = api.waitForScheduleRun('project', 'run')
  const failed = assert.rejects(pending, /schedule_model_unavailable/)
  await tick()
  requests[0].reply({
    tasks: [task],
    runs: [
      { ...run('run'), status: 'failed', session_id: null, error: 'schedule_model_unavailable' },
    ],
  })
  await failed
})
