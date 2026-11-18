import { ReadingCollector, memoryObject, type ReadingEvent } from './collector'
import { perception, type PerceptionAction } from '../../contracts/perception'
import { VisitCollector, watchVisit, type VisitEvent } from './visits'
import { Outbox } from './outbox'

const ROOT = '/api/serve/perception'
const MAX_ATTEMPTS = 2
const REQUEST_TIMEOUT_MS = 15000
let enabled = false
let settingsKnown = false
let settingsRevision = 0
const listeners = new Set<() => void>()
export const subscribeEnabled = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
export const enabledSnapshot = (): boolean | null => (settingsKnown ? enabled : null)
function publishEnabled(value: boolean): void {
  enabled = value
  settingsKnown = true
  for (const listener of listeners) listener()
}
let loading: Promise<void> | null = null
let sending = false
type Event = (ReadingEvent | VisitEvent | (PerceptionAction & { event_id: string })) & {
  observed_at?: number
}
let outbox: Outbox<Event> | null = null
let deliveryScope = ''
const collectors = new Set<ReadingCollector>()
export let deliveryError = false

export async function memoryRequest<T>(
  path: string,
  body?: unknown,
  method = 'POST',
  signal?: AbortSignal
): Promise<T> {
  const response = await fetch(`${window.scholarseed?.getApiBase() ?? ''}${ROOT}/${path}`, {
    method,
    signal: signal
      ? AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)])
      : AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    credentials: 'include',
    keepalive: path === 'visits',
    headers: { 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  if (!response.ok) throw new DeliveryFailure(response.status)
  return response.json() as Promise<T>
}

class DeliveryFailure extends Error {
  constructor(readonly status: number) {
    super('memory_request_failed')
  }
}

function enqueue(event: Event): void {
  if (!enabled || !outbox) return
  try {
    if (!outbox.append({ ...event, observed_at: Date.now() / 1000 })) deliveryError = true
    void drain()
  } catch {
    deliveryError = true
  }
}

export async function refreshEnabled(): Promise<void> {
  if (loading) return loading
  const revision = settingsRevision
  loading = memoryRequest<{ enabled: boolean; delivery_scope: string }>(
    'settings',
    undefined,
    'GET'
  )
    .then((result) => {
      if (revision !== settingsRevision) return
      if (!result.delivery_scope) throw new Error('perception_scope_unavailable')
      if (deliveryScope !== result.delivery_scope) {
        for (const collector of collectors) collector.discard()
        publishEnabled(false)
        outbox = new Outbox<Event>(window.localStorage, result.delivery_scope)
        deliveryScope = result.delivery_scope
      }
      if (!result.enabled) outbox?.clear()
      publishEnabled(result.enabled)
      void drain()
    })
    .catch(() => {
      if (revision === settingsRevision) deliveryError = true
    })
    .finally(() => {
      loading = null
    })
  return loading
}

export async function configure(enabledValue: boolean): Promise<void> {
  settingsRevision++
  const result = await memoryRequest<{ enabled: boolean }>(
    'settings',
    { enabled: enabledValue },
    'PUT'
  )
  publishEnabled(result.enabled)
  if (!enabled) {
    outbox?.clear()
    for (const collector of collectors) collector.discard()
  }
  if (enabled) void drain()
}

async function drain(): Promise<void> {
  if (sending) return
  sending = true
  try {
    while (outbox?.peek() && enabled) {
      const current = outbox
      const scope = deliveryScope
      const event = current.peek()!
      let success = false
      for (let attempt = 0; attempt < MAX_ATTEMPTS && !success; attempt++) {
        if (!enabled || current !== outbox || scope !== deliveryScope) break
        try {
          await memoryRequest(
            'subject_type' in event ? 'actions' : 'visit_id' in event ? 'visits' : 'reading',
            {
              ...event,
              delivery_scope: scope,
            }
          )
          current.acknowledge(event.event_id)
          success = true
        } catch (error) {
          deliveryError = true
          if (error instanceof DeliveryFailure && [400, 404, 422].includes(error.status)) {
            current.acknowledge(event.event_id)
            success = true
          }
        }
      }
      if (!success) {
        console.warn('perception_reading_delivery_failed', event.event_id)
        break
      }
    }
  } finally {
    sending = false
  }
}

let installed = false
export function installPerception(): void {
  if (installed) return
  installed = true
  void refreshEnabled()
  window.addEventListener('online', () => {
    void refreshEnabled()
  })
  perception.current = {
    object: memoryObject,
    action(input) {
      if (JSON.stringify(input.before) === JSON.stringify(input.after)) return
      enqueue({ ...input, event_id: crypto.randomUUID() })
    },
    watch(source, element) {
      const object = memoryObject(source)
      if (!object) return () => {}
      void refreshEnabled()
      const collector = new VisitCollector(object, enqueue)
      return watchVisit(element, collector, () => enabled, subscribeEnabled)
    },
    reader(source) {
      void refreshEnabled()
      const object = memoryObject(source)
      const collector = new ReadingCollector(enqueue)
      collectors.add(collector)
      return {
        change: (action, before, after, user) => {
          if (enabled) collector.change(object, action, before, after, user)
        },
        flush: () => {
          collector.flush()
          collectors.delete(collector)
        },
      }
    },
  }
}
