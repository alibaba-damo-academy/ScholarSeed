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
        id: 'conversation-images',
        labelKey: 'prototype.images',
        number: '02',
        status: 'available',
      },
      {
        id: 'conversation-files',
        labelKey: 'prototype.files',
        number: '03',
        status: 'available',
      },
      {
        id: 'conversation-context',
        labelKey: 'conversation.context',
        number: '04',
        status: 'available',
      },
    ],
  },
  {
    id: 'dialogue',
    labelKey: 'prototype.groups.dialogue',
    items: [
      {
        id: 'conversation-artifact-files',
        labelKey: 'artifactPreview.file',
        number: '05',
        status: 'available',
      },
      {
        id: 'conversation-artifact-images',
        labelKey: 'artifactPreview.images',
        number: '06',
        status: 'available',
      },
      {
        id: 'conversation-citation-sources',
        labelKey: 'citationPreview.sources',
        number: '07',
        status: 'available',
      },
      {
        id: 'conversation-citation-markers',
        labelKey: 'citationPreview.markers',
        number: '08',
        status: 'available',
      },
      {
        id: 'conversation-body',
        labelKey: 'bodyPreview.title',
        number: '09',
        status: 'available',
      },
      {
        id: 'conversation-confirmation',
        labelKey: 'conversation.approval',
        number: '10',
        status: 'available',
      },
      {
        id: 'conversation-clarify',
        labelKey: 'prototype.clarify',
        number: '11',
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
      number: String(index + 12).padStart(2, '0'),
      status: 'available' as const,
    })),
  },
  {
    id: 'processing',
    labelKey: 'processingPreview.title',
    items: [
      {
        id: 'conversation-tools',
        labelKey: 'conversation.tools',
        number: '24',
        status: 'available',
      },
      { id: 'conversation-plan', labelKey: 'conversation.plan', number: '25', status: 'available' },
      {
        id: 'conversation-exceptions',
        labelKey: 'processingPreview.exceptions',
        number: '26',
        status: 'available',
      },
    ],
  },
  {
    id: 'charts',
    labelKey: 'chartPreview.title',
    items: [
      {
        id: 'conversation-chart',
        labelKey: 'chartPreview.general',
        number: '27',
        status: 'available',
        preview: 'Plot',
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
        number: '28',
        status: 'available',
        preview: 'Results',
      },
      {
        id: 'conversation-review',
        labelKey: 'workbenchPreview.review',
        number: '29',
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
