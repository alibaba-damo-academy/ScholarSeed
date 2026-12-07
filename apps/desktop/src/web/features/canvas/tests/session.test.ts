import assert from 'node:assert/strict'
import test from 'node:test'
import { DEFAULT_PROJECT_LAYOUT } from '../../../../common/contracts/layout.ts'
import { PLUGIN_DISPLAY_TYPE } from '../../../../common/contracts/plugins.ts'
import { CANVAS_SLOT } from '../../../../../../../packages/ui/canvas.ts'
import type { Thread } from '../../../model.ts'
import { OVERVIEW_TAB } from '../../workbench/tabs.ts'
import { canvasTabId, projectLiveDisplayCard } from '../session.ts'

const thread: Thread = {
  id: 'thread',
  sessionId: 'session',
  title: 'Task',
  conversation: [],
  lastSeq: 0,
}
const state = {
  activeSession: thread.id,
  activeTab: OVERVIEW_TAB.id,
  mainView: 'conversation',
  homeSelectedProjectId: 'project',
  tabs: [OVERVIEW_TAB],
  workbenchLayout: DEFAULT_PROJECT_LAYOUT,
  aiPanel: { cover: true },
  threads: { [thread.id]: thread },
}
const event = {
  v: 2 as const,
  type: 'display_card' as const,
  seq: 1,
  ts: 10,
  session_id: 'session',
  turn_id: 'turn',
  data: {
    card_id: 'card',
    type: PLUGIN_DISPLAY_TYPE,
    component: {
      plugin: 'sample',
      component: 'graph',
      fingerprint: 'v1',
      binding: 'graph/1',
      workbench: true,
    },
    content: { title: '  Graph  ' },
  },
}
const autoOpen = { builtInTitle: 'Canvas' }

test('a new workbench card opens beside the active conversation and keeps other tabs', () => {
  const next = projectLiveDisplayCard(state, thread.id, event, autoOpen)
  const id = canvasTabId(event.data.component.binding)
  assert.ok('activeTab' in next)
  assert.equal(next.activeTab, id)
  assert.equal(next.workbenchLayout.open, true)
  assert.equal(next.workbenchLayout.conversationFull, false)
  assert.deepEqual(next.tabs, [
    ...state.tabs,
    {
      id,
      kind: 'canvas',
      title: 'Graph',
      closable: true,
      projectId: 'project',
      canvasSessionId: thread.id,
    },
  ])
  assert.equal(next.threads[thread.id].conversation[0]?.kind, 'display_card')

  const builtIn = {
    ...event,
    data: {
      ...event.data,
      component: { ...event.data.component, component: CANVAS_SLOT, workbench: false },
    },
  }
  const builtInResult = projectLiveDisplayCard(state, thread.id, builtIn, autoOpen)
  assert.ok('tabs' in builtInResult)
  assert.equal(builtInResult.tabs.at(-1)?.title, 'Canvas')
})

test('catch-up, another session and an inline card project without opening the workbench', () => {
  const inline = {
    ...event,
    data: { ...event.data, component: { ...event.data.component, workbench: false } },
  }
  for (const next of [
    projectLiveDisplayCard(state, thread.id, event),
    projectLiveDisplayCard({ ...state, activeSession: 'other' }, thread.id, event, autoOpen),
    projectLiveDisplayCard(state, thread.id, inline, autoOpen),
  ]) {
    assert.equal(next.threads?.[thread.id].conversation[0]?.kind, 'display_card')
    assert.equal('tabs' in next, false)
    assert.equal('workbenchLayout' in next, false)
  }
})

test('updating an existing card does not reopen its closed workbench tab', () => {
  const first = projectLiveDisplayCard(state, thread.id, event, autoOpen)
  assert.ok(first.threads)
  const updated = { ...event, seq: 2, data: { ...event.data, content: { title: 'Updated graph' } } }
  const next = projectLiveDisplayCard(
    { ...state, threads: first.threads },
    thread.id,
    updated,
    autoOpen
  )
  assert.equal('tabs' in next, false)
  const card = next.threads?.[thread.id].conversation[0]
  assert.equal(card?.kind === 'display_card' && card.card.content.title, 'Updated graph')
})
