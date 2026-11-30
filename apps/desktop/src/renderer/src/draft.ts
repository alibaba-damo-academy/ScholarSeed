import type {
  AssistantContextRef,
  ComposerReference,
  ProjectContextPolicy,
  SearchScope,
} from './contracts/assistant'
const REFERENCE_TYPES = ['file', 'directory', 'skill']
const PROJECT_POLICIES = ['auto_project', 'explicit_only']
const SEARCH_SCOPES = ['disabled', 'academic', 'web']

export interface ConversationDraft {
  text: string
  refs: ComposerReference[]
  template?: ComposerTemplateContent
  context?: {
    refs: AssistantContextRef[]
    projectPolicy: ProjectContextPolicy
    searchScope: SearchScope
  }
}

function readTemplate(template: unknown, text: string): ComposerTemplateContent | undefined {
  if (!template || typeof template !== 'object') return undefined
  const { prefix, suffix, label, placeholder, value, defaultValue } =
    template as Partial<ComposerTemplateContent>
  if (
    typeof prefix === 'string' &&
    typeof suffix === 'string' &&
    typeof label === 'string' &&
    typeof placeholder === 'string' &&
    typeof value === 'string' &&
    prefix + value + suffix === text
  ) {
    return {
      prefix,
      suffix,
      label,
      placeholder,
      value,
      ...(typeof defaultValue === 'string' ? { defaultValue } : {}),
    }
  }
  return undefined
}

export function composerDraftKey(sessionId: string | null, scopeKey: string | null): string | null {
  return sessionId
    ? JSON.stringify(['session', sessionId])
    : scopeKey
      ? JSON.stringify(['scope', scopeKey])
      : null
}

export function readComposerDrafts(raw: string | null | undefined): Map<string, ConversationDraft> {
  if (!raw) return new Map()
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return new Map()
    return new Map(
      parsed
        .filter((entry): entry is [string, ConversationDraft] => {
          if (!Array.isArray(entry) || entry.length !== 2 || typeof entry[0] !== 'string')
            return false
          const draft = entry[1]
          return (
            draft !== null &&
            typeof draft === 'object' &&
            typeof draft.text === 'string' &&
            Array.isArray(draft.refs) &&
            draft.refs.every(
              (reference: ComposerReference) =>
                reference !== null &&
                typeof reference === 'object' &&
                REFERENCE_TYPES.includes(reference.type) &&
                typeof reference.id === 'string' &&
                typeof reference.title === 'string' &&
                typeof reference.path === 'string'
            ) &&
            (!draft.context ||
              (Array.isArray(draft.context.refs) &&
                draft.context.refs.every(
                  (reference: AssistantContextRef) =>
                    reference !== null &&
                    typeof reference === 'object' &&
                    typeof reference.ref_id === 'string' &&
                    typeof reference.kind === 'string' &&
                    typeof reference.source_id === 'string' &&
                    typeof reference.label === 'string'
                ) &&
                PROJECT_POLICIES.includes(draft.context.projectPolicy) &&
                SEARCH_SCOPES.includes(draft.context.searchScope)))
          )
        })
        .map(([key, { template, ...draft }]) => [
          key,
          {
            ...draft,
            template: readTemplate(template, draft.text),
            refs: draft.refs.map((reference) =>
              reference.type !== 'skill' && reference.localSource
                ? { ...reference, localSource: {} }
                : reference
            ),
          },
        ])
    )
  } catch {
    return new Map()
  }
}

export function serializeComposerDrafts(drafts: ReadonlyMap<string, ConversationDraft>): string {
  return JSON.stringify([...drafts], (key, value) => (key === 'localSource' ? {} : value))
}

export type ComposerDraftUpdate = string | ((current: string) => string)

interface ComposerTemplateContent {
  prefix: string
  suffix: string
  label: string
  placeholder: string
  defaultValue?: string
  value: string
}

export interface ComposerTemplate extends ComposerTemplateContent {
  generation: number
}

export interface ComposerDraftStore {
  getSnapshot: () => string
  prepareSubmission: () => string
  getRevision: () => number
  getScope: () => number
  reset: (value?: string, template?: ComposerTemplateContent) => void
  set: (update: ComposerDraftUpdate) => void
  subscribe: (listener: () => void) => () => void
  getTemplate: () => ComposerTemplate | null
  setTemplate: (template: Omit<ComposerTemplate, 'value' | 'generation'>) => void
  fillTemplate: (value: string) => void
  editTemplateText: (part: 'prefix' | 'suffix', text: string) => void
  finishTemplate: () => void
}

export function createComposerDraftStore(initialValue = ''): ComposerDraftStore {
  let value = initialValue
  let revision = 0
  let scope = 0
  let template: ComposerTemplate | null = null
  const listeners = new Set<() => void>()
  const notify = (): void => {
    revision += 1
    for (const listener of listeners) listener()
  }
  const set = (update: ComposerDraftUpdate): void => {
    const next = typeof update === 'function' ? update(value) : update
    if (next === value) return
    value = next
    template = null
    notify()
  }
  const updateTemplate = (part: 'prefix' | 'value' | 'suffix', text: string): void => {
    if (!template || template[part] === text) return
    template = { ...template, [part]: text }
    value = template.prefix + template.value + template.suffix
    notify()
  }

  return {
    getSnapshot: () => value,
    prepareSubmission: () => {
      if (template && !template.value.trim() && template.defaultValue?.trim()) {
        updateTemplate('value', template.defaultValue)
      }
      return value
    },
    getRevision: () => revision,
    getScope: () => scope,
    reset: (next = '', savedTemplate) => {
      scope += 1
      if (savedTemplate || template || value !== next) {
        template = savedTemplate ? { ...savedTemplate, generation: revision + 1 } : null
        value = next
        notify()
      }
    },
    getTemplate: () => template,
    setTemplate: (next) => {
      template = { ...next, value: '', generation: revision + 1 }
      value = next.prefix + next.suffix
      notify()
    },
    fillTemplate: (next) => updateTemplate('value', next),
    editTemplateText: updateTemplate,
    finishTemplate: () => {
      if (!template?.value.trim()) return
      template = null
      notify()
    },
    set,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}

export function restoreComposerDraft(submitted: string, current: string): string {
  return current.trim() ? `${submitted}\n${current}` : submitted
}
