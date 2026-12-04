import type { PreviewScenario } from '../../../../../pdfe/scenarios/contracts.ts'
import { scenario } from '../../../../../pdfe/scenarios/definition.ts'

export const NOTIFICATIONS_SCENARIOS: readonly PreviewScenario[] = [
  scenario(
    'settings-notifications-states',
    '通知',
    ['loaded', 'editing', 'saving', 'error'],
    ['通过原声音控件修改偏好，经模拟状态服务保存并重载确认。'],
    ['不授予原生通知权限、不播放声音、不发送桌面通知；清除提醒需要独立 attention 写入合同和验收。']
  ),
]
