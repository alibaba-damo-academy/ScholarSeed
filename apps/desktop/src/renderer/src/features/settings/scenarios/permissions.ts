import type { PreviewScenario } from '../../../../../pdfe/scenarios/contracts.ts'
import { scenario } from '../../../../../pdfe/scenarios/definition.ts'

export const PERMISSION_SCENARIOS: readonly PreviewScenario[] = [
  {
    ...scenario(
      'settings-permissions-states',
      '权限正常不可用',
      ['loaded', 'unavailable', 'query-error'],
      ['真实权限页消费浏览器 typed unavailable 快照；缺少权限记录时保留查询错误，不伪装已授权。'],
      [
        '仅模拟浏览器不可用快照，不查询或授予原生权限；full-disk 与 notifications 缺记录仍明确报错。',
      ]
    ),
    simulation: { permissions: 'normal' },
  },
  {
    ...scenario(
      'settings-permissions-pending',
      '权限加载等待',
      ['loading', 'unavailable', 'query-error'],
      ['真实查询在有界等待后返回同一不可用快照，等待期间显示真实加载状态。'],
      ['等待为预览桥的模拟响应，不代表原生权限弹窗或系统查询耗时。']
    ),
    simulation: { permissions: 'delayed' },
  },
  {
    ...scenario(
      'settings-permissions-failed',
      '权限查询失败',
      ['loading', 'failed', 'retry-failed'],
      ['查询明确失败；通过原刷新入口再次查询仍失败，不按调用次数自动恢复成功。'],
      ['持续模拟查询失败，不执行原生授权，也不证明真实操作系统故障或恢复。']
    ),
    simulation: { permissions: 'failed' },
  },
]
