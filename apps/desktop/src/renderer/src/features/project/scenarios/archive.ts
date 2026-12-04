import type { PreviewScenario } from '../../../../../pdfe/scenarios/contracts.ts'
import { scenario } from '../../../../../pdfe/scenarios/definition.ts'

const ARCHIVE_SCENARIOS: readonly PreviewScenario[] = [
  {
    ...scenario(
      'settings-archives-states',
      '任务与项目归档操作',
      [
        'populated',
        'details',
        'readonly',
        'tree',
        'restored',
        'selected',
        'mixed',
        'cancelled',
        'deleted',
      ],
      [
        '默认任务标签展示受审已完成归档任务；原详情只读；项目导航归档树显示同一任务，恢复后回到正常任务列表。',
        '项目标签支持真实混合/全选和单项、批量恢复或摘登记；确认取消不发删除请求。',
      ],
      [
        '只模拟本实例登记与历史；项目删除走真实异步 operation，只摘登记并保留虚拟文件，不操作本机目录。无搜索输入、任务批量操作或真实磁盘删除能力。',
      ]
    ),
    simulation: {
      archives: { seed: 'sample', read: 'normal', history: 'normal', write: 'normal' },
    },
  },
  {
    ...scenario(
      'settings-archives-empty',
      '双标签无归档记录',
      ['empty'],
      ['任务与项目标签均显示原空状态，不用请求失败冒充空库存。']
    ),
    simulation: { archives: { seed: 'empty', read: 'normal', history: 'normal', write: 'normal' } },
  },
  {
    ...scenario(
      'settings-archives-read-pending',
      '归档任务列表等待',
      ['loading', 'loaded'],
      ['真实归档任务 GET 在途时显示原 Spinner，回执后显示同一实例任务。'],
      ['项目目录沿同一缺省读取政策等待，原项目页也必须显示加载状态；不将空列表当作加载验收。']
    ),
    simulation: {
      archives: { seed: 'sample', read: 'delayed', history: 'normal', write: 'normal' },
    },
  },
  {
    ...scenario(
      'settings-archives-read-failed',
      '归档任务列表持续失败',
      ['error', 'retry-failed'],
      ['归档任务 GET 持续失败，原重试入口再次请求仍失败，不按次数伪造恢复。'],
      ['缺省政策同时使归档项目读取失败；两页各自保留原错误和重试，不自动恢复。']
    ),
    simulation: {
      archives: { seed: 'sample', read: 'failed', history: 'normal', write: 'normal' },
    },
  },
  {
    ...scenario(
      'settings-archives-history-pending',
      '归档任务历史等待',
      ['loading', 'loaded', 'readonly'],
      ['从原任务条目进入详情，历史 GET 等待时显示 Spinner，成功后只读显示用户、助手与工具记录。']
    ),
    simulation: {
      archives: { seed: 'sample', read: 'normal', history: 'delayed', write: 'normal' },
    },
  },
  {
    ...scenario(
      'settings-archives-history-failed',
      '归档任务历史持续失败',
      ['error', 'retry-failed'],
      ['任务详情历史失败，通过原错误重试按钮仍明确失败；不显示空历史作为成功。']
    ),
    simulation: {
      archives: { seed: 'sample', read: 'normal', history: 'failed', write: 'normal' },
    },
  },
  {
    ...scenario(
      'settings-archives-history-empty',
      '归档任务无历史',
      ['empty', 'readonly'],
      ['真实历史响应为空时显示无历史提示，编辑与发送保持禁用。']
    ),
    simulation: { archives: { seed: 'sample', read: 'normal', history: 'empty', write: 'normal' } },
  },
  {
    ...scenario(
      'settings-archives-write-pending',
      '归档操作等待',
      ['pending', 'deleted', 'restored'],
      [
        '任务删除/恢复和项目批量动作使用真实在途状态，防止已具备 busy 防护的重复操作；项目摘登记等待真实异步 operation 完成。',
      ],
      ['单项和批量项目变更共用忙碌边界，等待变更及目录刷新；不运行真实任务或删除本机文件。']
    ),
    simulation: {
      archives: { seed: 'sample', read: 'normal', history: 'normal', write: 'delayed' },
    },
  },
  {
    ...scenario(
      'settings-archives-write-failed',
      '归档操作失败与重试',
      ['error', 'retried', 'deleted', 'partial', 'restored'],
      [
        '首次合法写入失败；任务删除确认保留并允许原按钮重试。项目批量首项失败、后项成功，汇总真实结果并保留失败项供重新选择恢复。',
      ],
      [
        '失败按实例声明式政策触发，非法或跨实例请求不消耗；重试仅验证模拟 HTTP 消费，不代表真实后端恢复。',
      ]
    ),
    simulation: {
      archives: { seed: 'sample', read: 'normal', history: 'normal', write: 'fail-once' },
    },
  },
  {
    ...scenario(
      'settings-archives-required',
      '项目归档读取失败与显式恢复',
      [
        'project-read-error',
        'project-read-retried',
        'project-read-recovered',
        'project-single-restore-busy',
      ],
      [
        '项目归档读取持续失败时显示原错误与重试；F8打开预览控制台，显式恢复模拟项目读取，再由原页面重试获得目录。单项恢复等待真实变更及目录刷新，期间禁用重复动作。',
      ],
      [
        '故障恢复由预览控制台明确触发，不按辅助请求次数或重试次数伪造恢复，不修改真实服务、项目或Store。',
      ]
    ),
    simulation: {
      archives: {
        seed: 'sample',
        read: 'normal',
        projectRead: 'failed',
        history: 'normal',
        write: 'delayed',
      },
    },
  },
  {
    ...scenario(
      'settings-archives-project-read-pending',
      '项目归档目录读取等待',
      ['project-read-loading', 'project-read-loaded'],
      ['项目归档 GET 等待两秒；原项目页显示读取中，不先展示成功空态，完成后显示同一实例目录。']
    ),
    simulation: {
      archives: {
        seed: 'sample',
        read: 'normal',
        projectRead: 'delayed',
        history: 'normal',
        write: 'normal',
      },
    },
  },
  {
    ...scenario(
      'settings-archives-project-read-failed',
      '项目归档目录持续失败',
      ['project-read-error', 'project-read-retried'],
      ['项目归档 GET 持续失败，原重试仍失败；任务读取与活动目录保持正常。'],
      ['不触发控制台恢复时，不自动恢复或以空项目列表冒充成功。']
    ),
    simulation: {
      archives: {
        seed: 'sample',
        read: 'normal',
        projectRead: 'failed',
        history: 'normal',
        write: 'normal',
      },
    },
  },
]
export const PROJECT_ARCHIVE_SCENARIOS: readonly PreviewScenario[] = ARCHIVE_SCENARIOS.filter(
  (scene) => !scene.simulation?.archives?.projectRead
).map((scene) => ({
  ...scene,
  id: scene.id.replace('settings-', 'project-'),
  title: scene.title
    .replace('任务与项目归档操作', '当前项目归档任务')
    .replace('双标签无归档记录', '当前项目无归档任务'),
  states: scene.states.filter((state) => !['selected', 'mixed', 'partial'].includes(state)),
  expected: [
    '从当前项目原侧栏展开归档任务；列表只显示所属项目，另一项目的归档任务不得串入。按所选政策验证只读历史、恢复、删除及其等待、失败和重试。',
  ],
  limitations: [
    ...scene.limitations,
    '远端已移除归档设置任务标签；本场景沿项目侧栏和原只读会话消费，不恢复旧设置页或全局任务列表。',
  ],
}))

export const ARCHIVES_SCENARIOS: readonly PreviewScenario[] = ARCHIVE_SCENARIOS.filter(
  (scene) => scene.simulation?.archives?.history === 'normal'
).map((scene) => ({
  ...scene,
  title: scene.title
    .replace('任务与项目归档操作', '项目归档操作')
    .replace('双标签无归档记录', '无归档项目')
    .replace('归档任务列表', '归档项目列表'),
  states: scene.states.filter((state) => !['details', 'readonly', 'tree'].includes(state)),
  expected: [
    '真实归档设置仅展示项目；按所选政策验证目录读取、选择、恢复或摘登记，以及相应等待、失败、重试和确认取消。任务历史从原项目侧栏验证，不恢复旧标签。',
  ],
}))
