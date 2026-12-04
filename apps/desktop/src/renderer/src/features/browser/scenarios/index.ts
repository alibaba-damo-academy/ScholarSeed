import type { PreviewScenario } from '../../../../../pdfe/scenarios/contracts.ts'
import type { PreviewBrowserPolicy } from './browser.ts'
import zh from '../../../../../pdfe/console/locales/zh.json' with { type: 'json' }
import { scenario } from '../../../../../pdfe/scenarios/definition.ts'

export function browserSurfaceScenarios(
  prefix: string,
  requiredStates: readonly string[]
): readonly PreviewScenario[] {
  const limitationKeys = ['browserSurfaceHostLimitation', 'browserSurfaceLedgerLimitation'] as const
  const make = (
    suffix: string,
    titleKey: keyof typeof zh,
    states: readonly string[],
    expectedKeys: readonly (keyof typeof zh)[],
    surface: NonNullable<PreviewBrowserPolicy['surface']>
  ): PreviewScenario => ({
    ...scenario(
      `${prefix}-${suffix}`,
      zh[titleKey],
      states,
      expectedKeys.map((key) => zh[key]),
      limitationKeys.map((key) => zh[key])
    ),
    titleKey,
    expectedKeys,
    limitationKeys,
    simulation: { browser: { seed: 'empty', surface } },
  })
  return [
    make(
      'states',
      'browserSurfaceRequiredTitle',
      requiredStates,
      ['browserSurfaceRequiredExpected'],
      { seed: 'empty' }
    ),
    make(
      'blank',
      'browserSurfaceBlankTitle',
      ['start', 'reloaded', 'blocked'],
      ['browserSurfaceBlankExpected'],
      { seed: 'empty' }
    ),
    make('tabs', 'browserSurfaceTargetsTitle', ['populated'], ['browserSurfaceTargetsExpected'], {
      seed: 'sample',
    }),
    make(
      'pending',
      'browserSurfacePendingTitle',
      ['request-pending', 'loaded'],
      ['browserSurfacePendingExpected'],
      { seed: 'sample', read: 'delayed' }
    ),
    make(
      'failed',
      'browserSurfaceFailedTitle',
      ['error', 'retry-failed'],
      ['browserSurfaceFailedExpected'],
      { seed: 'empty', read: 'failed' }
    ),
  ]
}

export const BROWSER_SCENARIOS: readonly PreviewScenario[] = [
  {
    ...scenario(
      'settings-browser-states',
      '浏览器策略与历史',
      [
        'loaded',
        'editing',
        'saving',
        'error',
        'searched',
        'paged',
        'deleted',
        'cleared',
        'reloaded',
      ],
      [
        '原设置页展示模拟策略与 24 条历史；通过原控件编辑规则、搜索分页、删除与确认清历史，重载保留同实例结果。',
      ],
      [
        '策略和历史为场景种子，不是 Desktop 默认值；复用原设置内容的独立宿主，不改变真实浏览器功能开关或导航。',
        '原生网页导航、历史重新打开、CDP、下载设置、Vault、Cookie/缓存/站点数据清理均不可用；不联网，不证明真实授权或持久化安全。',
      ]
    ),
    simulation: { browser: { seed: 'sample' } },
  },
  {
    ...scenario(
      'settings-browser-empty',
      '浏览器无策略与历史',
      ['empty'],
      ['策略和历史读取成功但库存为空，不用错误冒充空结果。']
    ),
    simulation: { browser: { seed: 'empty' } },
  },
  {
    ...scenario(
      'settings-browser-pending',
      '浏览器策略与历史加载',
      ['loading', 'loaded'],
      ['策略与历史读取延迟时显示原加载说明，回执后显示原记录。']
    ),
    simulation: { browser: { seed: 'sample', policyRead: 'delayed', historyRead: 'delayed' } },
  },
  {
    ...scenario(
      'settings-browser-failed',
      '浏览器策略与历史持续失败',
      ['error', 'retry-failed'],
      ['读取失败保留原错误；策略原重试与历史搜索重新读取仍失败，不自动恢复。']
    ),
    simulation: { browser: { seed: 'sample', policyRead: 'failed', historyRead: 'failed' } },
  },
  {
    ...scenario(
      'settings-browser-retry',
      '浏览器策略原页重试',
      ['error', 'retried', 'loaded'],
      [
        '策略持续读取失败；F8 打开控制台显式解除当前实例故障后，关闭控制台，从原页面重试恢复同一规则。',
      ],
      ['开发模式可能重复读取，故不按请求次数恢复；历史读取不消耗策略故障，也不因策略恢复改变。']
    ),
    simulation: { browser: { seed: 'sample', policyRead: 'failed' } },
  },
  {
    ...scenario(
      'settings-browser-write-pending',
      '浏览器策略与历史提交中',
      ['saving', 'saved'],
      ['模拟写入在途时原控件保持忙碌，回执后刷新规则或历史。']
    ),
    simulation: { browser: { seed: 'sample', write: 'delayed' } },
  },
  {
    ...scenario(
      'settings-browser-write-failed',
      '浏览器写入失败后重试',
      ['error', 'retried', 'saved'],
      [
        '首次模拟写入失败，原页面按安全策略显示不可用；原重新读取恢复未变库存及输入，再次提交后成功。',
      ]
    ),
    simulation: { browser: { seed: 'sample', write: 'fail-once' } },
  },
]
