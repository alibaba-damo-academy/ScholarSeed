import assert from 'node:assert/strict'
import test from 'node:test'
import { memoryFiles, mergeMemoryGroups, perceptionGroups } from '../files.ts'
import type { MemoryGroup } from '../context.ts'

const group: MemoryGroup = {
  id: 'A',
  scope: 'project',
  name: 'Rainfall',
  path: '/projects/A/memory',
  entries: [
    {
      id: 'A:1',
      dimension: 'focus',
      content: 'SQLite original',
      change: 'added',
      sessionId: 'session-A',
      source: 'literature:paper',
      updatedAt: '2026-11-18T00:00:00Z',
    },
  ],
  documents: [
    {
      name: 'research-focus.md',
      path: '/projects/A/memory/research-focus.md',
      dimension: 'focus',
      content: '# Manual heading\n\n[Perception#A:1] SQLite original',
      updatedAt: '2026-11-18T00:00:00Z',
    },
  ],
}

test('real files expose actual content and paths without inventing an index file', () => {
  const files = memoryFiles(group)
  assert.equal(files.length, 1)
  assert.equal(files[0].path, group.documents![0].path)
  assert.equal(files[0].content, group.documents![0].content)
  assert.ok(files[0].content?.includes('Manual heading'))
  assert.equal(
    files.some((file) => file.name === 'MEMORY.md'),
    false
  )
})

test('missing real files are not synthesized from SQLite entries', () => {
  assert.deepEqual(memoryFiles({ ...group, documents: [] }), [])
})

test('conversation updates are isolated by the recorded session', () => {
  assert.equal(memoryFiles(group, 'session-A').length, 1)
  assert.deepEqual(memoryFiles(group, 'session-B'), [])
})

test('a manual-only file remains previewable and preserves its native path', () => {
  const path = 'C:\\Research\\memory\\research-focus.md'
  const files = memoryFiles({
    ...group,
    entries: [],
    documents: [{ ...group.documents![0], path }],
  })
  assert.equal(files[0].path, path)
  assert.equal(files[0].updatedAt, '2026-11-18T00:00:00Z')
})

test('conversation and perception libraries share a directory row without losing real files or sessions', () => {
  const conversationEntry = {
    ...group.entries[0],
    id: 'conversation',
    sessionId: 'old',
    sessionIds: ['old', 'merged'],
  }
  const conversation: MemoryGroup = {
    ...group,
    entries: [conversationEntry],
    documents: undefined,
    files: [
      {
        name: 'MEMORY.md',
        path: '/conversation/MEMORY.md',
        text: '# Published overview',
        entries: [conversationEntry],
        updatedAt: conversationEntry.updatedAt,
      },
    ],
  }
  const merged = mergeMemoryGroups([conversation], [group])
  assert.equal(merged.length, 1)
  assert.deepEqual(
    merged[0].entries.map((entry) => entry.id),
    ['conversation', 'A:1']
  )
  const files = memoryFiles(merged[0])
  assert.equal(files.length, 2)
  assert.equal(files[0].text, '# Published overview')
  assert.equal(files[1].text, group.documents![0].content)
  assert.deepEqual(merged[0].entries[0].sessionIds, ['old', 'merged'])
  // Overview files are deliberately excluded from conversation-scoped dimension updates.
  assert.equal(memoryFiles(merged[0], 'session-A').length, 1)
  assert.equal(memoryFiles(merged[0], 'unrelated').length, 0)
})

test('scope and project identities remain separate, including empty/manual-only file libraries', () => {
  const groups = mergeMemoryGroups(
    [group],
    [
      { ...group, id: 'B', entries: [], documents: [] },
      { ...group, id: 'global', scope: 'global' },
    ]
  )
  assert.deepEqual(
    groups.map((item) => item.id),
    ['A', 'B', 'global']
  )
  assert.deepEqual(memoryFiles(groups[1]), [])
})

test('perception transport adaptation preserves source identity, timestamps and documents', () => {
  const groups = perceptionGroups({
    enabled: { global: true, project: true },
    captureEnabled: true,
    groups: [
      {
        ...group,
        entries: [
          {
            ...group.entries[0],
            updatedAt: 0,
            source: { kind: 'literature', object_id: 'paper', project_id: 'A' },
          },
        ],
      },
    ],
  })
  assert.equal(groups[0].entries[0].source, 'literature:paper')
  assert.equal(groups[0].entries[0].updatedAt, '1970-01-01T00:00:00.000Z')
  assert.equal(memoryFiles(groups[0])[0].text, group.documents![0].content)
})

test('one shared physical dimension file previews disk bytes and keeps both owners session updates', () => {
  const conversationEntry = {
    ...group.entries[0],
    id: 'conversation',
    source: 'conversation',
    sessionId: 'old',
    sessionIds: ['old', 'merged'],
  }
  const conversation: MemoryGroup = {
    ...group,
    documents: undefined,
    entries: [conversationEntry],
    files: [
      {
        name: 'research-focus.md',
        path: group.documents![0].path,
        dimension: 'focus',
        text: '# Old conversation-only snapshot',
        entries: [conversationEntry],
        updatedAt: conversationEntry.updatedAt,
      },
    ],
  }
  const actualContent = '# Manual notes\nConversation memory\nPerception memory'
  const perception: MemoryGroup = {
    ...group,
    documents: [{ ...group.documents![0], content: actualContent }],
  }
  const merged = mergeMemoryGroups([conversation], [perception])[0]
  const files = memoryFiles(merged)
  assert.equal(files.length, 1)
  assert.equal(files[0].path, group.documents![0].path)
  assert.equal(files[0].text, actualContent)
  assert.deepEqual(
    files[0].entries.map((entry) => entry.id),
    ['conversation', 'A:1']
  )
  assert.equal(memoryFiles(merged, 'merged').length, 1)
  assert.equal(memoryFiles(merged, 'session-A').length, 1)
  assert.deepEqual(files[0].entries[0].sessionIds, ['old', 'merged'])
  assert.equal(
    memoryFiles(mergeMemoryGroups([conversation], [{ ...perception, documents: [] }])[0])[0].text,
    '# Old conversation-only snapshot'
  )
})

test('duplicate entries in a shared file retain all recorded conversation identities', () => {
  const file = {
    name: 'research-focus.md',
    path: group.documents![0].path,
    dimension: 'focus' as const,
    entries: group.entries,
    updatedAt: group.entries[0].updatedAt,
  }
  const merged = mergeMemoryGroups(
    [{ ...group, documents: undefined, files: [file] }],
    [
      {
        ...group,
        documents: undefined,
        files: [
          { ...file, entries: [{ ...group.entries[0], sessionId: 'new', sessionIds: ['second'] }] },
        ],
      },
    ]
  )[0]
  assert.equal(memoryFiles(merged).length, 1)
  assert.equal(memoryFiles(merged)[0].entries.length, 1)
  assert.deepEqual(memoryFiles(merged)[0].entries[0].sessionIds, ['session-A', 'second', 'new'])
})
