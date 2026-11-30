import type { ConvItem, Thread } from '../../model'
import { USER_INTERRUPT_REASON } from '../../model.ts'
import { RESEARCH_SOURCES } from './Sources.ts'

export const TOOL_MATERIAL_STATES = [
  'running',
  'streaming',
  'completed',
  'failed',
  'paused',
  'search',
] as const
export type ToolMaterialState = (typeof TOOL_MATERIAL_STATES)[number]
type SampleText = (
  key:
    | `conversation.toolSample.${'request' | 'intro' | 'next' | 'readResult' | 'searchResult' | 'failure' | 'answer' | 'partial' | 'queryOne' | 'queryTwo' | 'queryThree' | 'resultTitle'}`
    | (typeof RESEARCH_SOURCES)[number]['titleKey']
    | 'processTemplate.searchQuery'
) => string
const SAMPLE_TURN = 'material-tools-turn'
export type RecordContent = 'tool' | 'authorization' | 'clarification' | 'compression' | 'search'
export type RecordStatus = 'success' | 'error' | 'expired'
export type RecordOutcome = 'completed' | 'interrupted' | 'failed'
export const PROCESS_LABELS = {
  tool: { labelKey: 'processTemplate.tool' },
  authorization: { labelKey: 'processTemplate.authorization' },
  clarification: { labelKey: 'processTemplate.clarification' },
  compression: { labelKey: 'processTemplate.compression' },
  search: { labelKey: 'processTemplate.search' },
  success: { labelKey: 'processTemplate.success' },
  error: { labelKey: 'processTemplate.error' },
  expired: { labelKey: 'processTemplate.expired' },
  completed: { labelKey: 'processTemplate.completed' },
  interrupted: { labelKey: 'processTemplate.interrupted' },
  failed: { labelKey: 'processTemplate.failed' },
  running: { labelKey: 'processTemplate.running' },
  paused: { labelKey: 'processTemplate.paused' },
  info: { labelKey: 'processTemplate.info' },
  warning: { labelKey: 'processTemplate.warning' },
  content: { labelKey: 'processTemplate.content' },
  execution: { labelKey: 'processTemplate.execution' },
  feedback: { labelKey: 'processTemplate.feedback' },
  normal: { labelKey: 'processTemplate.normal' },
  overflow: { labelKey: 'processTemplate.overflow' },
  empty: { labelKey: 'processTemplate.empty' },
  twenty: { labelKey: 'processTemplate.twenty' },
  five: { labelKey: 'processTemplate.five' },
  schedule: { labelKey: 'processTemplate.schedule' },
  sources: { labelKey: 'processTemplate.sources' },
  artifacts: { labelKey: 'processTemplate.artifacts' },
  memory: { labelKey: 'processTemplate.memory' },
} as const
type RecordTextKey =
  | Parameters<SampleText>[0]
  | `processTemplate.requests.${RecordContent}`
  | `processTemplate.compressionStates.${RecordStatus}`
  | `processTemplate.${RecordStatus}`
  | `processTemplate.outcomes.${RecordOutcome}`
  | 'processTemplate.cohort'
  | 'processTemplate.cohortQuestion'
  | 'processTemplate.cohortAnswer'
  | `processTemplate.authorizationStates.${RecordStatus}`
  | `processTemplate.toolStates.${RecordStatus}`
  | `processTemplate.searchStates.${RecordStatus}`

const ANALYSIS_COMMAND =
  'python scripts/analyze_rna_seq.py --input data/counts.tsv --output results/differential-expression'

export function recordMaterial(
  options: { content: RecordContent; status: RecordStatus; outcome: RecordOutcome },
  text: (key: RecordTextKey) => string,
  now: number
): Partial<Thread> {
  const { content, status, outcome } = options
  const sample = toolMaterial(
    content === 'search'
      ? 'search'
      : status === 'error'
        ? 'failed'
        : status === 'expired'
          ? 'paused'
          : 'completed',
    text,
    now
  )
  const prefix: ConvItem[] = [
    {
      kind: 'user',
      itemId: 'record-request',
      turnId: SAMPLE_TURN,
      text: text(`processTemplate.requests.${content}`),
      startedAt: now - SAMPLE_TIMING.total,
    },
  ]
  let records = sample.conversation!.filter(
    (item) => item.kind === (content === 'search' ? 'web_search' : 'tool')
  )
  if (content === 'tool')
    records = [
      {
        kind: 'tool',
        itemId: 'record-analysis',
        toolId: 'record-analysis',
        turnId: SAMPLE_TURN,
        name: 'exec_command',
        status: status === 'success' ? 'done' : status === 'error' ? 'error' : 'cancelled',
        input: { command: ANALYSIS_COMMAND },
        result: text(`processTemplate.toolStates.${status}`),
        startedAt: now - SAMPLE_TIMING.total,
        completedAt: now,
      },
    ]
  if (content === 'search' && status !== 'success')
    records = [
      ...records.map((item) =>
        item.kind === 'web_search' ? { ...item, results: [], resultCount: 0 } : item
      ),
      {
        kind: 'status',
        itemId: 'record-search-status',
        turnId: SAMPLE_TURN,
        text: text(`processTemplate.searchStates.${status}`),
        tone: 'tension',
      },
    ]
  if (content === 'compression')
    records = [
      {
        kind: 'status',
        itemId: 'record-compaction',
        turnId: SAMPLE_TURN,
        text: text(`processTemplate.compressionStates.${status}`),
        compactionPhase: status === 'success' ? 'completed' : 'failed',
        tone: status === 'success' ? 'inference' : 'tension',
        retainOnHistoryRefresh: true,
      },
    ]
  if (content === 'authorization' || content === 'clarification')
    records = [
      {
        kind: 'hil',
        itemId: `record-${content}`,
        turnId: SAMPLE_TURN,
        requestId: `record-${content}`,
        hilKind: content === 'authorization' ? 'command_approval' : 'question',
        title: text(`processTemplate.requests.${content}`),
        command: content === 'authorization' ? ANALYSIS_COMMAND : undefined,
        hilState: status === 'expired' ? 'stale' : status === 'error' ? 'cancelled' : 'resolved',
        resolved: text(`processTemplate.${status}`),
        ...(status === 'expired' ? { resolvedMessage: { kind: 'stale' as const } } : {}),
        ...(status === 'error' ? { resolvedMessage: { kind: 'cancelled' as const } } : {}),
        ...(content === 'clarification'
          ? {
              questions: [
                {
                  id: 'cohort',
                  header: text('processTemplate.cohort'),
                  question: text('processTemplate.cohortQuestion'),
                  options: [],
                },
              ],
              answers: status === 'success' ? { cohort: text('processTemplate.cohortAnswer') } : {},
            }
          : {}),
      },
    ]
  // Permission requests disappear from real transcript history. The subsequent
  // tool row carries execution/denial; an expired request never executes a tool.
  if (content === 'authorization')
    records.push(
      status === 'expired'
        ? {
            kind: 'status',
            itemId: 'record-authorization-expired',
            turnId: SAMPLE_TURN,
            text: text('processTemplate.authorizationStates.expired'),
          }
        : {
            kind: 'tool',
            itemId: 'record-authorized-command',
            toolId: 'record-authorized-command',
            turnId: SAMPLE_TURN,
            name: 'exec_command',
            status: status === 'success' ? 'done' : 'cancelled',
            input: { command: ANALYSIS_COMMAND },
            result: text(`processTemplate.authorizationStates.${status}`),
            startedAt: now - SAMPLE_TIMING.total,
            completedAt: now,
          }
    )
  return {
    ...sample,
    running: false,
    activeTurnId: null,
    status: outcome === 'failed' ? 'failed' : 'done',
    turnOutcomes: { [SAMPLE_TURN]: outcome },
    conversation: [
      ...prefix,
      ...records,
      ...(outcome === 'interrupted'
        ? [
            {
              kind: 'status' as const,
              turnId: SAMPLE_TURN,
              itemId: 'record-stop',
              text: '',
              interruptionReason: USER_INTERRUPT_REASON,
            },
          ]
        : [
            {
              kind: 'agent' as const,
              turnId: SAMPLE_TURN,
              itemId: 'record-answer',
              text: text(`processTemplate.outcomes.${outcome}`),
            },
          ]),
    ],
  }
}
const SAMPLE_TIMING = { total: 23_000, first: 1_000, second: 10_000 } as const

export function toolMaterial(
  state: ToolMaterialState,
  text: SampleText,
  now: number
): Partial<Thread> {
  const running = state === 'running' || state === 'streaming'
  const startedAt = now - SAMPLE_TIMING.total
  const first: ConvItem = {
    kind: 'tool',
    toolId: 'material-tool-read',
    itemId: 'material-tool-read',
    turnId: SAMPLE_TURN,
    batchId: 'material-batch-read',
    name: 'read',
    status: 'done',
    input: { command: 'Read project research notes (sample)' },
    result: text('conversation.toolSample.readResult'),
    startedAt,
    completedAt: startedAt + SAMPLE_TIMING.first,
  }
  const second: ConvItem = {
    kind: 'tool',
    toolId: 'material-tool-search',
    itemId: 'material-tool-search',
    turnId: SAMPLE_TURN,
    batchId: 'material-batch-search',
    name: 'paper_search',
    status:
      state === 'running'
        ? 'running'
        : state === 'failed'
          ? 'error'
          : state === 'paused'
            ? 'cancelled'
            : 'done',
    input: { query: text('conversation.toolSample.queryOne') },
    result:
      state === 'running' || state === 'paused'
        ? undefined
        : text(
            state === 'failed'
              ? 'conversation.toolSample.failure'
              : 'conversation.toolSample.searchResult'
          ),
    startedAt: startedAt + SAMPLE_TIMING.first,
    ...(state === 'running' ? {} : { completedAt: startedAt + SAMPLE_TIMING.second }),
  }
  const search: ConvItem = {
    kind: 'web_search',
    searchId: 'material-web-search',
    itemId: 'material-web-search',
    turnId: SAMPLE_TURN,
    batchId: 'material-batch-search',
    status: 'done',
    action: {
      type: 'search',
      queries: [text('processTemplate.searchQuery')],
    },
    query: text('processTemplate.searchQuery'),
    results: RESEARCH_SOURCES.map((source, index) => ({
      ...(index === RESEARCH_SOURCES.length - 1 ? {} : { title: text(source.titleKey) }),
      url: source.url,
    })),
    startedAt: startedAt + SAMPLE_TIMING.first,
    completedAt: startedAt + SAMPLE_TIMING.second,
  }
  const conversation: ConvItem[] = [
    {
      kind: 'user',
      turnId: SAMPLE_TURN,
      itemId: 'material-tools-user',
      text: text('conversation.toolSample.request'),
      startedAt,
    },
    {
      kind: 'thinking',
      turnId: SAMPLE_TURN,
      itemId: 'material-tools-intro',
      commentary: true,
      text: text('conversation.toolSample.intro'),
    },
    first,
    {
      kind: 'thinking',
      turnId: SAMPLE_TURN,
      itemId: 'material-tools-next',
      commentary: true,
      text: text('conversation.toolSample.next'),
    },
    state === 'search' ? search : second,
  ]
  if (state === 'paused')
    conversation.push({
      kind: 'status',
      turnId: SAMPLE_TURN,
      itemId: 'material-tools-stop',
      text: '',
      hideIcon: true,
      interruptionReason: USER_INTERRUPT_REASON,
    })
  else if (state !== 'running')
    conversation.push({
      kind: 'agent',
      turnId: SAMPLE_TURN,
      itemId: 'material-tools-answer',
      text: text(
        state === 'streaming'
          ? 'conversation.toolSample.partial'
          : state === 'failed'
            ? 'conversation.toolSample.failure'
            : 'conversation.toolSample.answer'
      ),
    })
  return {
    conversation,
    readOnly: true,
    running,
    status: running ? 'running' : 'done',
    activeTurnId: running ? SAMPLE_TURN : null,
    turnOutcomes: {
      [SAMPLE_TURN]: running ? 'running' : state === 'paused' ? 'interrupted' : 'completed',
    },
    turnTimings: { [SAMPLE_TURN]: { startedAt, ...(running ? {} : { completedAt: now }) } },
    todos: [],
    planSnapshots: [],
    backgroundTasks: {},
    artifacts: [],
  }
}
