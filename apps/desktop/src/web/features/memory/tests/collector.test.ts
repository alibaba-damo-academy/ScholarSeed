import assert from 'node:assert/strict'
import test from 'node:test'
import { ReadingCollector, memoryObject, type ReadingEvent } from '../collector.ts'

test('ordinary project files are excluded and registered artifacts retain identity', () => {
  assert.equal(memoryObject({ kind: 'project', path: 'report.md' }), null)
  assert.deepEqual(memoryObject({ kind: 'literature', literatureId: 'p' }), {
    kind: 'literature',
    object_id: 'p',
  })
  assert.deepEqual(memoryObject({ kind: 'session-artifact', sessionId: 's', artifactId: 'a' }), {
    kind: 'artifact',
    object_id: 's:a',
  })
})

test('continuous gestures coalesce and unchanged/programmatic positions do not become reading', () => {
  const result: ReadingEvent[] = []
  const collector = new ReadingCollector((event) => result.push(event), 60000)
  const object = { kind: 'literature', object_id: 'p' } as const
  collector.change(object, 'scroll', { page: 1 }, { page: 2 }, false)
  collector.flush()
  assert.equal(result.length, 0)
  collector.change(object, 'scroll', { page: 1 }, { page: 2 }, true)
  collector.change(object, 'scroll', { page: 2 }, { page: 4 }, true)
  collector.flush()
  assert.equal(result.length, 1)
  assert.deepEqual(result[0].before, { page: 1 })
  assert.deepEqual(result[0].after, { page: 4 })
  collector.change(object, 'page', { page: 4 }, { page: 4 }, true)
  assert.equal(result.length, 1)
})

test('project changes split gestures and explicit global scope survives identity resolution', () => {
  const events: ReadingEvent[] = []
  const collector = new ReadingCollector((event) => events.push(event), 60000)
  const global = memoryObject({ kind: 'literature', literatureId: 'paper', project_id: '' })!
  assert.equal(global.project_id, '')
  collector.change(global, 'scroll', { y: 0 }, { y: 10 }, true)
  collector.change({ ...global, project_id: 'project-b' }, 'scroll', { y: 10 }, { y: 20 }, true)
  collector.flush()
  assert.deepEqual(
    events.map((event) => event.project_id),
    ['', 'project-b']
  )
  assert.deepEqual(
    events.map((event) => event.before),
    [{ y: 0 }, { y: 10 }]
  )
})
