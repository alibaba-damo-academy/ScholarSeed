export const PREVIEW_LITERATURE = {
  delayMs: 2_000,
  defaultPage: 1,
  pageSize: 50,
  maxPageSize: 200,
  facetLimit: 50,
  recentMs: 7 * 86400 * 1000,
  dayMs: 86400 * 1000,
  disposed: 'preview_literature_disposed',
  busy: 'preview_literature_write_pending',
  readFailure: 'preview_literature_read_unavailable',
  detailFailure: 'preview_literature_detail_unavailable',
  sourceChanged: 'pdf_ai_source_changed',
  writeFailure: 'preview_literature_write_unavailable',
  invalidQuery: 'preview_literature_query_invalid',
  invalid: 'literature_library_invalid',
  notFound: 'LITERATURE_NOT_FOUND',
  projectNotFound: 'unknown_project',
  attachmentNotFound: 'literature_attachment_not_found',
  fulltextFailure: 'FULLTEXT_TIMEOUT',
  noteNotFound: 'literature_note_not_found',
  noteBodyRequired: 'literature_note_body_required',
  noteTitleRequired: 'literature_note_title_required',
  noteConflict: 'literature_note_version_conflict',
  notePrefix: '笔记',
  titles: ['模拟文献：可复现研究流程', '模拟文献：缺失全文附件', '模拟文献：协作设计笔记'],
} as const

export interface PreviewLiteraturePolicy {
  seed: 'sample' | 'empty'
  read: 'normal' | 'delayed' | 'failed'
  detail: 'normal' | 'delayed' | 'failed'
  write: 'normal' | 'delayed' | 'fail-once'
  fulltext?: 'success' | 'fail-once' | 'failed'
}
