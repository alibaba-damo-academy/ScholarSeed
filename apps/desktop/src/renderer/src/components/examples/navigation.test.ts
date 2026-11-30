import assert from 'node:assert/strict'
import { test } from 'node:test'
import { businessMenuItems } from './catalog.ts'
import { conversationEntries, conversationSections } from './navigation.ts'
import { markdownTypes } from './prose.ts'
import { CHART_KINDS } from '../ui/statistics.ts'
import { chartExamples } from '../../../../../../../packages/ui/preview/samples/charts.mjs'

test('Markdown replaces the legacy body and chart directory entries', () => {
  assert.deepEqual(
    conversationSections
      .find((section) => section.id === 'dialogue')
      ?.items.filter((item) => item.id === 'markdown')
      .map((item) => item.id),
    ['markdown']
  )
  assert.ok(
    !conversationEntries.some((item) =>
      ['conversation-body', 'conversation-chart'].includes(item.id)
    )
  )
})

test('Markdown chart scenes cover every native Plot kind and retain AreaChart', () => {
  const charts = markdownTypes.find((item) => item.id === 'charts')!
  const kinds = charts.scenes.flatMap(
    (scene) => chartExamples[scene.chartName]?.[0]?.data.model.kind ?? []
  )
  assert.deepEqual(new Set(kinds), new Set(CHART_KINDS))
  assert.ok(charts.scenes.some((scene) => scene.chartName === 'AreaChart'))
})

test('processing has its own group after dialogue with independent components', () => {
  assert.deepEqual(
    conversationSections.map((section) => section.id),
    ['input', 'dialogue', 'processing', 'workbench', 'a2ui']
  )
  assert.deepEqual(
    conversationSections
      .find((section) => section.id === 'processing')
      ?.items.map((item) => item.id),
    ['session-artifacts', 'conversation-tools', 'conversation-plan', 'conversation-exceptions']
  )
})

test('conversation directory merges permission and literature confirmation into one entry', () => {
  assert.deepEqual(
    conversationSections.map((section) => section.id),
    ['input', 'dialogue', 'processing', 'workbench', 'a2ui']
  )
  assert.deepEqual(
    conversationEntries.map((entry) => entry.id),
    [
      'prototype-overview',
      'composer',
      'conversation-messages',
      'conversation-context',
      'stream',
      'conversation-artifact-files',
      'conversation-citation-sources',
      'conversation-citation-markers',
      'conversation-confirmation',
      'conversation-clarify',
      'model-menu',
      'markdown',
      'session-artifacts',
      'conversation-tools',
      'conversation-plan',
      'conversation-exceptions',
      'conversation-results',
      'conversation-canvas',
      'conversation-openui',
    ]
  )
  assert.deepEqual(
    conversationEntries.slice(1).map((entry) => entry.number),
    [
      '01',
      '02',
      '03',
      '04',
      '05',
      '06',
      '07',
      '08',
      '09',
      '10',
      '11',
      '22',
      '23',
      '24',
      '25',
      '26',
      '27',
      '28',
    ]
  )
})

test('A2UI follows workbench with the existing Canvas and OpenUI directory', () => {
  const a2ui = conversationSections.find((section) => section.id === 'a2ui')
  assert.deepEqual(a2ui?.items, [
    {
      id: 'conversation-canvas',
      labelKey: 'a2uiPreview.canvas',
      number: '27',
      status: 'available',
      preview: 'Canvas',
    },
    {
      id: 'conversation-openui',
      labelKey: 'a2uiPreview.components',
      number: '28',
      status: 'available',
      directory: 'openui',
    },
  ])
})

test('workbench exposes the unified research results and review entry', () => {
  const workbench = conversationSections.find((section) => section.id === 'workbench')
  assert.deepEqual(
    workbench?.items.map((item) => ({ id: item.id, preview: item.preview })),
    [{ id: 'conversation-results', preview: 'Results' }]
  )
})

test('dialogue components keep artifacts, citations, confirmation and clarification in order', () => {
  assert.deepEqual(
    conversationSections[1].items.map(({ id, number }) => ({ id, number })),
    [
      { id: 'stream', number: '04' },
      { id: 'conversation-artifact-files', number: '05' },
      { id: 'conversation-citation-sources', number: '06' },
      { id: 'conversation-citation-markers', number: '07' },
      { id: 'conversation-confirmation', number: '08' },
      { id: 'conversation-clarify', number: '09' },
      { id: 'model-menu', number: '10' },
      { id: 'markdown', number: '11' },
    ]
  )
})

test('user input owns Composer alongside messages and context', () => {
  assert.deepEqual(
    conversationSections[0].items.map((entry) => entry.id),
    ['composer', 'conversation-messages', 'conversation-context']
  )
  assert.ok(!businessMenuItems.some((entry) => String(entry.id) === 'composer'))
  assert.ok(!businessMenuItems.some((entry) => String(entry.id) === 'model-menu'))
})
