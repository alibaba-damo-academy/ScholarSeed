import type { Schedule, ScheduledRun } from '../model.ts'

const SEED_TASK_ID = 'preview-schedule-literature'

export type PreviewSchedulePolicy =
  'sample' | 'empty' | 'proposal' | 'created' | 'clarification' | 'archived' | 'read-failure'
export type PreviewScheduleRecommendations = 'new-project' | 'conversations' | 'materials'

export const PREVIEW_SCHEDULE_INTERESTS = [
  '大语言模型推理与强化学习',
  '多智能体科研协作',
  '检索增强生成与知识更新',
  '长上下文记忆评测',
  '科研代码复现与实验记录',
  '论文阅读与证据核验',
  '模型评测数据集更新',
  '开放科学与可复现研究',
] as const

export const PREVIEW_SCHEDULE = {
  name: '模拟文献追踪',
  prompt: '汇总当前模拟项目的文献动态；不运行真实模型或工具。',
  frequency: 'weekly',
  time: '09:00',
  timezone: 'Asia/Shanghai',
  weekdays: [1],
  month_day: 1,
} as const satisfies Schedule

export const PREVIEW_CREATED_SCHEDULE = {
  cardId: 'preview-schedule-created',
  title: '创建定时任务：AI科研工具月度动态',
  request: '帮我定期看看面向科研人员的 AI 工具有什么新动态，整理成报告。',
  confirmation: '按这个计划创建吧。',
  firstRun: '2026-12-01T09:00:00+08:00',
  schedule: {
    ...PREVIEW_SCHEDULE,
    name: 'AI科研工具月度动态',
    prompt:
      '追踪过去一个月面向科研人员的 AI 工具动态，包括新产品发布、功能更新、融资和并购，以及重要论文和评测基准。覆盖文献检索与综述、研究想法生成、实验自动化等方向。重点关注 Elicit、Consensus、SciSpace、Semantic Scholar、FutureHouse、Google AI co-scientist 和国内同类产品。\n\n生成一份中文月报，包括 3–5 条要点摘要、一张附来源链接的表格（产品或机构、动态、日期、对科研 AI 产品的启示），以及对文献综述和想法生成类产品的竞争分析。只收录有可靠来源的信息；没有可靠来源的内容不收录。\n\n每次结果保存在独立的执行会话中，可从定时任务的执行记录查看。不发送邮件通知。',
    frequency: 'monthly',
    weekdays: [],
    timezone: 'Asia/Shanghai',
  } satisfies Schedule,
} as const

export const PREVIEW_CREATED_SCHEDULE_REPLY = `我已创建“${PREVIEW_CREATED_SCHEDULE.schedule.name}”自动化，现在是开启状态。

- **运行时间：** 每月1日上午9点（北京时间）。第一次运行是2026年12月1日上午9点。
- **监测内容：** 过去一个月面向科研人员的AI工具动态，包括新产品发布、功能更新、融资和并购，以及重要论文和评测基准。覆盖文献检索与综述、研究想法生成、实验自动化等方向。重点关注 Elicit、Consensus、SciSpace、Semantic Scholar、FutureHouse、Google AI co-scientist 和国内同类产品等。
- **输出内容：** 一份中文月报，包括3–5条要点摘要、一张附来源链接的表格（产品或机构、动态、日期、对科研AI产品的启示），以及对文献综述和想法生成类产品的竞争分析。只收录有可靠来源的信息。
- **结果查看：** 每次的结果会保存在独立的执行会话中，你可以从定时任务的执行记录查看。

如果想调整关注的产品名单、运行时间或报告格式，告诉我就行。`

export const SAMPLE_TASKS: {
  id: string
  schedule: Schedule
  enabled: boolean
  statuses: ScheduledRun['status'][]
}[] = [
  {
    id: SEED_TASK_ID,
    schedule: {
      ...PREVIEW_SCHEDULE,
      weekdays: [1],
      name: '每日论文追踪（全状态演示）',
      frequency: 'daily',
    },
    enabled: true,
    statuses: ['running', 'completed', 'failed', 'interrupted', 'missed', 'completed', 'completed'],
  },
  {
    id: 'preview-schedule-report',
    schedule: {
      ...PREVIEW_SCHEDULE,
      weekdays: [5],
      name: '每周科研进展汇总',
      time: '18:00',
      prompt: '汇总本周研究进展与待办事项。这是模拟任务，不读取真实文件或调用模型。',
    },
    enabled: true,
    statuses: ['completed', 'completed'],
  },
  {
    id: 'preview-schedule-files',
    schedule: {
      ...PREVIEW_SCHEDULE,
      weekdays: [1],
      name: '项目资料整理',
      frequency: 'monthly',
      month_day: 10,
      prompt: '检查模拟项目资料并生成分类建议。这是模拟任务，不修改真实文件。',
    },
    enabled: false,
    statuses: ['interrupted'],
  },
  {
    id: 'preview-schedule-topics',
    schedule: {
      ...PREVIEW_SCHEDULE,
      weekdays: [1, 3, 5],
      name: '研究主题动态提醒',
      time: '16:30',
      prompt: '整理感兴趣研究主题的近期动态。这是模拟任务，不访问外部服务。',
    },
    enabled: true,
    statuses: ['failed'],
  },
]
