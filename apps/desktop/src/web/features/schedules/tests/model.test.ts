import assert from 'node:assert/strict'
import test from 'node:test'
import {
  DAY_HOURS,
  FREQUENCIES,
  HOUR_MINUTES,
  editorTimezone,
  newSchedule,
  schedulePayload,
  scheduleValid,
  snapshotTask,
  validCron,
  validDate,
  type Schedule,
  type ScheduledTask,
} from '../model.ts'

test('form frequencies include custom plans and time choices cover each minute', () => {
  assert.deepEqual(FREQUENCIES, [
    'once',
    'interval',
    'hourly',
    'daily',
    'weekly',
    'monthly',
    'custom',
  ])
  assert.deepEqual(
    DAY_HOURS,
    Array.from({ length: 24 }, (_, index) => index)
  )
  assert.deepEqual(
    HOUR_MINUTES,
    Array.from({ length: 60 }, (_, index) => index)
  )
  assert.equal(newSchedule().timezone, Intl.DateTimeFormat().resolvedOptions().timeZone)
})

test('editing keeps the saved plan timezone instead of the system timezone', () => {
  assert.equal(editorTimezone('America/New_York'), 'America/New_York')
  assert.equal(editorTimezone('  '), Intl.DateTimeFormat().resolvedOptions().timeZone)
  assert.equal(editorTimezone(undefined), Intl.DateTimeFormat().resolvedOptions().timeZone)
})

test('absent and null execution both mean no saved configuration', () => {
  const base = { ...newSchedule(), name: 'Check', prompt: 'Reply once' }
  assert.equal(scheduleValid(base), true)
  assert.equal(scheduleValid({ ...base, execution: null }), true)
  assert.equal(scheduleValid({ ...base, execution: undefined }), true)
  assert.equal(scheduleValid({ ...base, execution: {} as never }), false)
  const payload = schedulePayload({ ...base, execution: null })
  assert.equal('execution' in payload, false)
})

test('task configuration survives serialization without sharing references or permission settings', () => {
  const value: Schedule = {
    ...newSchedule(),
    name: 'Plan',
    prompt: 'Mock',
    execution: {
      model_key: 'model-a',
      reasoning_effort: 'medium',
      references: [{ type: 'skill', id: 'review', path: '/mock/review', title: 'Review' }],
      contexts: [{ kind: 'literature', source_id: 'paper', label: 'Paper', origin: 'explicit' }],
    },
  }
  assert.equal(scheduleValid(value), true)
  const payload = schedulePayload({
    ...value,
    execution: { ...value.execution!, permission: 'auto' },
  } as Schedule)
  assert.deepEqual(payload.execution, value.execution)
  payload.execution!.references[0].title = 'Changed'
  assert.equal(value.execution!.references[0].title, 'Review')
  for (const execution of [
    {},
    { ...value.execution, references: null },
    { ...value.execution, model_key: '' },
  ]) {
    assert.equal(scheduleValid({ ...value, execution } as Schedule), false)
  }
})

test('schedule validation requires instructions and valid calendar fields', () => {
  const empty = newSchedule()
  assert.equal(scheduleValid(empty), false)
  const valid = { ...empty, name: 'Check', prompt: 'Reply once', timezone: 'Asia/Shanghai' }
  assert.equal(scheduleValid(valid), true)
  for (const patch of [
    { weekdays: [] },
    { weekdays: [7] },
    { time: '24:00' },
    { month_day: 32 },
    { month_day: 1.5 },
    { timezone: 'invalid' },
    { prompt: ' ' },
  ]) {
    assert.equal(scheduleValid({ ...valid, ...patch }), false)
  }
  assert.equal(scheduleValid({ ...valid, frequency: 'daily', weekdays: [] }), true)
})

test('extended schedule fields validate and survive the payload', () => {
  const base = { ...newSchedule(), name: 'Check', prompt: 'Reply once' }
  for (const frequency of [
    'once',
    'interval',
    'hourly',
    'daily',
    'weekly',
    'monthly',
    'custom',
  ] as const) {
    const schedule = {
      ...base,
      frequency,
      once_date: '2026-11-07',
      interval_minutes: 30,
      cron: '0 9 * * 1-5',
      month_day: 31,
    }
    assert.equal(scheduleValid(schedule), true)
    assert.deepEqual(schedulePayload(schedule), schedule)
  }
  assert.equal(scheduleValid({ ...base, frequency: 'interval', interval_minutes: 0 }), false)
  assert.equal(scheduleValid({ ...base, frequency: 'interval', interval_minutes: 1.5 }), false)
  assert.equal(validDate('2026-02-30'), false)
  assert.equal(validDate('0000-01-01'), false)
  assert.equal(validDate('2028-02-29'), true)
  for (const cron of ['0 9 * * 1-5', '*/30 * * * *', '0 0 1,15 * 0,7', '0-59/5 9-17 * * *'])
    assert.equal(validCron(cron), true)
  for (const cron of [
    '60 9 * * *',
    '*/0 * * * *',
    '0 9 * * * command',
    '0 9 32 * *',
    '0 9 * * 8',
    '0 9 * *',
    '0/2 * * * *',
  ])
    assert.equal(validCron(cron), false)
})

test('schedule payload strips server metadata and trims user text', () => {
  const input = { ...newSchedule(), name: ' Check ', prompt: ' Reply ', id: 'task', revision: 3 }
  const payload = schedulePayload(input)
  assert.equal(payload.name, 'Check')
  assert.equal(payload.prompt, 'Reply')
  assert.equal('id' in payload, false)
  assert.equal('revision' in payload, false)
})

test('first-frame seed resolves created task from a warm snapshot only', () => {
  const task: ScheduledTask = {
    ...newSchedule(),
    name: 'Check',
    prompt: 'Reply once',
    id: 'card:session:card-1',
    enabled: true,
    revision: 1,
    next_at: 0,
    created_at: 0,
  }
  const snapshot = { tasks: [task], runs: [] }
  assert.equal(snapshotTask(snapshot, task.id), task)
  assert.equal(snapshotTask(snapshot, 'card:session:other'), undefined)
  assert.equal(snapshotTask(undefined, task.id), undefined)
  assert.equal(snapshotTask({ tasks: [], runs: [] }, task.id), undefined)
})
