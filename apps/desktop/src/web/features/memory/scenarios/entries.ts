import type { MemoryEntry } from '../context'

const MEMORY_SAMPLE_TIME = '2026-11-12T06:24:00Z'
const MEMORY_SAMPLE_SESSION = 'preview-session'
const sample = (
  id: string,
  dimension: MemoryEntry['dimension'],
  content: string,
  previous?: string
): MemoryEntry => ({
  id,
  dimension,
  content,
  previous,
  change: previous ? 'updated' : 'added',
  sessionId: MEMORY_SAMPLE_SESSION,
  updatedAt: MEMORY_SAMPLE_TIME,
  source: '本次会话 · 用户说明',
})
export const SAMPLE_ENTRIES: MemoryEntry[] = [
  sample('background', 'background', '熟悉整数规划，正在学习 Python。'),
  sample('collaboration', 'collaboration', '方案先讨论确认，再执行。存在关键分歧时，先说明依据。'),
  sample(
    'expression',
    'expression',
    '回答简洁，优先使用表格和要点。解释编程操作时需要提供具体步骤。',
    '回答尽量详细，包含完整推导。'
  ),

  sample(
    'focus',
    'focus',
    'CPS/HCPS 综述聚焦体系架构，重点关注系统分层与人机协同。',
    '调研 CPS/HCPS 的体系架构、基础理论、关键技术与典型应用。'
  ),
  sample(
    'progress',
    'progress',
    '已确定综述范围。下一步补充检索 ACM TCPS 及 CPS 专门会议的相关论文。'
  ),
]
