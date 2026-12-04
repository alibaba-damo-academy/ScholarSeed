import type { PreviewScenario } from '../../../../../pdfe/scenarios/contracts.ts'
import { scenario } from '../../../../../pdfe/scenarios/definition.ts'

export const MODELS_SCENARIOS: readonly PreviewScenario[] = [
  {
    ...scenario(
      'settings-models-states',
      '模型连接只读样本',
      ['loaded', 'filtered', 'details'],
      [
        '展示受审、未启用且无密钥的模拟连接；原搜索筛选、详情与已选模型读取正常，重载仍为同一实例数据。',
      ],
      [
        '仅模拟连接资料读取；无真实凭据或 OAuth，不执行探测、发现、推理或配置写入，原可见编辑控件不代表对应能力已接入。',
      ]
    ),
    simulation: { modelProfiles: { read: 'sample' } },
  },
  {
    ...scenario(
      'settings-models-empty',
      '模型连接未配置',
      ['empty'],
      ['真实界面无已保存连接和活动详情；仍保留产品的未添加厂商入口，不复制空列表页面。'],
      ['只读空配置，不提供真实凭据、OAuth、探测、发现或推理；不声明新增连接能力可用。']
    ),
    simulation: { modelProfiles: { read: 'empty' } },
  },
  {
    ...scenario(
      'settings-models-pending',
      '模型连接读取等待',
      ['loading', 'loaded'],
      ['真实连接读取在途显示加载状态，随后呈现同一受审模拟连接。'],
      ['延迟仅模拟 HTTP 回执；无真实凭据，不执行连接、发现或推理。']
    ),
    simulation: { modelProfiles: { read: 'delayed' } },
  },
  {
    ...scenario(
      'settings-models-failed',
      '模型连接读取失败',
      ['error', 'retry-failed'],
      ['读取持续失败，使用原重试入口再次查询仍显示明确错误。'],
      ['不按次数伪造恢复；无真实凭据，不执行连接、发现或推理。']
    ),
    simulation: { modelProfiles: { read: 'failed' } },
  },
]
