import assert from 'node:assert/strict'
import { test } from 'node:test'
import { conversationEntries, conversationSections } from './navigation.ts'

test('Markdown has a separate directory while the original body remains in dialogue', () => {
  assert.equal(conversationSections.find((section) => section.id === 'markdown')?.items.length, 12)
  assert.ok(
    conversationSections
      .find((section) => section.id === 'dialogue')
      ?.items.some((item) => item.id === 'conversation-body')
  )
})

test('processing has its own group after dialogue with independent components', () => {
  assert.deepEqual(
    conversationSections.map((section) => section.id),
    ['input', 'dialogue', 'markdown', 'processing', 'charts', 'workbench', 'a2ui']
  )
  assert.deepEqual(
    conversationSections
      .find((section) => section.id === 'processing')
      ?.items.map((item) => item.id),
    ['conversation-tools', 'conversation-plan', 'conversation-exceptions']
  )
})

test('conversation directory merges permission and literature confirmation into one entry', () => {
  assert.deepEqual(
    conversationSections.map((section) => section.id),
    ['input', 'dialogue', 'markdown', 'processing', 'charts', 'workbench', 'a2ui']
  )
  assert.deepEqual(
    conversationEntries.map((entry) => entry.id),
    [
      'prototype-overview',
      'conversation-messages',
      'conversation-images',
      'conversation-files',
      'conversation-context',
      'conversation-artifact-files',
      'conversation-artifact-images',
      'conversation-citation-sources',
      'conversation-citation-markers',
      'conversation-body',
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
      'conversation-tools',
      'conversation-plan',
      'conversation-exceptions',
      'conversation-chart',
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

test('charts is a separate category reusing the official Plot preview', () => {
  const charts = conversationSections.find((section) => section.id === 'charts')
  assert.deepEqual(charts?.items, [
    {
      id: 'conversation-chart',
      labelKey: 'chartPreview.general',
      number: '27',
      status: 'available',
      preview: 'Plot',
    },
  ])
})

test('dialogue components keep artifacts, citations, body, confirmation and clarification in order', () => {
  assert.deepEqual(
    conversationSections[1].items.map(({ id, number }) => ({ id, number })),
    [
      { id: 'conversation-artifact-files', number: '05' },
      { id: 'conversation-artifact-images', number: '06' },
      { id: 'conversation-citation-sources', number: '07' },
      { id: 'conversation-citation-markers', number: '08' },
      { id: 'conversation-body', number: '09' },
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
