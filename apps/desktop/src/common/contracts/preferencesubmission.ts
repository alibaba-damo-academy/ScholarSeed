import {
  DEFAULT_RENDERER_PREFERENCES,
  rendererPreferencesEqual,
  type RendererPreferences,
} from './preferences.ts'

export const PREFERENCE_FIELDS = [
  ...Object.keys(DEFAULT_RENDERER_PREFERENCES),
  'onboarding',
  'reasoningPreferences',
  'languageMode',
] as (keyof RendererPreferences)[]
export const PREFERENCE_SUBMISSION_SOURCE = {
  explicit: 'explicit',
  automatic: 'state-effect',
  language: 'language',
  prompts: 'selection-prompts',
  models: 'literature-models',
  onboarding: 'onboarding',
  navigation: 'navigation',
  retry: 'retry',
  shutdown: 'shutdown',
} as const
export type PreferenceSubmissionSource =
  (typeof PREFERENCE_SUBMISSION_SOURCE)[keyof typeof PREFERENCE_SUBMISSION_SOURCE]
export interface PreferenceSubmission {
  writerId: string
  submissionSources: PreferenceSubmissionSource[]
  changedFields: (keyof RendererPreferences)[]
  submittedRevision: number
}
export interface PreferenceReceipt {
  preferences: RendererPreferences
  acknowledgedRevision: number
}

export function preferenceChanges(
  before: RendererPreferences,
  after: RendererPreferences
): (keyof RendererPreferences)[] {
  return PREFERENCE_FIELDS.filter(
    (key) => !rendererPreferencesEqual(before, { ...before, [key]: after[key] })
  )
}

export function parsePreferenceSubmission(value: unknown): PreferenceSubmission | undefined {
  if (value === undefined) return undefined
  if (!value || typeof value !== 'object') throw new Error('Invalid preference submission')
  const record = value as PreferenceSubmission
  if (
    typeof record.writerId !== 'string' ||
    !/^[a-f0-9-]{36}$/.test(record.writerId) ||
    !Number.isSafeInteger(record.submittedRevision) ||
    record.submittedRevision <= 0 ||
    !Array.isArray(record.submissionSources) ||
    !record.submissionSources.length ||
    record.submissionSources.length > Object.keys(PREFERENCE_SUBMISSION_SOURCE).length ||
    !record.submissionSources.every((source) =>
      Object.values(PREFERENCE_SUBMISSION_SOURCE).includes(source)
    ) ||
    !Array.isArray(record.changedFields) ||
    record.changedFields.length > PREFERENCE_FIELDS.length ||
    !record.changedFields.every((key) => PREFERENCE_FIELDS.includes(key))
  )
    throw new Error('Invalid preference submission')
  return {
    writerId: record.writerId,
    submissionSources: [...record.submissionSources],
    changedFields: [...record.changedFields],
    submittedRevision: record.submittedRevision,
  }
}
