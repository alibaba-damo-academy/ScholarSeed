import type { PreviewScenario } from '../../../../../pdfe/scenarios/contracts.ts'
import zh from '../../../../../pdfe/console/locales/zh.json' with { type: 'json' }
import { scenario } from '../../../../../pdfe/scenarios/definition.ts'

const SCHEDULE_MANAGEMENT_SCENARIOS: readonly PreviewScenario[] = (
  [
    ['schedules-sample', 'scheduleSample', 'sample', ['populated', 'edited', 'failed']],
    ['schedules-empty', 'scheduleEmpty', 'empty', ['empty', 'created']],
  ] as const
).map(([id, titleKey, policy, states]) => ({
  ...scenario(id, zh[titleKey], states, [zh.scheduleExpected], [zh.scheduleLimitation]),
  titleKey,
  feature: 'scheduled-tasks',
  expectedKeys: ['scheduleExpected'],
  limitationKeys: ['scheduleLimitation'],
  simulation: { schedules: policy },
}))

export const SCHEDULE_SCENARIOS: readonly PreviewScenario[] = [
  ...SCHEDULE_MANAGEMENT_SCENARIOS,
  {
    ...scenario(
      'schedules-archive-partial-failure',
      zh.scheduleArchivePartialFailure,
      ['archived', 'failed'],
      [zh.scheduleArchivePartialFailureExpected],
      [zh.scheduleLimitation]
    ),
    titleKey: 'scheduleArchivePartialFailure',
    feature: 'scheduled-tasks',
    expectedKeys: ['scheduleArchivePartialFailureExpected'],
    limitationKeys: ['scheduleLimitation'],
    simulation: {
      schedules: 'sample',
      archives: { seed: 'empty', read: 'normal', history: 'normal', write: 'fail-once' },
    },
  },
  {
    ...scenario(
      'schedules-load-failure',
      zh.scheduleLoadFailure,
      ['failed', 'empty'],
      [zh.scheduleLoadFailureExpected],
      [zh.scheduleLimitation]
    ),
    titleKey: 'scheduleLoadFailure',
    feature: 'scheduled-tasks',
    expectedKeys: ['scheduleLoadFailureExpected'],
    limitationKeys: ['scheduleLimitation'],
    simulation: { schedules: 'read-failure' },
  },
  ...(
    [
      ['schedules-new-project', 'scheduleNewProject', 'new-project'],
      ['schedules-conversations', 'scheduleConversations', 'conversations'],
      ['schedules-materials', 'scheduleMaterials', 'materials'],
    ] as const
  ).map(([id, titleKey, policy]): PreviewScenario => ({
    ...scenario(
      id,
      zh[titleKey],
      ['populated', 'created'],
      [zh.scheduleRecommendationsExpected],
      [zh.scheduleRecommendationsLimitation]
    ),
    titleKey,
    feature: 'scheduled-tasks',
    expectedKeys: ['scheduleRecommendationsExpected'],
    limitationKeys: ['scheduleRecommendationsLimitation'],
    simulation: { schedules: 'empty', scheduleRecommendations: policy },
  })),
]

export const SCHEDULE_CREATED: PreviewScenario = {
  ...scenario(
    'schedules-created',
    zh.scheduleCreated,
    ['opened', 'created'],
    [zh.scheduleCreatedExpected]
  ),
  titleKey: 'scheduleCreated',
  feature: 'scheduled-tasks',
  expectedKeys: ['scheduleCreatedExpected'],
  limitationKeys: ['scheduleLimitation'],
  simulation: { schedules: 'created' },
}

export const SCHEDULE_CLARIFICATION: PreviewScenario = {
  ...scenario(
    'schedules-clarification',
    zh.scheduleClarification,
    ['opened'],
    [zh.scheduleClarificationExpected]
  ),
  titleKey: 'scheduleClarification',
  feature: 'scheduled-tasks',
  expectedKeys: ['scheduleClarificationExpected'],
  limitationKeys: ['scheduleLimitation'],
  simulation: { schedules: 'clarification' },
}

export const SCHEDULE_ARCHIVED_RUNS: PreviewScenario = {
  ...scenario(
    'schedules-archived-runs',
    zh.scheduleArchivedRuns,
    ['archived', 'opened'],
    [zh.scheduleArchivedRunsExpected],
    [zh.scheduleLimitation]
  ),
  titleKey: 'scheduleArchivedRuns',
  feature: 'scheduled-tasks',
  expectedKeys: ['scheduleArchivedRunsExpected'],
  limitationKeys: ['scheduleLimitation'],
  simulation: { schedules: 'archived' },
}
