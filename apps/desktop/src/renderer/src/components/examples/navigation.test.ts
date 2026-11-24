import assert from 'node:assert/strict'
import { test } from 'node:test'
import { conversationEntries, conversationSections } from './navigation.ts'
import { markdownTypes } from './prose.ts'
import { CHART_KINDS } from '../ui/statistics.ts'
import { chartExamples } from '../../../../../../../packages/ui/preview/samples/charts.mjs'

test('Markdown replaces the legacy body and chart directory entries', () => {
  assert.equal(conversationSections.find((section) => section.id === 'markdown')?.items.length, 12)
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
    ['input', 'dialogue', 'markdown', 'processing', 'workbench', 'a2ui']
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
    ['input', 'dialogue', 'markdown', 'processing', 'workbench', 'a2ui']
  )
  assert.deepEqual(
    conversationEntries.map((entry) => entry.id),
    [
      'prototype-overview',
      'conversation-messages',
      'conversation-images',
      'conversation-files',
      'conversation-context',
      'stream',
      'conversation-artifact-files',
      'conversation-artifact-images',
      'conversation-citation-sources',
      'conversation-citation-markers',
      'conversation-confirmation',
      'conversation-clarify',
      'markdown-text',
      'markdown-lists',
      'markdown-quotes',
      'markdown-links',
      'markdown-images',
      'markdown-formulas',
      'markdown-tables',
      'markdown-charts',
      'markdown-citations',
      'markdown-code',
      'markdown-mermaid',
      'markdown-divider',
      'session-artifacts',
      'conversation-tools',
      'conversation-plan',
      'conversation-exceptions',
      'conversation-results',
      'conversation-review',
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
      '12',
      '13',
      '14',
      '15',
      '16',
      '17',
      '18',
      '19',
      '20',
      '21',
      '22',
      '23',
      '24',
      '25',
      '26',
      '27',
      '28',
      '29',
      '30',
      '31',
    ]
  )
})

test('A2UI follows workbench with the existing Canvas and OpenUI directory', () => {
  const a2ui = conversationSections.find((section) => section.id === 'a2ui')
  assert.deepEqual(a2ui?.items, [
    {
      id: 'conversation-canvas',
      labelKey: 'a2uiPreview.canvas',
      number: '30',
      status: 'available',
      preview: 'Canvas',
    },
    {
      id: 'conversation-openui',
      labelKey: 'a2uiPreview.components',
      number: '31',
      status: 'available',
      directory: 'openui',
    },
  ])
})

test('workbench follows charts and reuses the Results and Review previews', () => {
  const workbench = conversationSections.find((section) => section.id === 'workbench')
  assert.deepEqual(
    workbench?.items.map((item) => ({ id: item.id, preview: item.preview })),
    [
      { id: 'conversation-results', preview: 'Results' },
      { id: 'conversation-review', preview: 'Review' },
    ]
  )
})

test('dialogue components keep artifacts, citations, confirmation and clarification in order', () => {
  assert.deepEqual(
    conversationSections[1].items.map(({ id, number }) => ({ id, number })),
    [
      { id: 'stream', number: '05' },
      { id: 'conversation-artifact-files', number: '06' },
      { id: 'conversation-artifact-images', number: '07' },
      { id: 'conversation-citation-sources', number: '08' },
      { id: 'conversation-citation-markers', number: '09' },
      { id: 'conversation-confirmation', number: '10' },
      { id: 'conversation-clarify', number: '11' },
    ]
  )
})

test('user input exposes images, files and references as independent entries', () => {
  assert.deepEqual(
    conversationSections[0].items.map((entry) => entry.id),
    ['conversation-messages', 'conversation-images', 'conversation-files', 'conversation-context']
  )
})
