import type { DiscoveryFeed } from '../feed'

export const DISCOVERY_COLD_START: DiscoveryFeed = {
  eligible: false,
  interests: [
    {
      id: 'reasoning',
      label: { zh: '推理模型', en: 'Reasoning models' },
      paperIds: ['psydepth', 'rpeg', 'tmi', 'leandojo2'],
      matchTerms: ['强化学习', 'reinforcement learning', '大语言模型', 'large language models'],
    },
    {
      id: 'agents',
      label: { zh: '科研智能体', en: 'Research agents' },
      paperIds: ['autodna', 'tmi', 'leandojo2'],
      matchTerms: ['多智能体', 'multi-agent'],
    },
    { id: 'proofs', label: { zh: '自动化证明', en: 'Automated proofs' }, paperIds: ['leandojo2'] },
    { id: 'experiments', label: { zh: '实验自动化', en: 'Lab automation' }, paperIds: ['autodna'] },
    {
      id: 'astronomy',
      label: { zh: '系外行星探测', en: 'Exoplanet detection' },
      paperIds: ['flip'],
    },
  ],
  recommendations: ['flip', 'autodna', 'psydepth', 'leandojo2', 'tmi', 'rpeg'].map((paperId) => ({
    paperId,
    reason: { zh: '探索不同研究方向', en: 'Explore different research directions' },
  })),
}

export const DISCOVERY_PERSONALIZED: DiscoveryFeed = {
  ...DISCOVERY_COLD_START,
  eligible: true,
  recommendations: [
    {
      paperId: 'rpeg',
      reason: {
        zh: '因为你关注推理模型与强化学习',
        en: 'Because you follow reasoning models and reinforcement learning',
      },
    },
    {
      paperId: 'leandojo2',
      reason: {
        zh: '拓展你关注的自动化推理方向',
        en: 'Explore your interest in automated reasoning',
      },
    },
    {
      paperId: 'flip',
      reason: {
        zh: '跨领域发现：机器学习在科学研究中的应用',
        en: 'Across disciplines: machine learning for science',
      },
    },
    {
      paperId: 'psydepth',
      reason: {
        zh: '延伸了解推理模型的能力边界',
        en: 'Explore the limits of reasoning models',
      },
    },
    {
      paperId: 'tmi',
      reason: {
        zh: '因为你关注智能体的推理与协作',
        en: 'Because you follow agent reasoning and collaboration',
      },
    },
    {
      paperId: 'autodna',
      reason: {
        zh: '跨领域发现：AI 驱动的实验自动化',
        en: 'Across disciplines: AI-driven experimental automation',
      },
    },
  ],
}
