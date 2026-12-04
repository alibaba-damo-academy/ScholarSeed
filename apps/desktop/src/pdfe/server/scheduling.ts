import {
  type PreviewSchedulePolicy,
  PREVIEW_CREATED_SCHEDULE,
  SAMPLE_TASKS,
} from '../../renderer/src/features/schedules/scenarios/examples.ts'
import { randomUUID } from 'node:crypto'
import {
  schedulePayload,
  scheduleValid,
  type Schedule,
  type ScheduledRun,
  type ScheduledTask,
} from '../../renderer/src/features/schedules/model.ts'

const ROUTE = /^\/api\/serve\/projects\/([^/]+)\/schedules(?:\/([^/]+)(?:\/(conversation|run))?)?$/
const MOCK_NEXT_OFFSET_SECONDS = 3600
const ID_LIMIT = 200
const MOCK_DAY_SECONDS = 86400
const MOCK_RUN_AGE_SECONDS = 120
const MOCK_RUN_DURATION_SECONDS = 45
const MOCK_TASK_AGE_DAYS = 14

type Reply = { status: number; body: unknown }
type SessionPorts = {
  open: (title: string, result?: ScheduledRun['status']) => string
  available: (id: string) => boolean
}
const ok = (body: unknown): Reply => ({ status: 200, body })
const fail = (status: number, detail: string): Reply => ({ status, body: { detail } })

export function previewScheduleRoute(path: string) {
  const match = ROUTE.exec(path)
  if (!match) return null
  const template =
    '/api/serve/projects/:projectId/schedules' +
    (['groups', 'history'].includes(match[2]) && !match[3]
      ? '/' + match[2]
      : match[2]
        ? '/:scheduleId'
        : '') +
    (match[3] ? '/' + match[3] : '')
  try {
    return {
      template,
      project: decodeURIComponent(match[1]),
      identity: match[2] ? decodeURIComponent(match[2]) : undefined,
      action: match[3],
    }
  } catch {
    return { template, project: '', identity: undefined, action: undefined }
  }
}

export class PreviewSchedules {
  private readRecovered = false
  private readonly tasks = new Map<string, ScheduledTask>()
  private readonly runs: ScheduledRun[] = []
  private readonly anchors = new Map<string, string>()

  constructor(
    private readonly policy?: PreviewSchedulePolicy,
    seedSession?: (task: ScheduledTask, run: ScheduledRun) => string,
    creationSessionId?: string
  ) {
    if (policy === 'created' && creationSessionId) {
      const now = Date.now() / 1000
      const task: ScheduledTask = {
        ...schedulePayload(PREVIEW_CREATED_SCHEDULE.schedule),
        id: `card:${creationSessionId}:${PREVIEW_CREATED_SCHEDULE.cardId}`,
        enabled: true,
        revision: 1,
        created_at: now,
        next_at: Date.parse(PREVIEW_CREATED_SCHEDULE.firstRun) / 1000,
      }
      this.tasks.set(task.id, task)
    }
    if (policy === 'sample' || policy === 'archived') {
      const now = Date.now() / 1000
      for (const sample of SAMPLE_TASKS) {
        const task: ScheduledTask = {
          ...schedulePayload(sample.schedule),
          id: sample.id,
          enabled: sample.enabled,
          revision: 1,
          created_at: now - MOCK_TASK_AGE_DAYS * MOCK_DAY_SECONDS,
          next_at: sample.enabled ? now + MOCK_NEXT_OFFSET_SECONDS : 0,
        }
        this.tasks.set(task.id, task)
        sample.statuses.forEach((status, index) => {
          const started = now - MOCK_RUN_AGE_SECONDS - index * MOCK_DAY_SECONDS
          const run: ScheduledRun = {
            id: randomUUID(),
            task_id: task.id,
            name: task.name,
            status,
            started_at: started,
            finished_at:
              status === 'running'
                ? null
                : status === 'missed'
                  ? started
                  : started + MOCK_RUN_DURATION_SECONDS,
            session_id: null,
            error:
              status === 'failed'
                ? 'schedule_execution_failed'
                : status === 'missed'
                  ? 'schedule_missed'
                  : null,
          }
          if (status !== 'missed' && seedSession) run.session_id = seedSession(task, run)
          this.runs.push(run)
        })
      }
      this.runs.sort((left, right) => right.started_at - left.started_at)
    }
  }

  get enabled(): boolean {
    return Boolean(this.policy)
  }

  recoverRead(): boolean {
    if (this.policy !== 'read-failure') return false
    this.readRecovered = true
    return true
  }

  interrupt(sessionId: string): void {
    const run = this.runs.find(
      (candidate) => candidate.session_id === sessionId && candidate.status === 'running'
    )
    if (!run) return
    run.status = 'interrupted'
    run.finished_at = Date.now() / 1000
  }

  removeSession(sessionId: string): void {
    const index = this.runs.findIndex((run) => run.session_id === sessionId)
    if (index !== -1) this.runs.splice(index, 1)
    for (const [taskId, anchor] of this.anchors) {
      if (anchor === sessionId) this.anchors.delete(taskId)
    }
  }

  request(
    route: NonNullable<ReturnType<typeof previewScheduleRoute>>,
    method: string,
    url: URL,
    body: Record<string, unknown>,
    ports: SessionPorts
  ): Reply {
    const { identity, action } = route
    if (method === 'GET' && identity === 'history' && !action) {
      if (this.policy === 'read-failure' && !this.readRecovered)
        return fail(503, 'schedule_request_failed')
      const params = url.searchParams
      const task = params.get('task_id')
      const status = params.get('status')
      const before = params.get('before')
      const time = Number(params.get('before_time'))
      const ordered = [...this.runs].sort(
        (left, right) => right.started_at - left.started_at || right.id.localeCompare(left.id)
      )
      const matching = ordered.filter(
        (run) =>
          (!task || run.task_id === task) &&
          (!status || run.status === status || (status === 'failed' && run.status === 'missed')) &&
          (!before ||
            run.started_at < time ||
            (run.started_at === time && run.id.localeCompare(before) < 0))
      )
      const names = new Map<string, string>()
      if (params.get('include_tasks') === 'true') {
        for (const run of ordered) if (!names.has(run.task_id)) names.set(run.task_id, run.name)
      }
      return ok({
        runs: matching.slice(0, Number(params.get('limit') ?? 50)),
        tasks: Array.from(names, ([task_id, name]) => ({ task_id, name })),
      })
    }
    if (method === 'GET' && !identity) {
      if (this.policy === 'read-failure' && !this.readRecovered)
        return fail(503, 'schedule_request_failed')
      return ok({ tasks: [...this.tasks.values()], runs: this.runs })
    }
    if (method === 'GET' && identity === 'groups' && !action) {
      const ids = new Set([...this.tasks.keys(), ...this.runs.map((run) => run.task_id)])
      return ok(
        [...ids].flatMap((id) => {
          const runs = this.runs.filter((run) => run.task_id === id)
          const anchor = this.anchors.get(id)
          const sessionIds = [...runs.map((run) => run.session_id), anchor].filter(
            (session): session is string => Boolean(session)
          )
          const entrySessionId = sessionIds.find(ports.available)
          return entrySessionId
            ? [
                {
                  id,
                  title: this.tasks.get(id)?.name ?? runs[0]?.name,
                  entrySessionId,
                  sessionIds,
                },
              ]
            : []
        })
      )
    }
    if (!this.enabled) return fail(404, 'schedule_project_unavailable')
    if (!identity || identity.length > ID_LIMIT) return fail(422, 'schedule_identity_invalid')
    const task = this.tasks.get(identity)
    const runs = this.runs.filter((run) => run.task_id === identity)
    if (action === 'conversation' && (method === 'GET' || method === 'POST')) {
      let anchor = this.anchors.get(identity) ?? null
      const available =
        [...runs.map((run) => run.session_id), anchor].find((id): id is string =>
          Boolean(id && ports.available(id))
        ) ?? null
      if (method === 'GET') {
        if (!task && !runs.length) return fail(404, 'schedule_not_found')
        return ok({ task: task ?? null, runs, initial_session_id: anchor, session_id: available })
      }
      if (available) return ok({ session_id: available })
      if (!task) return fail(404, 'schedule_not_found')
      anchor = ports.open(task.name)
      this.anchors.set(identity, anchor)
      return ok({ session_id: anchor })
    }
    if (!action && method === 'PUT') {
      if (task && (body.revision === undefined || body.revision === null)) return ok(task)
      if (task ? body.revision !== task.revision : body.revision != null)
        return fail(409, 'schedule_conflict')
      const schedule = body.schedule as Schedule | undefined
      if (
        !schedule ||
        typeof schedule !== 'object' ||
        !scheduleValid(schedule) ||
        typeof body.enabled !== 'boolean'
      )
        return fail(422, 'schedule_invalid')
      const now = Date.now() / 1000
      const saved = {
        ...schedulePayload(schedule),
        id: identity,
        enabled: body.enabled,
        revision: (task?.revision ?? 0) + 1,
        created_at: task?.created_at ?? now,
        next_at: task?.next_at ?? now + MOCK_NEXT_OFFSET_SECONDS,
      }
      this.tasks.set(identity, saved)
      return ok(saved)
    }
    if (!task) return fail(404, 'schedule_not_found')
    if (!action && method === 'DELETE') {
      if (url.searchParams.get('revision') !== String(task.revision))
        return fail(409, 'schedule_conflict')
      this.tasks.delete(identity)
      this.anchors.delete(identity)
      return ok({ ok: true })
    }
    if (action === 'run' && method === 'POST') {
      const now = Date.now() / 1000
      const id = randomUUID()
      this.runs.unshift({
        id,
        task_id: identity,
        name: task.name,
        status: 'completed',
        started_at: now,
        finished_at: now,
        session_id: ports.open(task.name, 'completed'),
        error: null,
      })
      return ok({ ok: true, run_id: id })
    }
    return fail(405, 'schedule_request_failed')
  }
}
