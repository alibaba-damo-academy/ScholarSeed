/** Composer belongs to user input. Available means a preview, not product acceptance. */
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
      { id: 'composer', labelKey: 'menu.composer', number: '01', status: 'available' },
      {
        id: 'conversation-messages',
        labelKey: 'conversation.messages',
        number: '02',
        status: 'available',
      },
      {
        id: 'conversation-context',
        labelKey: 'conversation.context',
        number: '03',
        status: 'available',
      },
    ],
  },
  {
    id: 'dialogue',
    labelKey: 'prototype.groups.dialogue',
    items: [
      { id: 'stream', labelKey: 'menu.stream', number: '04', status: 'available' },
      {
        id: 'conversation-artifact-files',
        labelKey: 'artifactPreview.file',
        number: '05',
        status: 'available',
      },
      {
        id: 'conversation-citation-sources',
        labelKey: 'citationPreview.sources',
        number: '06',
        status: 'available',
      },
      {
        id: 'conversation-citation-markers',
        labelKey: 'citationPreview.markers',
        number: '07',
        status: 'available',
      },
      {
        id: 'conversation-confirmation',
        labelKey: 'conversation.approval',
        number: '08',
        status: 'available',
      },
      {
        id: 'conversation-clarify',
        labelKey: 'prototype.clarify',
        number: '09',
        status: 'available',
      },
      { id: 'model-menu', labelKey: 'menu.model-menu', number: '10', status: 'available' },
      { id: 'markdown', labelKey: 'directory.markdown', number: '11', status: 'available' },
    ],
  },
  {
    id: 'processing',
    labelKey: 'processingPreview.title',
    items: [
      {
        id: 'session-artifacts',
        labelKey: 'menu.session-artifacts',
        number: '22',
        status: 'available',
      },
      {
        id: 'conversation-tools',
        labelKey: 'processTemplate.records',
        number: '23',
        status: 'available',
      },
      { id: 'conversation-plan', labelKey: 'conversation.plan', number: '24', status: 'available' },
      {
        id: 'conversation-exceptions',
        labelKey: 'processingPreview.exceptions',
        number: '25',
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
        labelKey: 'processTemplate.research',
        number: '26',
        status: 'available',
        preview: 'Results',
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

/** Hide the implementation-name suffix in localized component directories. */
export function componentDirectoryLabel(label: string): string {
  return /[\p{Script=Han}]/u.test(label)
    ? label
        .replace(/\s*[/ ]+[A-Za-z].*$/, '')
        .replace(/^[A-Za-z][A-Za-z0-9]*\s*(?=[\p{Script=Han}])/u, '')
        .trim()
    : label
}
