import { NAME_LIMIT, PROMPT_LIMIT, newSchedule, type Schedule } from './model.ts'

export const FIXED_RECOMMENDATIONS = [
  { example: 'papers', kind: 'paper' },
  { example: 'report', kind: 'session' },
  { example: 'files', kind: 'file' },
] as const
export const RECOMMENDATION_WIDE_WIDTH = 640
export type RecommendationKind = (typeof FIXED_RECOMMENDATIONS)[number]['kind']

export function recommendationDraft(
  kind: RecommendationKind,
  text: { name: string; prompt: string }
): Schedule {
  const schedule = newSchedule()
  schedule.name = text.name.slice(0, NAME_LIMIT)
  schedule.prompt = text.prompt.slice(0, PROMPT_LIMIT)
  if (kind === 'session') {
    schedule.weekdays = [4]
    schedule.time = '17:00'
  }
  if (kind === 'file') schedule.frequency = 'monthly'
  return schedule
}
