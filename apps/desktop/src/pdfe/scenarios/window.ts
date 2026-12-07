import type { PreviewScenario } from './contracts.ts'
import { scenario } from './definition.ts'

export const CLOSE_SCENARIOS: readonly PreviewScenario[] = [
  {
    ...scenario(
      'surface-close-states',
      '关闭确认',
      ['closed', 'open', 'completed'],
      ['通过共享关闭弹层选择取消、退出或最小化，记录真实 typed renderer 回调及记住选项。'],
      ['回调只保存在预览宿主，不关闭浏览器或发出原生窗口请求。']
    ),
    simulation: { close: 'success' },
  },
  {
    ...scenario(
      'surface-close-pending',
      '关闭提交等待',
      ['open', 'pending', 'completed'],
      [
        '实际点击后显示共享 pending 状态并禁用控件；等待有界的模拟宿主回执后完成，不代表真实跨进程时序。',
      ],
      ['不模拟原生退出竞争、托盘或跨进程生命周期。']
    ),
    simulation: { close: 'delayed' },
  },
  {
    ...scenario(
      'surface-close-failed',
      '关闭失败与重试',
      ['open', 'failed', 'retried'],
      ['首次本地回调失败后共享弹层显示错误并保留选项，通过原按钮重试完成。'],
      ['仅为 renderer 回调状态演示，不代表真实宿主失败或已退出应用。']
    ),
    simulation: { close: 'fail-once' },
  },
]
