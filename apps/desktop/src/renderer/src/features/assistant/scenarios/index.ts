import type { PreviewScenario } from '../../../../../pdfe/scenarios/contracts.ts'
import { PREVIEW_CONVERSATION } from './conversation.ts'
import zh from '../../../../../pdfe/console/locales/zh.json' with { type: 'json' }
import { scenario } from '../../../../../pdfe/scenarios/definition.ts'

export const CONVERSATION_SCENARIOS: readonly PreviewScenario[] = [
  {
    ...scenario(
      'conversation-editing',
      '会话编辑 · 独立任务分支',
      ['editable', 'attachments', 'branch', 'streaming'],
      ['编辑中间轮或最新用户消息，取消不改变原对话；提交后新建并进入独立分支，保留前序历史快照。'],
      ['首轮及运行中不可编辑；仅模拟文件引用和回答，不运行真实模型或外部操作。']
    ),
    simulation: { conversation: { mode: 'streaming', stream: 'interruptible', editing: true } },
  },
  {
    ...scenario(
      'conversation-context-draft',
      '引用与上下文 · 未发送混合',
      ['draft', 'preview', 'remove', 'submitted'],
      [
        '点击场景直接进入工作台助手，输入框预置划词、图片、文件、注释和原对话；通过 / 添加 preview-notes 技能，支持预览、移除与实际发送集合展示。',
      ],
      [
        '项目文件使用已有来源 DTO；技能须经真实选择入口添加，不注入 Store。仅模拟请求，不执行模型或真实文件操作。',
      ]
    ),
    simulation: {
      conversation: {
        mode: 'chat',
        references: true,
        mixedReferences: true,
        draftReferences: true,
      },
    },
  },
  {
    ...scenario(
      'conversation-context-mixed',
      '引用与上下文 · 四层混合',
      ['grouped', 'images', 'files', 'annotations', 'navigation'],
      [
        '划词与注释、图片、文件、技能与对话及正文四层展示；图片使用已有查看器，对话标签跳转模拟来源会话。',
      ],
      [
        '样本来自仓库受审库存；不调用模型、不访问真实本机文件，不证明真实上下文读取或操作系统文件打开。',
      ]
    ),
    simulation: { conversation: { mode: 'chat', references: true, mixedReferences: true } },
  },
  {
    ...scenario(
      'conversation-references',
      '引用与上下文分组',
      ['draft', 'submitted', 'grouped'],
      ['同篇划词合并计数，不同文章保持独立；输入引用单行滚动，提交后保留当轮集合。'],
      ['仅模拟已有引用 DTO；不证明真实模型读取、完整原文或原生来源定位。']
    ),
    simulation: { conversation: { mode: 'chat', references: true } },
  },
  {
    ...scenario(
      'conversation-stream',
      '模拟对话与流式回复',
      ['idle', 'submitting', 'streaming', 'completed'],
      ['从真实 Composer 提交，经 HTTP/SSE 投影逐步显示消息。', '完成后输入框恢复可提交状态。']
    ),
    simulation: { conversation: { mode: 'streaming' } },
  },
  {
    ...scenario(
      'conversation-tool',
      '模拟工具调用',
      ['queued', 'running', 'completed', 'failed'],
      ['真实工具卡显示输入、进度、输出与错误。', '模拟工具不执行命令或访问本机文件。'],
      [
        '真实工具协议仅 started/progress/completed，历史 pending 投影为 running，没有工具 queued 事件或状态。queued 原要求保留待 Owner 明确，不能用用户消息队列、尚未开始或 running 冒充。',
      ]
    ),
    simulation: { conversation: { mode: 'tools' } },
  },
  {
    ...scenario(
      'conversation-approval',
      '审批允许、拒绝与继续',
      ['waiting', 'approved', 'rejected', 'resumed'],
      [
        '真实审批控件提交同一请求身份，允许后继续、拒绝后不产生模拟副作用。',
        '重复提交及过期审批明确拒绝。',
      ],
      ['不代表真实工具权限或安全授权已验收。']
    ),
    simulation: { conversation: { mode: 'approval' } },
  },
  {
    ...scenario(
      'conversation-cancel',
      '中断与取消',
      ['streaming', 'cancelling', 'cancelled'],
      [
        '通过真实停止入口取消正在逐段追加的长回答，终止后保留已显示前缀；重入及再次发送保持原账本一致。',
      ],
      [
        '十二片段、每秒一段的长流是显式交互演示数据；不修改正常流式场景、真实客户端时序或生产模型速度。',
      ]
    ),
    simulation: { conversation: { mode: 'streaming', stream: 'interruptible' } },
  },
  {
    ...scenario(
      'conversation-subagents',
      zh.conversationSubagents,
      ['running', 'disconnected', 'reconnecting', 'cancelled', 'recovered', 'completed'],
      [zh.conversationSubagentsStart, zh.conversationSubagentsResume],
      [zh.conversationSubagentsScope]
    ),
    titleKey: 'conversationSubagents',
    expectedKeys: ['conversationSubagentsStart', 'conversationSubagentsResume'],
    limitationKeys: ['conversationSubagentsScope'],
    simulation: { conversation: { mode: 'subagents', disconnectAfterDeltas: 1 } },
  },
  {
    ...scenario(
      'conversation-recovery',
      '断线、失败与恢复',
      ['disconnected', 'reconnecting', 'failed', 'recovered'],
      [
        '首轮显示真实失败反馈，经原继续按钮重试；首个答案增量后模拟 HTTP 流断开一次，原客户端按 from_seq 续流并补齐断线期间内容和终态。',
      ],
      [
        '重连握手有界等待两秒，但同一领域账本继续推进；这不是模型断线、真实网络故障或重叠帧去重验收。须保持原序号、会话及回合身份，不重新提交 turn 来假冒重连。',
      ]
    ),
    simulation: {
      conversation: {
        mode: 'failure',
        disconnectAfterDeltas: 1,
        reconnectDelayMs: PREVIEW_CONVERSATION.reconnectDelayMs,
      },
    },
  },
  {
    ...scenario(
      'conversation-submit-pending',
      '提交接纳等待',
      ['submitting', 'completed'],
      [
        '合法提交在接纳前有界等待两秒；原发送按钮 busy/禁用，重复 Enter 不重复发起请求。回执后同一用户消息与回合正常完成。',
      ],
      [
        '等待的是接纳，不是工具 queued 或用户消息排队；断连、重置、删除或中断取消未接纳请求，不执行真实工具。',
      ]
    ),
    simulation: { conversation: { mode: 'chat', submission: 'delayed' } },
  },
  {
    ...scenario(
      'conversation-tool-running',
      '工具运行、进度与取消',
      ['running', 'completed', 'cancelled', 'reentered'],
      [
        '原工具卡运行两秒并逐片输出，同一工具身份完成；运行中原 Stop 保留已读前缀并取消，重入仍保持对应终态。',
      ],
      ['只使用真实 started/output/completed 事件，不造工具 queued；时间是模拟政策，不是模型速度。']
    ),
    simulation: { conversation: { mode: 'tools', tool: 'delayed' } },
  },
  {
    ...scenario(
      'conversation-tool-failed',
      '工具错误与历史保留',
      ['running', 'failed', 'completed', 'reentered'],
      [
        '工具运行后以 success:false 完成，原错误摘要及技术详情可见；助手说明错误并正常结束同回合，重入保留错误工具。',
      ],
      [
        'failed 指工具，completed 指回合；没有原工具重试按钮，不造继续入口或将工具错误伪装为整轮失败。',
      ]
    ),
    simulation: { conversation: { mode: 'tools', tool: 'failed' } },
  },
  {
    ...scenario(
      'conversation-approval-resume',
      '审批后同回合续答',
      ['waiting', 'approved', 'resumed', 'completed'],
      [
        '记录原请求与回合身份，允许回执后同回合保持运行两秒，再正常续答完成；不再次提交 turns 或复制用户消息。',
      ],
      [
        '不执行真实工具或授权；resumed 是同回合续行窗口，不是新事件或永久审批卡。拒绝仍不能发布副作用。',
      ]
    ),
    simulation: { conversation: { mode: 'approval', approvalResume: 'delayed' } },
  },
  ...(['pending', 'authorized', 'rejected'] as const).map((state) => ({
    ...scenario(
      'conversation-fulltext-' + state,
      '全文操作确认 · ' + state,
      [state],
      [zh.authorizationExpected],
      [zh.authorizationLimitation]
    ),
    titleKey: ('authorization_' + state) as
      'authorization_pending' | 'authorization_authorized' | 'authorization_rejected',
    expectedKeys: ['authorizationExpected'] as const,
    limitationKeys: ['authorizationLimitation'] as const,
    simulation: {
      conversation: {
        mode: 'chat' as const,
        authorization: state,
        authorizationKind: 'precise' as const,
      },
    },
  })),
  ...(['pending', 'authorized', 'rejected'] as const).map((state) => ({
    ...scenario(
      'conversation-review-fulltext-' + state,
      '文献综述 · 全文读取授权 · ' + state,
      [state],
      [zh.reviewAuthorizationExpected],
      [zh.reviewAuthorizationLimitation]
    ),
    titleKey: ('reviewAuthorization_' + state) as
      | 'reviewAuthorization_pending'
      | 'reviewAuthorization_authorized'
      | 'reviewAuthorization_rejected',
    expectedKeys: ['reviewAuthorizationExpected'] as const,
    limitationKeys: ['reviewAuthorizationLimitation'] as const,
    simulation: {
      conversation: {
        mode: 'chat' as const,
        authorization: state,
        authorizationKind: 'review' as const,
      },
    },
  })),
]

export const OUTPUTS_SCENARIOS: readonly PreviewScenario[] = [
  {
    ...scenario(
      'outputs-published',
      '已发布模拟产物',
      ['loaded', 'searched', 'filtered', 'collapsed', 'opened', 'reloaded'],
      [
        '沿真实项目任务产物页查看两组模拟已完成会话，按阶段、类型、文本及会话筛选；打开同一受审文件的发布快照，重载仍保持相同身份。',
      ],
      [
        '所有发布均为模拟，不代表真实模型生成。快照从当前实例文件源捕获，发布后保持不可变；不提供真实文件导入、快照编辑、磁盘保存或原生打开。',
      ]
    ),
    simulation: { artifacts: { seed: 'sample' } },
  },
  {
    ...scenario(
      'outputs-pending',
      '产物会话目录读取等待',
      ['loading', 'loaded'],
      ['会话目录 GET 在途时显示原产物页 Spinner，回执后显示同一会话与发布记录。'],
      ['有界读取等待，不模拟模型执行或原生文件操作。']
    ),
    simulation: { artifacts: { seed: 'sample', catalogRead: 'delayed' } },
  },
  {
    ...scenario(
      'outputs-history-pending',
      '产物历史读取等待',
      ['loading', 'loaded'],
      ['目录返回后，逐会话历史读取在途显示原产物页 Spinner；完成后显示同一发布记录。'],
      ['独立模拟历史等待，不把目录返回等同历史已可用。']
    ),
    simulation: { artifacts: { seed: 'sample', historyRead: 'delayed' } },
  },
  {
    ...scenario(
      'outputs-content-pending',
      '已发布文件读取等待',
      ['request-pending', 'opened'],
      ['原产物列表正常，打开文件的 raw GET 在途后沿原工作区消费同一发布快照。'],
      ['等待期间的具体恢复或工作区占位沿原 UI，不造业务不存在的 Spinner；待公开消费核对实际表现。']
    ),
    simulation: { artifacts: { seed: 'sample', contentRead: 'delayed' } },
  },
  {
    ...scenario(
      'outputs-catalog-failed',
      '产物会话目录持续失败',
      ['error', 'retry-failed', 'recovered'],
      ['原产物页显示读取失败，重试仍失败；F8 显式解除当前实例故障后，原页重试恢复。'],
      ['不是空产物成功；故障不随请求计数消失，恢复不重建页面或修改发布记录。']
    ),
    simulation: { artifacts: { seed: 'sample', catalogRead: 'failed' } },
  },
  {
    ...scenario(
      'outputs-history-failed',
      '产物历史读取持续失败',
      ['error', 'retry-failed', 'recovered'],
      [
        '会话目录成功，但历史 GET 持续失败；原页重试不能误显示空列表，显式解除故障后恢复相同发布记录。',
      ],
      ['独立历史读取政策，不通过辅助目录请求消耗错误。']
    ),
    simulation: { artifacts: { seed: 'sample', historyRead: 'failed' } },
  },
  {
    ...scenario(
      'outputs-content-failed',
      '已发布文件读取持续失败',
      ['loaded', 'error', 'retry-failed', 'recovered', 'opened'],
      [
        '产物列表成功，打开文件后原 viewer 显示错误；重试仍失败，显式解除故障后原 viewer 重试读取同一发布快照。',
      ],
      ['内容故障不删除发布记录，不读取本机路径，不回落到其他项目文件。']
    ),
    simulation: { artifacts: { seed: 'sample', contentRead: 'failed' } },
  },
  {
    ...scenario(
      'outputs-delivery',
      '完成模拟对话后发布文件',
      ['empty', 'submitting', 'published', 'reentered'],
      [
        '先查看空产物，再通过原对话输入框发送消息；仅成功终态后发布当前文件快照，返回任务产物及重新进入会话时身份和事件一致。',
      ],
      ['明确模拟文件发布，不调用模型或真实工具；取消和失败不产生成功交付，不模拟磁盘写入。']
    ),
    simulation: {
      artifacts: { seed: 'empty', publishOnCompletion: true },
      conversation: { mode: 'streaming', stream: 'interruptible' },
    },
  },
]
