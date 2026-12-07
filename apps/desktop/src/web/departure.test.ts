import assert from 'node:assert/strict'
import test from 'node:test'
import { SessionDeparture } from './departure.ts'

test('navigation is not deferred without an editor', () => {
  const departure = new SessionDeparture()
  let navigated = false
  assert.equal(
    departure.defer(() => {
      navigated = true
    }),
    false
  )
  assert.equal(navigated, false)
})

test('cancelling keeps the guard and confirming continues only the latest navigation once', async () => {
  const departure = new SessionDeparture()
  const attempts: (() => void)[] = []
  const navigations: string[] = []
  departure.register((proceed) => attempts.push(proceed))
  assert.equal(
    departure.defer(() => navigations.push('cancelled')),
    true
  )
  assert.equal(navigations.length, 0)
  await Promise.resolve()
  assert.equal(
    departure.defer(() => navigations.push('confirmed')),
    true
  )
  attempts[0]()
  assert.equal(navigations.length, 0)
  attempts[1]()
  attempts[1]()
  assert.deepEqual(navigations, ['confirmed'])
  assert.equal(
    departure.defer(() => navigations.push('unnecessary')),
    false
  )
})

test('one synchronous navigation intent preserves every deferred action in order', () => {
  const departure = new SessionDeparture()
  const attempts: (() => void)[] = []
  const navigations: string[] = []
  departure.register((proceed) => attempts.push(proceed))
  departure.defer(() => navigations.push('project'))
  departure.defer(() => navigations.push('view'))
  departure.defer(() => navigations.push('session'))
  assert.equal(attempts.length, 1)
  assert.equal(navigations.length, 0)
  attempts[0]()
  assert.deepEqual(navigations, ['project', 'view', 'session'])
})

test('same-session navigation joins a pending action batch but does not prompt by itself', () => {
  const departure = new SessionDeparture()
  const attempts: (() => void)[] = []
  const navigations: string[] = []
  departure.register((proceed) => attempts.push(proceed))
  assert.equal(
    departure.defer(() => navigations.push('same'), false),
    false
  )
  departure.defer(() => navigations.push('project'))
  assert.equal(
    departure.defer(() => navigations.push('same'), false),
    true
  )
  attempts[0]()
  assert.deepEqual(navigations, ['project', 'same'])
})

test('editor cleanup invalidates pending navigation and cannot release a newer editor', () => {
  const departure = new SessionDeparture()
  const attempts: (() => void)[] = []
  const cleanup = departure.register((proceed) => attempts.push(proceed))
  let navigations = 0
  departure.defer(() => {
    navigations += 1
  })
  cleanup()
  attempts[0]()
  assert.equal(navigations, 0)
  departure.register((proceed) => attempts.push(proceed))
  cleanup()
  assert.equal(
    departure.defer(() => {
      navigations += 1
    }),
    true
  )
  attempts[1]()
  assert.equal(navigations, 1)
})

test('completing the owning edit releases its guard without replaying discarded requests', () => {
  const departure = new SessionDeparture()
  let proceed: (() => void) | undefined
  const complete = departure.register((next) => {
    proceed = next
  })
  let navigations = 0
  departure.defer(() => {
    navigations += 1
  })
  complete()
  proceed?.()
  assert.equal(navigations, 0)
  assert.equal(
    departure.defer(() => {
      navigations += 1
    }),
    false
  )
})
