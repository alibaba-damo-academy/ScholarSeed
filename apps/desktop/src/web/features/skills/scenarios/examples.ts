import type { SkillInfo } from '../../../api.ts'

export const PREVIEW_STARTER_SKILLS = [
  'precise-literature-search',
  'literature-review',
  'research-idea-partner',
]

export const PREVIEW_SKILLS: readonly SkillInfo[] = [
  ...PREVIEW_STARTER_SKILLS.map((name): SkillInfo => ({
    name,
    description: '科研任务模板模拟技能，不调用真实模型或工具。',
    group: 'scholarseed',
    source: 'builtin',
    enabled: true,
    active: true,
    removable: false,
    toggleable: false,
    dependency_status: 'ready',
    icon: 'search',
  })),
  {
    name: 'preview-notes',
    description: '隔离的模拟技能，仅供设置界面验证。',
    group: 'user',
    source: 'user',
    enabled: true,
    active: true,
    removable: true,
    toggleable: true,
    dependency_status: 'ready',
    icon: 'doc',
  },
  {
    name: 'preview-required',
    description: '模拟不可禁用的内置技能。',
    group: 'scholarseed',
    source: 'builtin',
    enabled: true,
    active: true,
    removable: false,
    toggleable: false,
    dependency_status: 'ready',
    icon: 'search',
  },
  {
    name: 'preview-unavailable',
    description: '模拟依赖缺失状态，不访问本机依赖。',
    group: 'user',
    source: 'user',
    enabled: true,
    active: false,
    removable: true,
    toggleable: true,
    dependency_status: 'missing',
    unavailable_reason: '模拟依赖尚未准备',
    dependencies: [
      {
        name: 'preview-dependency',
        kind: 'binary',
        status: 'missing',
        message: '只展示依赖缺失，不安装或执行程序。',
      },
    ],
    icon: 'play',
  },
]
