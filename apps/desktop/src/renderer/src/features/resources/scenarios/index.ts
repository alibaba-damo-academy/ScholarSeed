import type { PreviewScenario } from '../../../../../pdfe/scenarios/contracts.ts'
import { scenario } from '../../../../../pdfe/scenarios/definition.ts'

export const REVIEW_SCENARIOS: readonly PreviewScenario[] = [
  {
    ...scenario(
      'viewer-review-states',
      '待审阅修改',
      ['pending', 'accepted', 'rejected', 'revised'],
      ['从同一项目会话的审查卡片进入真实审阅页，核基线、候选与当前文件；通过真实控件作出决定。'],
      ['目录不固定批次或文件身份；不调用内部 Store，不代表真实 Agent 或磁盘审阅已验收。']
    ),
    simulation: { reviewBatch: 'pending' },
  },
  {
    ...scenario(
      'viewer-review-failed',
      '审阅失败与重试',
      ['pending', 'failed', 'retried'],
      ['合法审阅动作首次明确失败，保留待审状态，再从原 UI 重试。'],
      ['仅模拟当前实例首次审阅提交失败，不代表真实服务故障。']
    ),
    simulation: { reviewBatch: 'fail-once' },
  },
  {
    ...scenario(
      'viewer-review-conflict',
      '审阅修订冲突',
      ['pending', 'conflict'],
      ['真实提交携带当前修订围栏；候选之外的工作文件变更产生明确冲突，不静默覆盖。'],
      ['仅验证声明式冲突数据的 UI 消费，不授权修改用户文件。']
    ),
    simulation: { reviewBatch: 'conflict' },
  },
]

export const FILES_SCENARIOS: readonly PreviewScenario[] = [
  {
    ...scenario(
      'settings-files-states',
      '文件版本策略保存',
      ['loaded', 'invalid', 'editing', 'saved', 'reloaded'],
      ['读取当前模拟策略；非法值由原控件校验，合法值经失焦或 Enter 自动保存，重载保持。'],
      [
        '仅当前实例配置保存；不执行历史清理或访问真实磁盘。读取异常仍待覆盖，高级配置隐藏，不把配置回执当作版本回收或真实后端验收。',
      ]
    ),
    simulation: { fileSettings: { write: 'normal' } },
  },
  {
    ...scenario(
      'settings-files-save-pending',
      '文件版本策略保存等待',
      ['editing', 'saving', 'saved'],
      ['原自动保存请求在途保持忙碌且不重复提交，响应后恢复编辑。'],
      ['有界延迟仅模拟配置回执，不执行历史清理；读取异常及真实磁盘语义待覆盖。']
    ),
    simulation: { fileSettings: { write: 'delayed' } },
  },
  {
    ...scenario(
      'settings-files-save-failed',
      '文件版本策略保存失败重试',
      ['editing', 'error', 'retried', 'saved'],
      ['首次合法自动保存明确失败，保留输入；通过原错误提示重试后成功。'],
      ['仅模拟首次合法写入失败；不执行历史清理，不伪造读取异常或磁盘回收成功。']
    ),
    simulation: { fileSettings: { write: 'fail-once' } },
  },
]

export const MATERIAL_LIST_SCENARIOS: readonly PreviewScenario[] = [
  {
    ...scenario(
      'browsing-paged',
      '同源递归与分页示例',
      ['loaded', 'nested', 'filtered', 'no-match', 'opened'],
      [
        '原资料列表显示同一 VFS 的完整递归目录与文件，含多层受审文本；筛选、无匹配、清除及打开不改变文件源。',
      ],
      ['包含明确模拟的分页文本，不访问真实磁盘、挂载或导入。']
    ),
    simulation: { browsing: { seed: 'paged' } },
  },
  {
    ...scenario(
      'browsing-empty',
      '真正空的项目资料',
      ['empty'],
      ['原列表成功读取空项目文件源；不是搜索无匹配，不伪造读取失败。'],
      ['仅文件源根为空；当前 VFS 不持久化独立空目录。']
    ),
    simulation: { browsing: { seed: 'empty' } },
  },
  {
    ...scenario(
      'browsing-listing-pending',
      '资料列表读取等待',
      ['loading', 'loaded', 'reentered'],
      ['仅完整资料列表 GET 有界等待，原 Spinner 结束后显示同一文件源；原入口重入再次读取。']
    ),
    simulation: { browsing: { seed: 'sample', listingRead: 'delayed' } },
  },
  {
    ...scenario(
      'browsing-listing-failed',
      '资料列表持续失败与恢复',
      ['error', 'retry-failed', 'recovered', 'independent'],
      [
        '原错误重试仍失败；Explorer 与辅助资源树独立正常。控制台明确解除实例故障后，原重试恢复，不把失败当空库。',
      ]
    ),
    simulation: { browsing: { seed: 'sample', listingRead: 'failed' } },
  },
]
