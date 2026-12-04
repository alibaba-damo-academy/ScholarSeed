import type { PreviewScenario } from '../../../../../pdfe/scenarios/contracts.ts'
import zh from '../../../../../pdfe/console/locales/zh.json' with { type: 'json' }
import { scenario } from '../../../../../pdfe/scenarios/definition.ts'

export const LITERATURE_SCENARIOS: readonly PreviewScenario[] = [
  {
    ...scenario(
      'library-populated',
      '模拟文献目录与详情',
      ['populated', 'filtered', 'sorted', 'detail', 'attachment', 'notes', 'reloaded'],
      [
        '原列表消费非空目录与真实筛选排序；详情、受审 PDF 附件、元数据及笔记沿原客户端读取与更新，重载保持当前实例。',
      ],
      [
        '样本标题均明确标为模拟；检索结果与入库目录分离，不访问真实文献、账号或网络。PDF 批注写入、导入、下载与分类/标签实体管理仍未接入。',
      ]
    ),
    simulation: {
      literature: { seed: 'sample', read: 'normal', detail: 'normal', write: 'normal' },
    },
  },
  {
    ...scenario(
      'library-pending',
      '文献目录读取等待',
      ['loading', 'loaded'],
      ['目录相关 GET 有界等待两秒；原加载面结束后显示同一非空文献账本。']
    ),
    simulation: {
      literature: { seed: 'sample', read: 'delayed', detail: 'normal', write: 'normal' },
    },
  },
  {
    ...scenario(
      'library-failed',
      '文献目录读取失败',
      ['error', 'retry-failed'],
      ['目录读取持续失败，原错误反馈和重试再次请求后仍失败，不用空库存冒充错误恢复。']
    ),
    simulation: {
      literature: { seed: 'sample', read: 'failed', detail: 'normal', write: 'normal' },
    },
  },
  {
    ...scenario(
      'detail-pending',
      '文献详情读取等待',
      ['loading', 'loaded'],
      ['列表正常显示；通过原条目打开详情时等待后展示实际字段与附件。']
    ),
    simulation: {
      literature: { seed: 'sample', read: 'normal', detail: 'delayed', write: 'normal' },
    },
  },
  {
    ...scenario(
      'detail-failed',
      '文献详情读取失败',
      ['error', 'retry-failed'],
      ['列表可用但详情读取持续失败；原详情重试不伪造成功。']
    ),
    simulation: {
      literature: { seed: 'sample', read: 'normal', detail: 'failed', write: 'normal' },
    },
  },
  {
    ...scenario(
      'metadata-pending',
      '文献编辑保存等待',
      ['editing', 'pending', 'saved'],
      ['使用原详情字段编辑器，真实 PATCH 在途等待后保存，重新读取及重载核对同一值。'],
      ['原字段没有专门保存中或禁用界面；pending 以实际请求在途证明，不添加预览专属忙碌控件。']
    ),
    simulation: {
      literature: { seed: 'sample', read: 'normal', detail: 'normal', write: 'delayed' },
    },
  },
  {
    ...scenario(
      'metadata-failed',
      '文献编辑保存失败重试',
      ['editing', 'error', 'retried', 'saved'],
      ['首次合法变更返回声明失败，原错误反馈可见，再次编辑重试后保存；非法输入不消耗失败政策。']
    ),
    simulation: {
      literature: { seed: 'sample', read: 'normal', detail: 'normal', write: 'fail-once' },
    },
  },
]

export const PROJECT_LITERATURE_SCENARIOS: readonly PreviewScenario[] = [
  {
    ...scenario(
      'project-library-populated',
      zh.projectLiteratureSample,
      ['populated', 'opened', 'selected'],
      [zh.projectLiteratureSampleExpected],
      [zh.projectLiteratureSampleLimitation]
    ),
    titleKey: 'projectLiteratureSample',
    expectedKeys: ['projectLiteratureSampleExpected'],
    limitationKeys: [
      'mockLimitation',
      'registrationLimitation',
      'projectLiteratureSampleLimitation',
    ],
    simulation: {
      literature: { seed: 'sample', read: 'normal', detail: 'normal', write: 'normal' },
    },
  },
]
