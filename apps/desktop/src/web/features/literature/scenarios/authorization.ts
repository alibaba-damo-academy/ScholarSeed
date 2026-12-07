export type PreviewAuthorizationState = 'pending' | 'authorized' | 'rejected'
export type PreviewAuthorizationKind = 'precise' | 'review'

export const PREVIEW_AUTHORIZATION = Object.freeze({
  title: '全文操作确认 · 模拟文献会话',
  prompt: '请检索长上下文相关文献，先展示范围，经过全文授权后再继续。不要导入文献库。',
  introduction:
    '已整理 4 篇模拟候选文献，请确认本次全文读取范围。此场景不会联网、下载、调用模型或入库。',
  authorized: '模拟授权已记录；此处仅展示操作确认结果，没有实际下载、读取或入库。',
  rejected: '模拟全文授权已拒绝；保留候选结果，可从回执重新授权。没有执行全文读取或入库。',
  reviewRejected: '模拟全文授权已拒绝，流程已停止；保留候选结果，没有执行全文读取或入库。',
  allow: '一键授权',
  deny: '拒绝',
  decisionSource: 'user_explicit',
  cardType: 'literature-search',
  questionPrefix: 'precise-search-fulltext:',
  paperPrefix: 'paper:',
  papers: Object.freeze([
    '模拟文献 A：长上下文中的信息位置效应',
    '模拟文献 B：检索增强生成中的证据排序',
    '模拟文献 C：长文本问答与引用定位',
    '模拟文献 D：多文档检索的可复现评估与范围控制',
  ]),
})
