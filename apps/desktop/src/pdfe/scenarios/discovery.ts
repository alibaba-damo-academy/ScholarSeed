import type { PreviewScenario } from './contracts.ts'
import zh from '../console/locales/zh.json' with { type: 'json' }
import { scenario } from './definition.ts'

export const PAPER_DISCOVERY: PreviewScenario = {
  ...scenario(
    'paper-discovery-curated',
    zh.paperDiscovery,
    ['populated', 'filtered', 'opened'],
    [zh.paperDiscoveryExpected]
  ),
  titleKey: 'paperDiscovery',
  feature: 'paper-discovery',
  expectedKeys: ['paperDiscoveryExpected'],
  limitationKeys: ['paperDiscoveryLimitation'],
  simulation: {
    schedules: 'empty',
    paperDiscovery: true,
    browser: { seed: 'empty', surface: { seed: 'empty', paperPdf: true } },
  },
}

export const PAPER_SEARCH: PreviewScenario = {
  ...scenario(
    'paper-search-reasoning',
    zh.paperSearchReasoning,
    ['populated', 'filtered', 'opened'],
    [zh.paperSearchReasoningExpected]
  ),
  titleKey: 'paperSearchReasoning',
  feature: 'paper-discovery',
  expectedKeys: ['paperSearchReasoningExpected'],
  limitationKeys: ['paperDiscoveryLimitation'],
  simulation: {
    schedules: 'empty',
    paperDiscovery: true,
    browser: { seed: 'empty', surface: { seed: 'empty', paperPdf: true } },
  },
}

export const PAPER_FULLTEXT: PreviewScenario[] = [
  ['paper-fulltext-success', 'paperFulltextSuccess', 'success'],
  ['paper-fulltext-retry', 'paperFulltextRetry', 'fail-once'],
].map(([id, titleKey, fulltext]) => ({
  ...PAPER_DISCOVERY,
  id,
  title: zh[titleKey as 'paperFulltextSuccess' | 'paperFulltextRetry'],
  titleKey: titleKey as 'paperFulltextSuccess' | 'paperFulltextRetry',
  expectedKeys: ['paperFulltextExpected'],
  simulation: {
    ...PAPER_DISCOVERY.simulation,
    literature: {
      seed: 'empty',
      read: 'normal',
      detail: 'normal',
      write: 'normal',
      fulltext: fulltext as 'success' | 'fail-once',
    },
  },
}))
