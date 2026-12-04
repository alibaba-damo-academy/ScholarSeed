import type { PreviewScenario } from '../../../../../pdfe/scenarios/contracts.ts'
import { scenario } from '../../../../../pdfe/scenarios/definition.ts'

export const DEVELOPER_SCENARIOS: readonly PreviewScenario[] = [
  {
    ...scenario(
      'settings-developer-states',
      '模拟 API Key 管理',
      ['loaded', 'editing', 'created', 'secret-hidden', 'revoked', 'rotated', 'reloaded'],
      ['原列表展示模拟普通及托管记录；通过原控件生成一次性展示值、关闭、重载、吊销及轮换。'],
      [
        '所有展示值明确不可认证，托管准备仅维护当前实例模拟摘要；不签发真实凭据、不对齐会话、不复制到系统剪贴板。账号服务不在本仓库，错误码与限额属于预览差异，不能据此宣称真实账号安全验收。',
      ]
    ),
    simulation: { account: 'ready', developer: { read: 'sample', write: 'normal' } },
  },
  {
    ...scenario(
      'settings-developer-empty',
      '模拟 API Key 空列表',
      ['empty'],
      ['原页面显示空列表，保留手动生成入口；该场景不补模拟托管记录。'],
      ['模拟托管准备返回 ready:false，不建立任何技能凭据环境。']
    ),
    simulation: { account: 'ready', developer: { read: 'empty', write: 'normal' } },
  },
  {
    ...scenario(
      'settings-developer-pending',
      '模拟 API Key 读取等待',
      ['loading', 'loaded'],
      ['原加载行和禁用生成入口保持到有界列表回执，随后显示同一实例记录。']
    ),
    simulation: { account: 'ready', developer: { read: 'delayed', write: 'normal' } },
  },
  {
    ...scenario(
      'settings-developer-failed',
      '模拟 API Key 读取失败',
      ['error', 'retry-failed'],
      ['原错误及重试入口可见；再次读取仍失败，不按请求次数伪造恢复。']
    ),
    simulation: { account: 'ready', developer: { read: 'failed', write: 'normal' } },
  },
  {
    ...scenario(
      'settings-developer-save-pending',
      '模拟 API Key 操作等待',
      ['editing', 'saving', 'created'],
      ['原生成动作在途禁用变更入口，单次回执后显示不可认证的模拟展示值。']
    ),
    simulation: { account: 'ready', developer: { read: 'sample', write: 'delayed' } },
  },
  {
    ...scenario(
      'settings-developer-save-failed',
      '模拟 API Key 操作失败重试',
      ['editing', 'error', 'retried', 'created'],
      ['首次合法变更明确失败，原名称保留；再次按原生成按钮成功，不产生半记录。']
    ),
    simulation: { account: 'ready', developer: { read: 'sample', write: 'fail-once' } },
  },
]
