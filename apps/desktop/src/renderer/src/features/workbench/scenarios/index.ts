import type { PreviewScenario } from '../../../../../pdfe/scenarios/contracts.ts'
import { scenario } from '../../../../../pdfe/scenarios/definition.ts'

export const PROJECT_LAYOUT_SCENARIOS: readonly PreviewScenario[] = [
  scenario(
    'project-layout-states',
    '原工作区左右布局与重载',
    ['split', 'moved-right', 'moved-left', 'reloaded', 'narrow'],
    [
      '打开项目文件，使用原任务操作菜单将同一会话移至右侧或左侧；原标签和草稿不因换位重建，重载保留当前实例布局。最小窗核对原资料工具栏及文件操作。',
    ],
    [
      '只复用原 Workspace 与同一偏好协议，不增加布局模拟页面；草稿不承诺跨重载持久化，不发送消息或执行模型。',
    ]
  ),
]

export const CONTENT_READ_VIEWERS: readonly string[] = [
  'markdown',
  'pdf',
  'code',
  'image',
  'office',
]

export function contentReadScenarios(kind: string, title: string): readonly PreviewScenario[] {
  const limitations = [
    '仅模拟通用文档读取 HTTP 响应；不是文件格式解码错误，不证明真实后端、PDF 解析器或磁盘故障已验收。',
  ]
  return [
    {
      ...scenario(
        `viewer-${kind}-pending`,
        `${title} 读取等待`,
        ['loading', 'loaded'],
        [
          '从目录初次恢复当前文档时，内容 GET 在途显示真实应用恢复进度且尚无 viewer；响应完成后呈现同一受审文档。',
        ],
        [
          ...limitations,
          'loading 指当前 App 的恢复进度，不是 viewer 内部或 Dock 加载态；当前打开路径等待文档准备完成后才切换活动标签，不用关闭重开冒称可见 Dock loading。',
        ]
      ),
      simulation: { contentRead: { mode: 'delayed' } },
    },
    {
      ...scenario(
        `viewer-${kind}-failed`,
        `${title} 读取失败`,
        ['error', 'retry-failed', 'recovered'],
        [
          '文档读取持续失败；原重试仍显示错误。控制台显式解除故障后，关闭控制台并通过原重试打开同一文件，不重置实例或切换场景。',
        ],
        limitations
      ),
      simulation: { contentRead: { mode: 'failed' } },
    },
    {
      ...scenario(
        `viewer-${kind}-retry`,
        `${title} 读取失败后重试`,
        ['error', 'retried', 'loaded'],
        ['当前文档首次读取失败，从原错误界面重试后加载同一文件；不注入内部 Store。'],
        limitations
      ),
      simulation: { contentRead: { mode: 'fail-once' } },
    },
  ]
}
