import { markdownTypes } from './prose.ts'

/** Order and numbering follow AI 对话区.html, GROUPS and SCENES_RAW. Available means a preview, not product acceptance. */
export const conversationOverview = {
  id: 'prototype-overview',
  labelKey: 'prototype.overview',
  number: '◎',
  status: 'unbuilt',
} as const

export const conversationSections = [
  {
    id: 'input',
    labelKey: 'prototype.groups.input',
    items: [
      {
        id: 'conversation-messages',
        labelKey: 'conversation.messages',
        number: '01',
        status: 'available',
      },
      {
        id: 'conversation-context',
        labelKey: 'conversation.context',
        number: '02',
        status: 'available',
      },
    ],
  },
  {
    id: 'dialogue',
    labelKey: 'prototype.groups.dialogue',
    items: [
      { id: 'stream', labelKey: 'menu.stream', number: '03', status: 'available' },
      {
        id: 'conversation-artifact-files',
        labelKey: 'artifactPreview.file',
        number: '04',
        status: 'available',
      },
      {
        id: 'conversation-citation-sources',
        labelKey: 'citationPreview.sources',
        number: '05',
        status: 'available',
      },
      {
        id: 'conversation-citation-markers',
        labelKey: 'citationPreview.markers',
        number: '06',
        status: 'available',
      },
      {
        id: 'conversation-confirmation',
        labelKey: 'conversation.approval',
        number: '07',
        status: 'available',
      },
      {
        id: 'conversation-clarify',
        labelKey: 'prototype.clarify',
        number: '08',
        status: 'available',
      },
    ],
  },
  {
    id: 'markdown',
    labelKey: 'markdownExamples.title',
    items: markdownTypes.map((item, index) => ({
      id: `markdown-${item.id}` as const,
      labelKey: item.labelKey,
      number: String(index + 9).padStart(2, '0'),
      status: 'available' as const,
    })),
  },
  {
    id: 'processing',
    labelKey: 'processingPreview.title',
    items: [
      {
        id: 'session-artifacts',
        labelKey: 'menu.session-artifacts',
        number: '21',
        status: 'available',
      },
      {
        id: 'conversation-tools',
        labelKey: 'conversation.tools',
        number: '22',
        status: 'available',
      },
      { id: 'conversation-plan', labelKey: 'conversation.plan', number: '23', status: 'available' },
      {
        id: 'conversation-exceptions',
        labelKey: 'processingPreview.exceptions',
        number: '24',
        status: 'available',
      },
    ],
  },
  {
    id: 'workbench',
    labelKey: 'workbenchPreview.title',
    items: [
      {
        id: 'conversation-results',
        labelKey: 'workbenchPreview.results',
        number: '25',
        status: 'available',
        preview: 'Results',
      },
      {
        id: 'conversation-review',
        labelKey: 'workbenchPreview.review',
        number: '26',
        status: 'available',
        preview: 'Review',
      },
    ],
  },
  {
    id: 'a2ui',
    labelKey: 'a2uiPreview.title',
    items: [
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
    ],
  },
] as const

export type ConversationDirectoryEntry =
  typeof conversationOverview | (typeof conversationSections)[number]['items'][number]
export const conversationEntries: readonly ConversationDirectoryEntry[] = [
  conversationOverview,
  ...conversationSections.flatMap(
    (section): readonly ConversationDirectoryEntry[] => section.items
  ),
]
