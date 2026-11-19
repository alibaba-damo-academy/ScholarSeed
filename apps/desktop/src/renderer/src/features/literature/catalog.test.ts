import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

import { catalogue } from './catalog.ts'
import type { LiteratureSummary } from '../../contracts/literature'

test('reading navigation targets one record and is consumed without losing focus', () => {
  catalogue.focus('reading-paper', 'reading')
  assert.equal(catalogue.getSnapshot().readingRequest?.id, 'reading-paper')
  assert.equal(catalogue.getSnapshot().readingRequest?.action, 'reading')
  catalogue.consumeReadingRequest()
  assert.equal(catalogue.getSnapshot().focusedId, 'reading-paper')
  assert.equal(catalogue.getSnapshot().readingRequest, null)
  catalogue.focus('reading-paper', 'reading')
  catalogue.focus('other-paper')
  assert.equal(catalogue.getSnapshot().readingRequest, null)
  catalogue.focus(null)
})

test('discovery reading state survives remounts and remains scoped to its library', () => {
  catalogue.scope(null)
  catalogue.discovery({ paperId: 'flip', topic: 'astro', period: 'month', scroll: 240 })
  catalogue.scope('discovery-other-project')
  assert.equal(catalogue.getSnapshot().discovery.paperId, null)
  catalogue.scope(null)
  assert.deepEqual(catalogue.getSnapshot().discovery, {
    paperId: 'flip',
    topic: 'astro',
    period: 'month',
    scroll: 240,
  })
  catalogue.discovery({ paperId: null, topic: 'all', period: 'week', scroll: 0 })
})

test('custom discovery interests survive library navigation without changing filters', () => {
  catalogue.scope(null)
  catalogue.interests(['蛋白质', 'ai'])
  catalogue.navigate({ q: 'saved paper' })
  catalogue.recommendations()
  assert.deepEqual(catalogue.getSnapshot().discoveryInterests, ['蛋白质', 'ai'])
  assert.equal(catalogue.getSnapshot().query.q, 'saved paper')
  catalogue.interests([])
})

test('reader updates shared rows without clearing project projections or triggering detail reloads', () => {
  const original = {
    id: 'reader-paper',
    title: 'Original',
    version: 1,
    project_collections: [{ id: 'local-collection' }],
  } as LiteratureSummary
  const updated = { ...original, title: 'Updated', version: 2, project_collections: [] }
  catalogue.scope('reader-project')
  catalogue.items([original])
  catalogue.scope(null)
  catalogue.items([{ ...original, project_collections: [] }])
  const before = catalogue.getSnapshot().reload
  catalogue.updateItem(updated)
  assert.equal(catalogue.getSnapshot().items[0].title, 'Updated')
  assert.equal(catalogue.getSnapshot().reload, before)
  assert.equal(catalogue.itemsFresh(), false)
  catalogue.scope('reader-project')
  assert.equal(catalogue.getSnapshot().items[0].title, 'Updated')
  assert.deepEqual(
    catalogue.getSnapshot().items[0].project_collections,
    original.project_collections
  )
  catalogue.updateItem(original)
  assert.equal(catalogue.getSnapshot().items[0].version, 2)
  catalogue.scope(null)
})

test('catalogue reload invalidates rows while retaining active filters', () => {
  for (const projectId of [null, 'delivery-project']) {
    catalogue.scope(projectId)
    catalogue.query({ q: 'retained filter' })
    catalogue.items([])
    const before = catalogue.getSnapshot().reload
    catalogue.reload()
    assert.equal(catalogue.getSnapshot().reload, before + 1)
    assert.equal(catalogue.itemsFresh(), false)
    assert.equal(catalogue.getSnapshot().projectId, projectId)
    assert.equal(catalogue.getSnapshot().query.q, 'retained filter')
  }
  catalogue.scope(null)
})

test('overview and project catalogue keep filters without pagination state', () => {
  for (const projectId of [null, 'single-page-project']) {
    catalogue.scope(projectId)
    catalogue.query({ q: 'single-page', sort: 'title', order: 'asc' })
    catalogue.imported({ q: undefined })
    const query = catalogue.getSnapshot().query
    assert.equal(query.page, undefined)
    assert.equal(query.page_size, undefined)
    assert.equal(query.sort, 'title')
    assert.equal(query.order, 'asc')
    assert.equal(query.project_id, projectId ?? undefined)
  }
  catalogue.scope(null)
})

test('project catalogue preserves its scope through filters and restores each space independently', () => {
  catalogue.scope(null)
  catalogue.query({ q: 'global filter' })
  catalogue.scope('project-a')
  catalogue.query({ q: 'project filter', project_id: undefined })
  catalogue.focus('shared-paper')
  assert.equal(catalogue.getSnapshot().query.project_id, 'project-a')
  catalogue.query({ project_id: 'project-b' })
  assert.equal(catalogue.getSnapshot().query.project_id, 'project-a')
  catalogue.scope('project-b')
  assert.equal(catalogue.getSnapshot().focusedId, null)
  assert.equal(catalogue.getSnapshot().query.q, undefined)
  catalogue.scope(null)
  assert.equal(catalogue.getSnapshot().query.q, 'global filter')
  assert.equal(catalogue.getSnapshot().query.project_id, undefined)
  catalogue.scope('project-a')
  assert.equal(catalogue.getSnapshot().focusedId, null)
  assert.equal(catalogue.getSnapshot().query.q, 'project filter')
  catalogue.scope(null)
})

test('non-detail catalogue actions dismiss the open literature detail', () => {
  catalogue.scope(null)
  catalogue.focusAttachment('paper', 'attachment')
  catalogue.query({ recent: true })
  assert.equal(catalogue.getSnapshot().focusedId, null)
  assert.equal(catalogue.getSnapshot().focusedAttachmentId, null)
  catalogue.focus('paper')
  catalogue.select('paper', true)
  assert.equal(catalogue.getSnapshot().focusedId, null)
  catalogue.scope(null)
})

test('turn selection follows only the visible matching literature scope', () => {
  catalogue.scope('turn-project')
  catalogue.select('paper', true)
  assert.deepEqual(catalogue.selectedForTurn('turn-project', true), ['paper'])
  assert.deepEqual(catalogue.selectedForTurn('turn-project', false), [])
  assert.deepEqual(catalogue.selectedForTurn('another-project', true), [])
  catalogue.select('paper', false)
  assert.deepEqual(catalogue.selectedForTurn('turn-project', true), [])
  catalogue.scope(null)
})

test('panel refresh does not request a literature list reload', () => {
  const before = catalogue.getSnapshot()
  catalogue.reloadPanel()
  const after = catalogue.getSnapshot()
  assert.equal(after.reload, before.reload)
  assert.equal(after.panelReload, before.panelReload + 1)
})

const PANEL_SNAPSHOT = {
  counts: { all: 1, recent: 1, without_collection: 0, unread: 0, without_fulltext: 0 },
  facets: { collections: [], tags: [], item_types: [], publications: [], years: [] },
  projects: [],
} as never
const OVERVIEW_COUNTS = {
  all: 193,
  recent: 0,
  without_collection: 0,
  unread: 0,
  without_fulltext: 0,
}

test('recommendation preview preserves the library working state', () => {
  catalogue.scope(null)
  catalogue.query({ q: 'retained search' })
  catalogue.items([{ id: 'retained-paper' }] as never)
  catalogue.select('retained-paper', true)
  const before = catalogue.getSnapshot()
  catalogue.recommendations()
  const after = catalogue.getSnapshot()
  assert.equal(after.showRecommendations, true)
  assert.deepEqual(after.query, before.query)
  assert.deepEqual(after.items, before.items)
  assert.deepEqual(after.selected, before.selected)
  assert.equal(after.reload, before.reload)
})

test('library navigation and import leave recommendation preview', () => {
  catalogue.scope(null)
  for (const navigate of [
    () => catalogue.navigate(),
    () => catalogue.query({ q: 'paper' }),
    () => catalogue.filter({ tag_id: ['tag'] }),
    () => catalogue.requestImport('local'),
    () => catalogue.focus('paper'),
    () => catalogue.focusAttachment('paper', 'attachment'),
    () => catalogue.scope('discovery-project'),
    () => catalogue.scope(null),
  ]) {
    catalogue.recommendations()
    navigate()
    assert.equal(catalogue.getSnapshot().showRecommendations, false)
  }
  catalogue.consumeImportRequest()
  catalogue.navigate()
})

test('scope remount keeps cached rows for instant paint but revalidates them', () => {
  catalogue.scope(null)
  catalogue.items([{ id: 'cached-paper' }] as never)
  catalogue.panel(PANEL_SNAPSHOT)
  catalogue.tags([{ id: 'cached-tag' }] as never)
  assert.equal(catalogue.itemsFresh(), true)
  assert.equal(catalogue.panelFresh(), true)
  assert.equal(catalogue.tagsFresh(), true)
  catalogue.scope('cached-project')
  catalogue.scope(null)
  // 数据留着: 切回来不闪空态、不转 loading。
  assert.equal(catalogue.getSnapshot().itemsReady, true)
  assert.equal(catalogue.getSnapshot().items[0]?.id, 'cached-paper')
  assert.equal(catalogue.getSnapshot().panel?.counts.all, 1)
  assert.equal(catalogue.getSnapshot().scopedTags[0]?.id, 'cached-tag')
  // 新鲜度清零: 挂载后必须重新取数, 而不是把上一次的快照当成事实。
  assert.equal(catalogue.itemsFresh(), false)
  assert.equal(catalogue.panelFresh(), false)
  assert.equal(catalogue.tagsFresh(), false)
})

test('a mutation in one scope does not freeze the other scope snapshot', () => {
  catalogue.scope(null)
  catalogue.items([{ id: 'overview-paper' }] as never)
  catalogue.panel(PANEL_SNAPSHOT)
  catalogue.scope('mutating-project')
  catalogue.items([{ id: 'project-paper' }] as never)
  // 项目文献库里删除文献: 只失效当前作用域, 全览的存档时间戳原封不动。
  catalogue.reload()
  catalogue.scope(null)
  assert.equal(catalogue.getSnapshot().items[0]?.id, 'overview-paper')
  assert.equal(catalogue.itemsFresh(), false)
  assert.equal(catalogue.panelFresh(), false)
  catalogue.scope(null)
})

test('literature mutations expire the home overview counts cache', () => {
  catalogue.scope(null)
  for (const mutate of [
    () => catalogue.reload(),
    () => catalogue.reloadPanel(),
    () => catalogue.imported({ q: undefined }),
  ]) {
    catalogue.cacheOverviewCounts(OVERVIEW_COUNTS)
    assert.equal(catalogue.overviewCountsFresh(), true)
    mutate()
    assert.equal(catalogue.overviewCountsFresh(), false)
    // 旧值仍然可读: 首页先用它秒开, 再后台刷新成真实计数。
    assert.equal(catalogue.overviewCounts()?.all, 193)
  }
  catalogue.scope(null)
})

test('tag filtering narrows the query without dropping the working selection', () => {
  catalogue.scope(null)
  catalogue.query({ collection_id: ['collection-a'] })
  catalogue.select('paper', true)
  catalogue.focus('paper')
  // 标签是在既有勾选上叠加过滤条件, 不是换作用域: 勾选与打开中的文献都要留住。
  catalogue.filter({ tag_id: ['tag-a'] })
  assert.deepEqual(catalogue.getSnapshot().query.tag_id, ['tag-a'])
  assert.deepEqual(catalogue.getSnapshot().query.collection_id, ['collection-a'])
  assert.deepEqual(catalogue.getSnapshot().selected, ['paper'])
  assert.equal(catalogue.getSnapshot().focusedId, 'paper')
  // 撤到最后一个时 tag_id 回到 undefined, 而不是留一个空数组参与查询。
  catalogue.filter({ tag_id: undefined })
  assert.equal(catalogue.getSnapshot().query.tag_id, undefined)
  assert.deepEqual(catalogue.getSnapshot().selected, ['paper'])
  // 换作用域照旧清勾选: filter 只服务标签, 不改变 query 的语义。
  catalogue.query({ collection_id: ['collection-b'] })
  assert.deepEqual(catalogue.getSnapshot().selected, [])
  catalogue.scope(null)
})
