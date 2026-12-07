import assert from 'node:assert/strict'
import test from 'node:test'
import { VisitCollector, watchVisit, type VisitEvent } from '../visits.ts'

test('foreground time excludes background and caps inactive reading without polling', () => {
  let now = 1000
  const events: VisitEvent[] = []
  const visit = new VisitCollector(
    { kind: 'literature', object_id: 'paper' },
    (e) => events.push(e),
    () => now
  )
  visit.visibility(true, 'visible')
  now += 90000
  visit.visibility(false, 'background')
  assert.equal(events.length, 2)
  assert.equal(events[1].action, 'close')
  assert.equal(events[1].visible_ms, 90000)
  assert.equal(events[1].active_ms, 60000)
  now += 300000
  visit.visibility(true, 'visible')
  now += 5000
  visit.activity()
  now += 5000
  visit.visibility(false, 'hidden')
  assert.equal(events[3].visible_ms, 10000)
  assert.equal(events[3].active_ms, 10000)
  assert.equal(events[3].interaction_count, 1)
  assert.notEqual(events[0].visit_id, events[2].visit_id)
})

test('repeated visibility updates and disposal never double count a visit', () => {
  let now = 0
  const events: VisitEvent[] = []
  const visit = new VisitCollector(
    { kind: 'artifact', object_id: 's:a' },
    (e) => events.push(e),
    () => now
  )
  visit.activity()
  visit.visibility(false, 'hidden')
  assert.equal(events.length, 0)
  visit.visibility(true, 'visible')
  now += 5000
  visit.visibility(true, 'visible')
  visit.visibility(false, 'disposed')
  visit.visibility(false, 'disposed')
  assert.deepEqual(
    events.map((e) => e.action),
    ['open', 'close']
  )
  assert.equal(events[1].visible_ms, 5000)
  assert.equal(events[1].active_ms, 5000)
})

test('disabling discards an unfinished visit and enabling starts fresh', () => {
  let now = 0
  const events: VisitEvent[] = []
  const visit = new VisitCollector(
    { kind: 'literature', object_id: 'p' },
    (e) => events.push(e),
    () => now
  )
  visit.visibility(true, 'visible')
  now = 10000
  visit.discard()
  now = 100000
  visit.visibility(true, 'enabled')
  now += 2000
  visit.visibility(false, 'hidden')
  assert.equal(events.length, 3)
  assert.equal(events[2].visible_ms, 2000)
  assert.notEqual(events[0].visit_id, events[1].visit_id)
})

test('focus inside a reader iframe stays foreground and pagehide settles the visit', async (context) => {
  const originalIntersection = globalThis.IntersectionObserver
  const originalMutation = globalThis.MutationObserver
  let intersect: (entries: { isIntersecting: boolean }[]) => void = () => {}
  globalThis.IntersectionObserver = class {
    constructor(callback: typeof intersect) {
      intersect = callback
    }
    observe() {}
    disconnect() {}
  } as unknown as typeof IntersectionObserver
  globalThis.MutationObserver = class {
    observe() {}
    disconnect() {}
  } as unknown as typeof MutationObserver
  context.after(() => {
    globalThis.IntersectionObserver = originalIntersection
    globalThis.MutationObserver = originalMutation
  })
  const host = new EventTarget()
  const window = Object.assign(new EventTarget(), { setTimeout, clearTimeout })
  const document = Object.assign(new EventTarget(), {
    defaultView: window,
    visibilityState: 'visible',
    hasFocus: () => true,
  })
  const element = Object.assign(host, {
    ownerDocument: document,
    getClientRects: () => [{}],
    querySelectorAll: () => [],
  }) as unknown as HTMLElement
  const events: VisitEvent[] = []
  let now = 1000
  const collector = new VisitCollector(
    { kind: 'literature', object_id: 'p' },
    (e) => events.push(e),
    () => now
  )
  const dispose = watchVisit(
    element,
    collector,
    () => true,
    () => () => {}
  )
  intersect([{ isIntersecting: true }])
  window.dispatchEvent(new Event('blur'))
  await new Promise((resolve) => setTimeout(resolve, 5))
  assert.deepEqual(
    events.map((e) => e.action),
    ['open']
  )
  now += 5000
  window.dispatchEvent(new Event('pagehide'))
  dispose()
  assert.deepEqual(
    events.map((e) => e.action),
    ['open', 'close']
  )
  assert.equal(events[1].active_ms, 5000)
})
