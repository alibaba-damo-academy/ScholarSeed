/** Public renderer contract for the global literature catalogue. */
import type { RecordTarget } from './records'

/** `attachment` 不是文献字段，而是「有没有附件」的派生排序键（有=0，无=1）。 */
export type LiteratureSort =
  | 'attachment'
  | 'citation_key'
  | 'item_type'
  | 'bib_type'
  | 'title'
  | 'subtitle'
  | 'creator'
  | 'publication'
  | 'year'
  | 'published_date'
  | 'doi'
  | 'arxiv'
  | 'isbn'
  | 'url'
  | 'volume'
  | 'number'
  | 'pages'
  | 'publisher'
  | 'address'
  | 'created_at'
  | 'updated_at'
  | 'last_read_at'
export type SortOrder = 'asc' | 'desc'
export type AttachmentFilter = 'any' | 'with_pdf' | 'without_pdf'
export interface LiteratureFacet {
  id: string
  name: string
  count: number
  color?: string | null
  parent_id?: string | null
  project_id?: string | null
}
/**
 * 标签 facet 带两个计数口径：count 按当前项目范围（文献中心时即全库），total 始终是全库。
 * 删除标签是全库操作，确认框必须用 total，否则在项目内会少报影响面。
 */
export interface LiteratureTagFacet extends LiteratureFacet {
  total: number
}
export type AttachmentAvailability = 'available' | 'missing'
export interface LiteratureAttachmentSummary {
  id: string
  name: string
  kind: string
  availability: AttachmentAvailability
  created_at?: string
  role: 'primary' | 'supplementary' | 'version'
  version_identifier?: string | null
  has_reading?: boolean
  media_type: string
  size: number | null
  annotation_count: number
  record_target: RecordTarget
}

/**
 * 附件行可以比它的字节活得久(清理被打断、库被回滚、文件被外部移走),
 * 所以「有没有主附件」必须看 availability, 不能只看行在不在。
 */
export const ATTACHMENT_MISSING: AttachmentAvailability = 'missing'
export const isAttachmentAvailable = (
  attachment: { availability: string } | null | undefined
): boolean => attachment != null && attachment.availability !== ATTACHMENT_MISSING
export interface LiteratureSummary {
  id: string
  has_reading?: boolean
  item_type: string
  bib_type: string
  title: string
  creators_display: string
  citation_key?: string | null
  subtitle?: string | null
  abstract?: string | null
  doi?: string | null
  arxiv?: string | null
  isbn?: string | null
  url?: string | null
  volume?: string | null
  number?: string | null
  pages?: string | null
  publisher?: string | null
  address?: string | null
  publication_display: string
  year: number | null
  published_date: string | null
  created_at: string
  updated_at: string
  last_read_at: string | null
  read_progress: number
  is_unread: boolean
  primary_attachment: LiteratureAttachmentSummary | null
  attachments: LiteratureAttachmentSummary[]
  collections: LiteratureFacet[]
  project_collections: LiteratureFacet[]
  tags: LiteratureFacet[]
  projects: LiteratureFacet[]
  version: number
}
export interface NoteSource {
  record_target: { owner: 'literature_attachment'; scope_id: string; subject_id: string }
  source_revision: string
  mark_id: string
  comment_id: string | null
  kind: 'text' | 'user_comment' | 'location'
  page: number
  text: string
  attachment_name: string
}
export interface NotePaperSource {
  id: string
  record_target: NoteSource['record_target']
  source_revision: string
  attachment_name: string
  page: number
  text: string
}
export interface NoteProvenance {
  version: 1
  status?: 'unverified' | 'indexed'
  paragraphs: {
    id: string
    text: string
    display_text?: string
    sources: NoteSource[]
    paper_sources?: NotePaperSource[]
    source_ids?: string[]
  }[]
  unreferenced_sources?: NoteSource[]
  unresolved_source_ids?: string[]
  skipped_paragraphs?: number
  note_sha256?: string
  document_sha256?: string
}

export interface LiteratureNote {
  provenance?: NoteProvenance | null
  id: string
  title: string
  text: string
  created_at: number
  updated_at: number
  version: number
  position: number
}
export interface LiteratureDetail extends LiteratureSummary {
  citation_key?: string | null
  subtitle?: string | null
  abstract?: string | null
  doi?: string | null
  arxiv?: string | null
  isbn?: string | null
  issn?: string | null
  url?: string | null
  volume?: string | null
  number?: string | null
  pages?: string | null
  publisher?: string | null
  address?: string | null
  attachment_count?: number
  note_count?: number
  notes?: LiteratureNote[]
}
export interface LiteratureUpdate {
  fields?: Record<string, string | number | null>
  bib_type?: string
  collection_ids?: string[]
  tag_ids?: string[]
  project_ids?: string[]
  project_collection_ids?: string[]
}
export interface LiteratureQuery {
  q?: string
  collection_id?: string[]
  without_collection?: boolean
  recent?: boolean
  tag_id?: string[]
  project_id?: string
  without_project?: boolean
  item_type?: string[]
  bib_type?: string[]
  year_from?: number
  year_to?: number
  attachment?: AttachmentFilter
  is_unread?: boolean
  sort?: LiteratureSort
  order?: SortOrder
  page?: number
  page_size?: number
}
export interface LiteraturePage {
  items: LiteratureSummary[]
  page: number
  page_size: number
  total: number
  next_cursor: string | null
}
export interface LiteratureCounts {
  all: number
  recent: number
  without_collection: number
  unread: number
  without_fulltext: number
}
/**
 * 有界 facet 维度。年份/类型/期刊这类聚合维度的取值可能上百个, serve 只回计数最大的
 * 一批, 并用 total/truncated 如实说明「这是部分视图」。分类树与标签不套这一层:
 * 少一行用户就点不到。
 */
export interface LiteratureFacetPage<T> {
  total: number
  entries: T[]
  truncated: boolean
}
export interface LiteratureFacets {
  collections: LiteratureFacet[]
  tags: LiteratureTagFacet[]
  item_types: LiteratureFacetPage<LiteratureFacet>
  publications: LiteratureFacetPage<LiteratureFacet>
  years: LiteratureFacetPage<{ value: number; count: number }>
}
/**
 * 侧栏标签云的作用域 facet。与 LiteratureFacets 分开, 因为那一份的 collections 同时
 * 喂着分类树, 不能按分类收窄; 这一份的标签计数按分类收敛并按计数降序。
 */
export interface LiteratureTagFacets {
  tags: LiteratureTagFacet[]
}
export interface LiteratureProject {
  id: string
  name: string
  count: number
  collections: LiteratureFacet[]
}
export interface LiteratureProjects {
  projects: LiteratureProject[]
  current: string
}
export interface LiteratureTask {
  id: string
  kind: string
  status: string
  progress: number
  completed_count: number
  total_count: number
  error?: string | null
  error_code?: string | null
  imported_ids?: string[]
}
/** search_interrupted: 重启后磁盘上只剩创建记录、无法恢复执行的检索（serve 读侧投影）。 */
export type LiteratureSearchStatus =
  | 'pending'
  | 'running'
  | 'completed'
  | 'failed'
  | 'interrupted'
  | 'unknown'
  | 'empty'
  | 'search_interrupted'
export interface LiteratureSearchPaper {
  url?: string | null
  paper_id: string
  title: string
  authors: string[]
  year: number | null
  venue: string
  abstract: string
  citation_count: number | null
  doi: string
  arxiv_id: string
  tier: number | null
  relevance_score?: number | null
  reason: string
  subtopics_covered: string[]
  access: string
  source: string
  decision?: 'included' | 'excluded' | 'candidate'
  decision_reason?: string | null
  fulltext?: 'fulltext' | 'abstract' | 'unknown'
}
export interface LiteratureSearchResult {
  search_summary?: {
    query?: string
    total_rounds?: number
    total_queries?: number
    pool_size?: number
    selected_count?: number
    subtopics?: string[]
    coverage_assessment?: string
  }
  papers: LiteratureSearchPaper[]
}
export interface LiteratureSearchTask {
  id: string
  query: string
  origin?: 'discovery'
  created_at: number
  completed_at?: number | null
  status: LiteratureSearchStatus
  last_seq: number
  output: string
  error?: string | null
  result?: LiteratureSearchResult | null
}
export interface LiteratureSearchEvent {
  schema_version: number
  task_id?: string
  invocation_id?: string
  seq: number
  type: string
  created_at?: number
  data: Record<string, unknown>
}
export interface ApiFailure {
  status: number
  code: string
  message: string
  fields?: Record<string, string>
  request_id?: string
}
export interface LiteratureRef {
  id: string
  title: string
  pdfPath?: string | null
}
export type ResultLibraryState = 'matched' | 'absent' | 'ambiguous' | 'unavailable'

export interface ConversationSearchPaper {
  id: string
  title: string
  authors: string[]
  year: number | null
  venue: string | null
  doi: string | null
  arxiv_id?: string | null
  url: string | null
  abstract: string | null
  reasons: string[]
  access: string
  sources: string[]
  tier?: number | null
  relevance_score?: number | null
  citation_count?: number | null
  decision?: 'included' | 'excluded' | 'candidate'
  decision_reason?: string | null
  fulltext?: 'fulltext' | 'abstract' | 'unknown'
}
export interface SearchCriterion {
  kind: 'intent' | 'years' | 'limit' | 'paper_types' | 'include_criteria' | 'exclude_criteria'
  text: string
  values: string[]
}
export interface ConversationSearchResult {
  schema_version: string
  session_id: string
  run_id: string
  round: number
  status: string
  criteria: string[]
  criteria_details?: SearchCriterion[]
  sources: { name: string; status: string; queries: number | null; candidates: number | null }[]
  candidates: number | null
  deduplicated: number | null
  retained: number
  papers: ConversationSearchPaper[]
  warnings: string[]
  metadata: { artifact_id: string }
  report: { artifact_id: string; path: string; name: string; media_type: string; size: number }
  origin?:
    | 'precise-search'
    | 'literature-review'
    | 'slr-codex'
    | 'agentic-search'
    | 'research-idea-citations'
  selection?: { artifact_id?: string }
  fulltext?: { artifact_id?: string }
  fulltext_authorization?: {
    disposition: 'not_required'
    evidence_kind: 'abstract'
  } | null
}
export interface ReviewArtifact {
  artifact_id: string
  path: string
  name: string
  title: string
  media_type?: string
  size?: number
  sha256: string
}
export interface ReviewSection {
  id: string
  title: string
  description: string
  papers: number
  children: string[]
  comparison_tables: string[]
}
export interface ReviewCheck {
  id: string
  title: string
  verdict: 'PASS' | 'WARN' | 'FAIL' | 'NOT_CHECKED' | 'NOT_APPLICABLE'
  reason: string
}
export interface ReviewCitation {
  number: number | null
  title: string
  authors: string
  year: number | null
  venue: string
}
export interface ReviewEvidence {
  reason: string
  reason_code?: string
  basis: 'fulltext' | 'abstract' | 'unknown'
  extracted_chars: number | null
}
export type ReviewReferenceTarget =
  { kind: 'library'; item_id: string } | { kind: 'web'; url: string }
export interface ReviewReference {
  citation_key: string
  paper_id: string | null
  citation: ReviewCitation
  evidence: ReviewEvidence | null
  target: ReviewReferenceTarget | null
}
export interface ReviewIssue {
  title: string
  detail: string
  paper_ids: string[]
  affected_content: string
  priority: 'urgent' | 'attention' | 'low' | null
}
export interface LiteratureReview {
  schema_version: '1.2'
  workspace: string
  session_id: string
  checkpoint: 'outline' | 'result'
  intent: string
  title: string
  status: 'outline' | 'generated' | 'partial' | 'incomplete' | 'failed'
  generation_status?: 'SUCCESS' | 'PARTIAL_SUCCESS' | 'FAILED' | null
  scope: {
    topic: string | null
    time_range: string
    focus: string[]
    requested_materials: string[]
    project_materials: number | null
    external_materials: number | null
  }
  output: {
    format: 'latex_pdf' | 'markdown' | 'docx' | null
    citation_style: 'numeric' | 'author_year' | 'ieee' | 'acm' | 'gbt7714_2025' | null
    decided_by: 'user' | 'default' | null
  }
  included: number | null
  fulltext: number | null
  abstract_only: number | null
  section_count: number
  sections: ReviewSection[]
  references: {
    cited_count: number | null
    fulltext_cited_count: number | null
    abstract_cited_count: number | null
    rows: ReviewReference[]
  }
  verification: {
    issue_count: number | null
    rows: { check: ReviewCheck | null; issue: ReviewIssue | null }[]
  }
  warnings: string[]
  source_hashes: Record<string, string>
  artifacts: ReviewArtifact[]
}
/** One saved reading asset shared by the PDF reader and literature catalogue. */
export interface ReadingEvidence {
  page: number
  quote: string
  kind?: 'text' | 'table_text' | 'image'
  fragment_id?: string
  region_id?: string
  label?: string
  quads?: number[][]
}
export interface PdfAiContent {
  figure?: { region_id: string; page: number; label: string }
  text: string
  pending?: boolean
  uncertain?: boolean
  evidence?: ReadingEvidence[]
  source_warning?: boolean
  origin?: 'l1' | 'missing'
  citations?: { marker: string; evidence: ReadingEvidence[] }[]
}
export interface ReadingSection {
  key: 'problem' | 'method' | 'results' | 'limitations' | `s${number}`
  title?: string
  items: (PdfAiContent & { path?: string })[]
}
export interface ReadingSummary extends PdfAiContent {
  organized?: boolean
  organization?: 'complete' | 'partial' | 'fallback' | 'abstract'
  paper_type: string
  contribution: PdfAiContent
  claims: PdfAiContent[]
  method: PdfAiContent
  limitations: PdfAiContent
  overview?: PdfAiContent
  sections?: ReadingSection[]
}
export interface ReadingKnowledge {
  reading_depth: 'full' | 'partial' | 'metadata_only'
  completeness: { complete: boolean; missing: string[] }
  extraction_quality: { status: 'READY' | 'DEGRADED'; errors: string[]; attempts: number }
}
export interface ReadingTiming {
  first_seconds?: number
  reading_seconds?: number
  total_seconds?: number
}
export interface ReadingInvocation {
  id: string
  model_key?: string
  prompt_version?: string
  status?: string
  input_tokens?: number | null
  output_tokens?: number | null
  elapsed_seconds?: number
  start_seconds?: number
}
export interface ReadingMetadata {
  task_id?: string
  prompt_version?: string
  reading_version?: string
  l1_status?: string
  l1_reused?: boolean
  l1_retries?: number
  citation_retries?: number
  reading_retries?: number
  l1_diagnostic?: string
  citation_diagnostic?: string
  l1_retry_mode?: string
  l1_retry_includes_original?: boolean
  preparation_seconds?: number
  reading_seconds?: number
  first_item_seconds?: number
  request_seconds?: number | null
  index_cache_hit?: boolean | null
  ui_timing?: ReadingTiming
  invocations?: ReadingInvocation[]
  schema_version: string
  generated_at?: string
  model_key?: string
  input_mode?: 'text_only' | 'text_images'
  image_count?: number
  image_policy?: { version?: string; skipped?: string[] }
  coverage: {
    complete: boolean
    total_pages: number
    included_pages: number[]
    unavailable_pages: number[]
    omissions: unknown[]
  }
  elapsed_seconds: number
  usage: { input_tokens: number | null; output_tokens: number | null; calls: number }
}
export interface ReadingAsset {
  modules?: Record<string, ReadingSummary>
  content?: PdfAiContent
  l1?: ReadingKnowledge
  metadata?: ReadingMetadata
  model_key: string
  revision: string
  response_language?: 'zh' | 'en'
}
export interface ReadingTask {
  task_id: string
  status: string
  model_key?: string
  result?: ReadingAsset
  reading_complete?: boolean
  preview?: ReadingSummary
  error_code?: string
  error_detail?: string
  progress?: { phase: string }
}
export interface ReadingState {
  revision: string
  attachment_id: string
  results: Record<string, ReadingAsset>
  task: ReadingTask | null
}
export const LITERATURE_AUTHORIZATION_ACTIONS = {
  select: 'select',
  authorize: 'authorize',
  reject: 'reject',
} as const
export const LITERATURE_AUTHORIZATION_SLOTS = {
  fixed: 'literature.authorization',
  selectable: 'literature.selection',
} as const
