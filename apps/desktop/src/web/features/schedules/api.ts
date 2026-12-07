import { apiFetch } from '../../app/api/client'
import { interruptSession, loadSessionStatus } from '../../api'
import { ALL_FILTER, projectRuns, type StatusFilter } from './history'
import {
  schedulePayload,
  type Schedule,
  type ScheduledTask,
  type ScheduledRun,
  type ScheduleSnapshot,
  type ScheduleConversation,
} from './model'
import type { SessionGroup } from '../../contracts/features'

const REQUEST_TIMEOUT = 20000
const STOP_POLL_INTERVAL = 500

// Share only in-flight reads. A completed poll must not hide subsequent changes.
const reads = new Map<string, Map<string, Promise<unknown>>>()
function read<Value>(
  project: string,
  key: string,
  load: (current: () => boolean) => Promise<Value>
): Promise<Value> {
  let queries = reads.get(project)
  if (!queries) {
    queries = new Map()
    reads.set(project, queries)
  }
  const existing = queries.get(key)
  if (existing) return existing as Promise<Value>
  const pending = Promise.resolve().then(() => load(() => reads.get(project) === queries))
  queries.set(key, pending)
  const settled = (): void => {
    if (queries.get(key) === pending) queries.delete(key)
  }
  void pending.then(settled, settled)
  return pending
}

async function write<Value>(project: string, pending: Promise<Value>): Promise<Value> {
  const value = await pending
  // A refresh after a mutation must not join a read started before the mutation.
  reads.delete(project)
  snapshots.delete(project)
  return value
}

function loadStatuses(project: string, ids: string[]) {
  const sessionIds = [...new Set(ids)].sort()
  if (!sessionIds.length) return Promise.resolve([])
  return read(project, JSON.stringify(['status', sessionIds]), () =>
    loadSessionStatus(sessionIds, {}, AbortSignal.timeout(REQUEST_TIMEOUT))
  )
}

export async function stopScheduleSession(
  project: string,
  task: string,
  session: string
): Promise<void> {
  const conversation = await loadScheduleConversation(project, task)
  const run = conversation.runs.find((entry) => entry.session_id === session)
  if (!run?.busy && run?.status !== 'running') return
  if (!(await interruptSession(session)).ok) throw new Error('schedule_interrupt_failed')
  const deadline = Date.now() + REQUEST_TIMEOUT
  while (Date.now() < deadline) {
    const latest = await loadScheduleConversation(project, task)
    const current = latest.runs.find((entry) => entry.session_id === session)
    if (!current || (!current.busy && current.status !== 'running')) return
    await new Promise((resolve) => setTimeout(resolve, STOP_POLL_INTERVAL))
  }
  throw new Error('schedule_interrupt_timeout')
}
const route = (project: string): string =>
  `/api/serve/projects/${encodeURIComponent(project)}/schedules`

async function request<Value>(
  path: string,
  method = 'GET',
  body?: unknown,
  signal?: AbortSignal
): Promise<Value> {
  const response = await apiFetch(path, {
    method,
    cache: 'no-store',
    signal,
    timeoutMs: REQUEST_TIMEOUT,
    ...(body
      ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
      : {}),
  })
  if (!response.ok) {
    const result = await response.json().catch(() => null)
    throw new Error(typeof result?.detail === 'string' ? result.detail : 'schedule_request_failed')
  }
  return response.json() as Promise<Value>
}
async function projectSnapshot<Value extends Pick<ScheduleSnapshot, 'runs'>>(
  project: string,
  value: Value
): Promise<Value> {
  const ids = value.runs.flatMap((run) => (run.session_id ? [run.session_id] : []))
  const sessions = await loadStatuses(project, ids)
  return {
    ...value,
    runs: projectRuns(value.runs, sessions),
  }
}
const snapshots = new Map<string, ScheduleSnapshot>()

type HistoricalTask = Pick<ScheduledRun, 'task_id' | 'name'>
export type RunCursor = Pick<ScheduledRun, 'id' | 'started_at'>
const HISTORY_PAGE_SIZE = 20
export async function loadRunPage(
  project: string,
  task: string,
  status: StatusFilter,
  before: RunCursor | null,
  signal: AbortSignal
) {
  const runs: ScheduledRun[] = []
  const batchSize = HISTORY_PAGE_SIZE + 1
  const query = new URLSearchParams({ limit: String(batchSize), include_tasks: 'true' })
  if (task !== ALL_FILTER) query.set('task_id', task)
  if (status !== ALL_FILTER) query.set('status', status)
  let cursor = before
  let tasks: HistoricalTask[] = []
  while (runs.length <= HISTORY_PAGE_SIZE) {
    if (cursor) {
      query.set('before', cursor.id)
      query.set('before_time', String(cursor.started_at))
    }
    const batch = await request<{ runs: ScheduledRun[]; tasks: HistoricalTask[] }>(
      `${route(project)}/history?${query}`,
      'GET',
      undefined,
      signal
    )
    if (query.has('include_tasks')) tasks = batch.tasks
    const visible = await projectSnapshot(project, batch)
    runs.push(...visible.runs.filter((run) => !run.archived))
    if (batch.runs.length < batchSize) break
    query.delete('include_tasks')
    cursor = batch.runs[batch.runs.length - 1]
  }
  return {
    tasks,
    runs: runs.slice(0, HISTORY_PAGE_SIZE),
    next:
      runs.length > HISTORY_PAGE_SIZE
        ? { id: runs[HISTORY_PAGE_SIZE - 1].id, started_at: runs[HISTORY_PAGE_SIZE - 1].started_at }
        : null,
  }
}
/** 侧栏/打开会话已加载的快照，供卡片首帧同步读取创建状态。 */
export const cachedSchedules = (project: string): ScheduleSnapshot | undefined =>
  snapshots.get(project)
export const loadSchedules = (project: string): Promise<ScheduleSnapshot> =>
  read(project, 'snapshot', async (current) => {
    const snapshot = await projectSnapshot(project, await request<ScheduleSnapshot>(route(project)))
    if (current()) snapshots.set(project, snapshot)
    return snapshot
  })
export const loadScheduleGroups = (project: string): Promise<SessionGroup[]> =>
  read(project, 'groups', async () => {
    const groups = await request<SessionGroup[]>(`${route(project)}/groups`)
    const ids = groups.flatMap((group) => group.sessionIds)
    const sessions = await loadStatuses(project, ids)
    const available = new Set(
      sessions.filter((session) => !session.archived).map((session) => session.session_id)
    )
    return groups.flatMap((group) => {
      const sessionIds = group.sessionIds.filter((id) => available.has(id))
      return sessionIds.length ? [{ ...group, sessionIds, entrySessionId: sessionIds[0] }] : []
    })
  })
export const loadScheduleConversation = (
  project: string,
  id: string
): Promise<ScheduleConversation> =>
  read(project, JSON.stringify(['conversation', id]), async () =>
    projectSnapshot(
      project,
      await request<ScheduleConversation>(
        `${route(project)}/${encodeURIComponent(id)}/conversation`
      )
    )
  )
export const openScheduleConversation = (
  project: string,
  id: string
): Promise<{ session_id: string | null }> =>
  request(`${route(project)}/${encodeURIComponent(id)}/conversation`, 'POST')
export const saveSchedule = (
  project: string,
  id: string,
  schedule: Schedule,
  revision?: number,
  enabled = true
): Promise<ScheduledTask> =>
  write(
    project,
    request(`${route(project)}/${encodeURIComponent(id)}`, 'PUT', {
      schedule: schedulePayload(schedule),
      revision: revision ?? null,
      enabled,
    })
  )
export const deleteSchedule = (project: string, task: ScheduledTask): Promise<unknown> =>
  write(
    project,
    request(`${route(project)}/${encodeURIComponent(task.id)}?revision=${task.revision}`, 'DELETE')
  )
export const runSchedule = (project: string, task: ScheduledTask): Promise<{ run_id: string }> =>
  write(project, request(`${route(project)}/${encodeURIComponent(task.id)}/run`, 'POST'))

const RUN_SESSION_POLL_INTERVAL = 500
export async function waitForScheduleRun(project: string, runId: string): Promise<string> {
  const deadline = Date.now() + REQUEST_TIMEOUT
  while (Date.now() < deadline) {
    const snapshot = await loadSchedules(project)
    const run = snapshot.runs.find((entry) => entry.id === runId)
    if (run?.error === 'schedule_model_unavailable') throw new Error(run.error)
    if (run?.session_id) return run.session_id
    if (run && run.status !== 'running') break
    await new Promise((resolve) => setTimeout(resolve, RUN_SESSION_POLL_INTERVAL))
  }
  throw new Error('schedule_run_session_unavailable')
}
