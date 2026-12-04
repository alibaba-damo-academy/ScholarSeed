import type { PreviewScenario } from '../../../../../pdfe/scenarios/contracts.ts'
import zh from '../../../../../pdfe/console/locales/zh.json' with { type: 'json' }
import { scenario } from '../../../../../pdfe/scenarios/definition.ts'

export const FEEDBACK_SCENARIOS: readonly PreviewScenario[] = [
  {
    ...scenario(
      'feedback-normal',
      '反馈正常提交',
      ['editing', 'submitting', 'submitted'],
      [zh.feedbackSubmitExpected],
      ['仅模拟服务回执，不采集日志、Trace 或截图，不上传到真实服务。']
    ),
    expectedKeys: ['feedbackSubmitExpected'],
  },
  {
    ...scenario(
      'feedback-failed',
      '反馈提交失败',
      ['editing', 'submitting', 'failed'],
      ['提交后显示模拟服务失败，保留输入并允许重试。'],
      ['本场景持续返回模拟失败；不代表真实服务故障。']
    ),
    simulation: { feedback: 'failed' },
  },
  {
    ...scenario(
      'feedback-rate-limited',
      '反馈频率限制',
      ['editing', 'submitting', 'rate-limited'],
      ['提交后显示频率限制提示，保留输入。'],
      ['本场景持续返回模拟限流；不代表真实服务限流策略。']
    ),
    simulation: { feedback: 'rate-limited' },
  },
]
