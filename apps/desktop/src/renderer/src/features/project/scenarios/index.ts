import type { PreviewScenario } from '../../../../../pdfe/scenarios/contracts.ts'
import { scenario } from '../../../../../pdfe/scenarios/definition.ts'

export const PROJECT_SCENARIOS: readonly PreviewScenario[] = [
  scenario(
    'projects-states',
    '项目列表与新建',
    ['empty', 'loading', 'populated', 'submitting', 'error'],
    ['使用真实项目表单校验输入并提交；操作完成前保持忙碌，成功后显示新项目。']
  ),
  {
    ...scenario(
      'projects-create-failure',
      '项目创建失败与恢复',
      ['submitting', 'failed', 'retry', 'completed'],
      ['使用合法输入首次提交后明确显示模拟创建失败；不生成半项目，表单保留输入，重试后成功。']
    ),
    simulation: { projectCreation: 'fail-once' },
  },
]

export const EXPLORER_SCENARIOS: readonly PreviewScenario[] = [
  {
    ...scenario(
      'browsing-paged',
      '同源递归与分页示例',
      ['loaded', 'nested', 'opened', 'paginated'],
      [
        '原 Explorer 按真实每页 100 项加载，更多读取后无重复；目录展开与原资料列表打开同一 VFS 文本。',
      ],
      ['包含明确模拟的分页文本；不证明真实磁盘分页性能或原生文件权限。']
    ),
    simulation: { browsing: { seed: 'paged' } },
  },
  {
    ...scenario(
      'browsing-empty',
      '真正空的项目目录',
      ['empty'],
      ['原 Explorer 显示根目录成功空态；不把错误、等待或搜索无匹配当空目录。'],
      ['VFS 不持久化独立空目录；真实子空目录 UI 由 Owner 行为回归验证。']
    ),
    simulation: { browsing: { seed: 'empty' } },
  },
  {
    ...scenario(
      'browsing-explorer-pending',
      'Explorer 目录读取等待',
      ['loading', 'loaded', 'reentered'],
      ['仅项目目录首读有界等待，原 Spinner 可见；离开后由原入口重入仍沿相同政策读取。']
    ),
    simulation: { browsing: { seed: 'sample', explorerRead: 'delayed' } },
  },
  {
    ...scenario(
      'browsing-explorer-failed',
      'Explorer 首读失败与恢复',
      ['error', 'retry-failed', 'recovered', 'independent'],
      ['原目录错误可重试但持续失败；资料列表仍正常，控制台解除故障后原重试恢复。']
    ),
    simulation: { browsing: { seed: 'sample', explorerRead: 'failed' } },
  },
  {
    ...scenario(
      'browsing-more-pending',
      'Explorer 后续页等待与旧回执',
      ['loaded', 'loading', 'paginated', 'retained', 'superseded', 'refreshed', 'remounted'],
      [
        '首屏 100 项可读；更多请求等待时保持旧节点并互斥。刷新或目录卸载重入使旧回执失效，新页不能追加旧响应；再次原更多读取按真实 offset 成功。',
      ]
    ),
    simulation: { browsing: { seed: 'paged', explorerMore: 'delayed' } },
  },
  {
    ...scenario(
      'browsing-more-failed',
      'Explorer 分页失败保留与重试',
      ['loaded', 'error', 'retained', 'retried', 'paginated'],
      ['首次有效后续页返回声明失败，保留旧节点与明确错误；原更多按同 offset 重试成功且不重复。'],
      ['失败按目录与 offset 记账，非法请求不消耗政策；不是隐藏分页或缩小真实页大小。']
    ),
    simulation: { browsing: { seed: 'paged', explorerMore: 'fail-once' } },
  },
]
