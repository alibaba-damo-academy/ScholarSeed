import type { PreviewScenario } from '../../../../../pdfe/scenarios/contracts.ts'
import zh from '../../../../../pdfe/console/locales/zh.json' with { type: 'json' }
import { homeScenario, scenario } from '../../../../../pdfe/scenarios/definition.ts'

export const MEMORY_SCENARIOS: readonly PreviewScenario[] = [
  {
    ...scenario(
      'settings-memory-states',
      '记忆管理与会话更新',
      ['loaded', 'disabled', 'cleared'],
      ['分别控制全局与项目记忆，查看文件与清空确认；会话任务概览按五维显示本次新增和修改。'],
      ['仅使用隔离样本，不读写本机记忆文件、不调用算法；刷新页面恢复样本。']
    ),
    simulation: { memory: 'sample' },
  },
  {
    ...scenario(
      'settings-memory-empty',
      '记忆空态',
      ['empty'],
      ['无记忆时保留开关与目录入口，清空按钮不可用。'],
      ['仅模拟空态，不读写本机文件。']
    ),
    simulation: { memory: 'empty' },
  },
]

export const HOME_MEMORY_REVIEW: PreviewScenario = {
  ...homeScenario(
    'home-memory-review',
    zh.memoryReview,
    ['empty', 'updated', 'many'],
    ['memoryReviewExpected'],
    ['memoryReviewLimitation']
  ),
  titleKey: 'memoryReview',
  section: 'areaDaily',
  simulation: { memory: 'review' },
}
