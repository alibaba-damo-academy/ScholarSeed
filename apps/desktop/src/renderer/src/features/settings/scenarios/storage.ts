import type { PreviewScenario } from '../../../../../pdfe/scenarios/contracts.ts'
import { scenario } from '../../../../../pdfe/scenarios/definition.ts'

export const STORAGE_SCENARIOS: readonly PreviewScenario[] = [
  {
    ...scenario(
      'settings-storage-states',
      '虚拟存储路径与配置',
      ['loaded', 'cancelled', 'saved', 'restart-required', 'reloaded'],
      [
        '显示受审虚拟路径；取消选择不发保存请求，选择候选经原 PUT 保存时提示重启，重载保留配置；生效根与已登记项目保持不变。',
      ],
      [
        '选择器是预览宿主的虚拟目录控件，不是原生文件对话框；仅实例内存配置，不访问磁盘、不搬迁项目、不实际重启。GET 不带重启提示，重载不会重放该提示。双源读取等待和失败由独立场景覆盖，不把缺省路径当空态。',
      ]
    ),
    simulation: { storage: { write: 'normal' } },
  },
  {
    ...scenario(
      'settings-storage-save-pending',
      '虚拟容器根保存等待',
      ['loaded', 'saving', 'saved', 'restart-required'],
      ['选择受审虚拟候选后，原保存请求在途禁用更改按钮；有界回执后显示配置根和重启提示。'],
      ['仅模拟 PUT 回执等待，不证明原生选择器、磁盘写入或跨进程重启时序；读取状态与写入政策分离。']
    ),
    simulation: { storage: { write: 'delayed' } },
  },
  {
    ...scenario(
      'settings-storage-save-failed',
      '虚拟容器根保存失败重试',
      ['loaded', 'error', 'retried', 'saved'],
      [
        '首次合法保存失败，原页显示失败提示且旧路径不变；再次通过原更改按钮选择同一候选后重试成功。',
      ],
      ['失败由声明式 HTTP 政策触发，不靠路径魔法；不伪造读取重试、原生文件选择或真实配置持久化。']
    ),
    simulation: { storage: { write: 'fail-once' } },
  },
  {
    ...scenario(
      'settings-storage-home-read-pending',
      '数据目录读取等待',
      ['loading', 'loaded'],
      ['仅数据目录读取有界等待；容器根独立显示，原加载面结束后显示虚拟目录。']
    ),
    simulation: { storage: { write: 'normal', homeRead: 'delayed' } },
  },
  {
    ...scenario(
      'settings-storage-workspace-read-pending',
      '容器根读取等待',
      ['loading', 'loaded'],
      ['仅容器根读取有界等待；数据目录独立显示，读取中不能更改配置。']
    ),
    simulation: { storage: { write: 'normal', workspaceRead: 'delayed' } },
  },
  {
    ...scenario(
      'settings-storage-home-read-failed',
      '数据目录读取失败与恢复',
      ['error', 'retry-failed', 'recovered'],
      [
        '数据目录持续读取失败，原重试仍失败；容器根可用。控制台明确解除当前实例故障后，原重试显示目录。',
      ]
    ),
    simulation: { storage: { write: 'normal', homeRead: 'failed' } },
  },
  {
    ...scenario(
      'settings-storage-workspace-read-failed',
      '容器根读取失败与恢复',
      ['error', 'retry-failed', 'recovered'],
      ['数据目录可用，容器根持续失败并禁止更改；控制台解除故障后使用原重试恢复。']
    ),
    simulation: { storage: { write: 'normal', workspaceRead: 'failed' } },
  },
  {
    ...scenario(
      'settings-storage-both-read-failed',
      '双源读取失败与独立重试',
      ['error', 'retry-failed', 'recovered'],
      ['两个数据来源各自显示错误和重试；解除实例故障不会直接改页面状态，必须分别原重试。']
    ),
    simulation: { storage: { write: 'normal', homeRead: 'failed', workspaceRead: 'failed' } },
  },
  {
    ...scenario(
      'settings-storage-read-required',
      '双源独立等待、失败与恢复',
      ['loading', 'error', 'recovered'],
      [
        '数据目录持续失败，容器根独立等待后显示；控制台解除故障后通过原数据目录重试恢复，不覆盖另一数据源。',
      ],
      ['仅虚拟读取与明确恢复，不证明原生文件系统、真实失败注入或配置持久化。']
    ),
    simulation: { storage: { write: 'normal', homeRead: 'failed', workspaceRead: 'delayed' } },
  },
]
