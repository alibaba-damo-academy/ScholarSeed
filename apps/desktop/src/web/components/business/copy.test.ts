import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { createInstance } from 'i18next'
import en from '../../../common/localization/locales/en/literature.json' with { type: 'json' }
import zh from '../../../common/localization/locales/zh/literature.json' with { type: 'json' }
import conversationEn from '../../../common/localization/locales/en/conversation.json' with { type: 'json' }
import conversationZh from '../../../common/localization/locales/zh/conversation.json' with { type: 'json' }
import {
  literatureOutlineConfirmation,
  literatureRetrievalAuthorization,
} from '../../features/literature/interaction.ts'
import { literatureCopy } from '../../features/literature/copy.ts'
import type { AnswerSource, ConvItem } from '../../model.ts'
import { answerCopyText, hasCopyCard, readCardCopy, replyCopyText } from './copying.ts'

const reference = { plugin: 'notes', component: 'focus', fingerprint: 'v1', binding: 'binding' }

test('search reply copy receives the linked authoritative authorization projection', async () => {
  const card: ConvItem = {
    kind: 'display_card',
    turnId: 'turn',
    card: {
      cardId: 'result',
      type: 'literature-search',
      component: { plugin: 'host', component: 'display.literature-search', fingerprint: 'v1' },
      content: {
        selection: { artifact_id: 'selection' },
        fulltext_authorization: { disposition: 'not_required', evidence_kind: 'abstract' },
      },
    },
  }
  const pending: ConvItem = {
    kind: 'hil',
    turnId: 'turn',
    requestId: 'authorization',
    hilKind: 'question',
    hilState: 'pending',
    questions: [{ id: 'question', question: 'Read?', resultCardId: 'result', options: [] }],
  }
  const legacy = {
    ...card,
    card: { ...card.card, content: { selection: { artifact_id: 'selection' } } },
  }
  for (const [items, expected] of [
    [[card], 'unknown'],
    [[legacy], 'unknown'],
    [[card, pending], 'pending'],
    [[card, { ...pending, hilState: 'resolved', answers: { question: '一键授权' } }], 'authorized'],
    [[card, { ...pending, hilState: 'cancelled' }], 'unknown'],
    [[card, { ...pending, hilState: 'resolved', answers: { question: '拒绝' } }], 'rejected'],
  ] as const) {
    await replyCopyText(
      items,
      'turn',
      async (_reference, data) => {
        assert.equal(
          (data.context as { authorization?: { status: string } })?.authorization?.status,
          expected
        )
        return { text: 'result' }
      },
      'missing'
    )
  }
})

test('reply copy leaves non-search card data unchanged', async () => {
  const content = { title: 'Review', context: { projectId: 'project' } }
  await replyCopyText(
    [
      {
        kind: 'display_card',
        turnId: 'turn',
        card: {
          cardId: 'review',
          type: 'literature-review',
          component: reference,
          content,
        },
      },
    ],
    'turn',
    async (_reference, data) => {
      assert.equal(data, content)
      return { text: 'Review' }
    },
    'missing'
  )
})

test('whole-answer copying preserves project titles and URLs shared by body and table', () => {
  const local = '/api/resource/raw?project=p&path=output%2Freport.md#L2'
  const web = 'https://example.test/paper'
  const sources: AnswerSource[] = [
    {
      kind: 'project',
      number: 1,
      source_kind: 'resource',
      project_id: 'p',
      path: 'output/report.md',
      title: 'report.md',
      url: local,
      citation_urls: [local],
    },
    {
      kind: 'searched',
      number: 2,
      title: '论文',
      url: web,
      search_kind: 'paper',
      search_id: 'read',
      citation_urls: [web],
    },
  ]
  const copied = answerCopyText(
    `正文[实验说明](${local})。\n\n| 项目 | 来源 |\n| --- | --- |\n| 数据 | [1](${local}) |\n| 论文 | [2](${web}) |`,
    sources
  )
  assert.ok(copied.includes(`[1] report.md\n${local}`))
  assert.ok(copied.includes(`[2] 论文\n${web}`))
  assert.equal(copied.split(local).length, 2)
})

test('private outline copy uses product-owned snapshot projection rather than stale plugin text', async () => {
  const localization = createInstance()
  await localization.init({
    lng: 'en',
    resources: { en: { literature: en }, zh: { literature: zh } },
    interpolation: { escapeValue: false },
  })
  const snapshot = JSON.parse(
    readFileSync(
      new URL(
        '../../../../../../skills/community/literature-review/components/outline.json',
        import.meta.url
      ),
      'utf8'
    )
  ).data
  const question = {
    id: 'outline-review:private',
    question: '原始中文确认问题',
    component: {
      plugin: 'literature-review',
      component: 'outline',
      fingerprint: 'frozen',
      binding: 'private-outline',
    },
    componentData: snapshot,
    options: [{ label: '按当前方案开始撰写' }],
    presentation: {
      kind: 'literature-outline-confirmation',
      format: 'PDF',
      citation_style: 'IEEE',
      timeout_seconds: null,
    },
  }
  const items: ConvItem[] = [
    {
      kind: 'interaction_reply',
      turnId: 'one',
      requestId: 'request',
      questions: [question],
      answers: { [question.id]: '按当前方案开始撰写' },
    },
  ]
  let pluginReads = 0
  const read = async () => {
    pluginReads += 1
    return { text: '旧的中文插件复制缓存' }
  }
  const copied = await replyCopyText(items, 'one', read, 'missing', undefined, {
    policies: [literatureOutlineConfirmation],
    localization,
  })
  assert.equal(pluginReads, 0)
  assert.match(copied, /Start writing with the outline above/)
  assert.match(copied, /\[x\] Start writing with the current plan/)
  assert.ok(copied.includes(snapshot.title))
  assert.doesNotMatch(copied, /原始中文确认问题|按当前方案开始撰写|旧的中文插件复制缓存|missing/)
  question.presentation.kind = 'unknown'
  assert.match(
    await replyCopyText(items, 'one', read, 'missing', undefined, {
      policies: [literatureOutlineConfirmation],
      localization,
    }),
    /旧的中文插件复制缓存/
  )
  assert.equal(pluginReads, 1)
})

test('localized reply copy keeps normalized historical authorization options selected', async () => {
  const localization = createInstance()
  await localization.init({
    lng: 'en',
    resources: { en: { literature: en } },
    interpolation: { escapeValue: false },
  })
  const question = {
    id: 'literature-review-fulltext:copy',
    header: '综述检索授权',
    question: '原始授权问题',
    component: reference,
    options: [{ label: '一键授权 (Recommended)' }, { label: '拒绝' }],
  }
  const items: ConvItem[] = [
    {
      kind: 'interaction_reply',
      turnId: 'one',
      requestId: 'request',
      questions: [question],
      answers: { [question.id]: '一键授权' },
    },
  ]
  const copied = await replyCopyText(
    items,
    'one',
    async (_reference, data) =>
      literatureCopy('interaction.question', data, localization.getFixedT(null, 'literature')),
    'missing',
    undefined,
    { policies: [literatureRetrievalAuthorization], localization }
  )
  const optionLines = copied.split('\n').filter((line) => /^\[[x ]\] /.test(line))
  const { authorize, reject, authorizeDescription, rejectDescription } = en.review.authorization
  assert.deepEqual(optionLines, [
    `[x] ${authorize} ${authorizeDescription}`,
    `[ ] ${reject} ${rejectDescription}`,
  ])
})

test('current copy presentation survives stale plugin state without changing server business data', async (context) => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'window')
  context.after(() => {
    if (original) Object.defineProperty(globalThis, 'window', original)
    else Reflect.deleteProperty(globalThis, 'window')
  })
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      scholarseed: {
        deviceSkills: async () => ({
          status: 200,
          body: JSON.stringify({
            content: null,
            data: { question: '服务端原文', unchanged: 7 },
            state: {
              displayQuestion: '旧语言问题',
              options: [{ label: '按当前方案开始撰写', displayLabel: '旧语言选项' }],
              answers: [],
            },
          }),
        }),
      },
    },
  })
  const options = [
    { label: '按当前方案开始撰写', displayLabel: 'Start writing with the current plan' },
  ]
  const answers = ['按当前方案开始撰写']
  await readCardCopy(
    reference,
    'session',
    (data) => {
      assert.equal(data.question, '服务端原文')
      assert.equal(data.unchanged, 7)
      assert.equal(data.displayQuestion, 'Current English question')
      assert.deepEqual(data.options, options)
      assert.deepEqual(data.answers, answers)
      return { text: 'English copy' }
    },
    { question: '客户端原文', displayQuestion: 'Current English question', options, answers }
  )
})

test('whole reply copies outline presentation in the current language, including cold history', async () => {
  const localization = createInstance()
  await localization.init({
    lng: 'en',
    resources: { en: { literature: en }, zh: { literature: zh } },
    interpolation: { escapeValue: false },
  })
  const question = {
    id: 'outline-review:copy',
    question: '是否按上述大纲开始撰写？',
    component: reference,
    options: [{ label: '按当前方案开始撰写' }],
    presentation: {
      kind: 'literature-outline-confirmation',
      format: 'PDF',
      citation_style: 'IEEE',
      timeout_seconds: null,
    },
  }
  const items: ConvItem[] = [
    {
      kind: 'interaction_reply',
      turnId: 'one',
      requestId: 'request',
      questions: [question],
      answers: { [question.id]: '按当前方案开始撰写' },
    },
  ]
  const copy = () =>
    replyCopyText(
      items,
      'one',
      async (_reference, data) =>
        literatureCopy('interaction.question', data, localization.getFixedT(null, 'literature')),
      'missing',
      undefined,
      { policies: [literatureOutlineConfirmation], localization }
    )
  const english = await copy()
  assert.match(english, /Start writing with the outline above/)
  assert.match(english, /\[x\] Start writing with the current plan/)
  assert.doesNotMatch(english, /[\p{Script=Han}]/u)
  await localization.changeLanguage('zh')
  assert.match(await copy(), /是否按上述大纲/)
  await localization.changeLanguage('en')
  assert.equal(await copy(), english)
  assert.equal(question.options[0].label, '按当前方案开始撰写')
  assert.equal(
    items[0].kind === 'interaction_reply' && items[0].answers[question.id],
    '按当前方案开始撰写'
  )
})

test('answered paper questions retain their displayed default selection and empty prompt', async () => {
  for (const papers of [[{ id: 'paper', label: 'Paper' }], []]) {
    const items: ConvItem[] = [
      {
        kind: 'interaction_reply',
        turnId: 'one',
        requestId: 'request',
        questions: [
          {
            id: 'permission',
            question: 'Read these papers?',
            component: reference,
            papers,
            options: [],
          },
        ],
        answers: { permission: papers.length ? 'Allow' : 'Reject' },
      },
    ]
    const copied = await replyCopyText(
      items,
      'one',
      async (_reference, data) => {
        assert.equal(data.question, 'Read these papers?')
        assert.deepEqual(
          data.selected_paper_ids,
          papers.map((paper) => paper.id)
        )
        return { text: String(data.question) }
      },
      'missing'
    )
    assert.equal(copied, `Read these papers?\n${papers.length ? 'Allow' : 'Reject'}`)
  }
})

test('whole reply supplies each displayed card identity for complete result loading', async () => {
  const items = [
    {
      kind: 'display_card',
      turnId: 'one',
      card: {
        cardId: 'saved-search',
        type: 'literature-search',
        component: reference,
        content: { retained: 40 },
      },
    },
  ] as ConvItem[]
  let savedCard: string | undefined
  await replyCopyText(
    items,
    'one',
    async (_reference, _data, cardId) => {
      savedCard = cardId
      return { text: '全部 40 篇' }
    },
    'missing'
  )
  assert.equal(savedCard, 'saved-search')
})

for (const snapshot of [
  { name: 'display defaults', state: {}, expected: ['paper'] },
  { name: 'persisted cleared selection', state: { selected_paper_ids: [] }, expected: [] },
]) {
  test(`card copy retains ${snapshot.name} with current server fields`, async (context) => {
    const original = Object.getOwnPropertyDescriptor(globalThis, 'window')
    context.after(() => {
      if (original) Object.defineProperty(globalThis, 'window', original)
      else Reflect.deleteProperty(globalThis, 'window')
    })
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        scholarseed: {
          deviceSkills: async () => ({
            status: 200,
            body: JSON.stringify({
              content: null,
              data: { question: '后端当前问题', papers: [{ id: 'paper', label: '论文' }] },
              state: snapshot.state,
            }),
          }),
        },
      },
    })
    let projected: Record<string, unknown> = {}
    await readCardCopy(
      reference,
      'session',
      (value) => {
        projected = value
        return { text: '复制内容' }
      },
      { question: '界面旧问题', selected_paper_ids: ['paper'] }
    )
    assert.equal(projected.question, '后端当前问题')
    assert.deepEqual(projected.selected_paper_ids, snapshot.expected)
  })
}

test('answer copy retains native citation markers, UTF-16 positions and public source links', () => {
  const paragraph = '🔬 开头与结尾最好、中段显著下降。'
  const text = `${paragraph}\n\n长上下文检索。<!-- scholarseed-ref private -->`
  const sources = [
    {
      kind: 'searched' as const,
      number: 1,
      title: 'Lost in the Middle',
      url: 'https://arxiv.org/abs/2307.03172',
      search_kind: 'paper' as const,
      search_id: 'search',
      citation_urls: ['https://arxiv.org/abs/2307.03172'],
      occurrences: [
        { start_utf16: 0, end_utf16: paragraph.length },
        { start_utf16: 0, end_utf16: paragraph.length },
        { start_utf16: paragraph.length + 2, end_utf16: paragraph.length + 10 },
        { start_utf16: 0, end_utf16: text.length + 1 },
      ],
    },
  ]
  const copied = answerCopyText(text, sources)
  assert.ok(copied.includes(`${paragraph}[1]`))
  assert.ok(copied.includes(sources[0].url))
  assert.ok(copied.includes(sources[0].title))
  assert.doesNotMatch(copied, /scholarseed-ref|private|search_id/)
  assert.equal(copied.split(`${paragraph}[1]`).length - 1, 1)
})

test('whole reply does not repeat a prompt already supplied by its card', async () => {
  const items = [
    {
      kind: 'interaction_reply',
      turnId: 'one',
      requestId: 'request',
      questions: [{ id: 'focus', question: '阅读重点？', component: reference, options: [] }],
      answers: { focus: '证据' },
    },
  ] as ConvItem[]
  const copied = await replyCopyText(
    items,
    'one',
    async () => ({ text: '阅读重点？\n[x] 证据' }),
    'missing'
  )
  assert.equal(copied.split('阅读重点？').length - 1, 1)
  assert.equal(copied.split('证据').length - 1, 1)
})

test('selected answers with descriptions are not repeated after their cards', async () => {
  const content = '阅读重点？\n[x] 证据 对照实验与数字'
  const items: ConvItem[] = [
    {
      kind: 'interaction_reply',
      turnId: 'one',
      requestId: 'request',
      questions: [{ id: 'focus', question: '阅读重点？', component: reference, options: [] }],
      answers: { focus: '证据' },
    },
  ]
  assert.equal(
    await replyCopyText(items, 'one', async () => ({ text: content }), 'missing'),
    content
  )
})

test('receipt citations retain displayed numbering without internal destinations', () => {
  const sources: AnswerSource[] = [
    { number: 4, kind: 'receipt', handle: 'first', citation_urls: ['scholarseed-cite:first'] },
    { number: 5, kind: 'receipt', handle: 'second', citation_urls: ['scholarseed-cite:second'] },
  ]
  const text =
    '事实[1](scholarseed-cite:first)。后续[1][evidence]。\n\n[evidence]: scholarseed-cite:second'
  const copied = answerCopyText(text, sources)
  assert.equal(copied.trim(), '事实[4]。后续[5]。')
  assert.doesNotMatch(copied, /scholarseed-cite|first|second/)
  const code = '`[1](scholarseed-cite:first)`\n\n```md\n[1](scholarseed-cite:first)\n```'
  assert.equal(answerCopyText(code, sources), code)
})

test('whole reply prefers the answered interaction over its pending projection', async () => {
  const question = { id: 'focus', question: '阅读重点？', component: reference, options: [] }
  const items = [
    {
      kind: 'hil',
      hilKind: 'question',
      turnId: 'one',
      requestId: 'request',
      questions: [question],
    },
    {
      kind: 'interaction_reply',
      turnId: 'one',
      requestId: 'request',
      questions: [question],
      answers: { focus: '证据' },
    },
  ] as ConvItem[]
  const copied = await replyCopyText(items, 'one', async () => ({ text: '卡片正文' }), 'missing')
  assert.ok(copied.includes('证据'))
  assert.equal(copied.split('卡片正文').length - 1, 1)
})

test('an answer-only projection retains its original question and card', async () => {
  const items = [
    {
      kind: 'hil',
      hilKind: 'question',
      turnId: 'one',
      requestId: 'request',
      questions: [{ id: 'focus', question: '阅读重点？', component: reference, options: [] }],
    },
    { kind: 'interaction_reply', turnId: 'one', requestId: 'request', answers: { focus: '证据' } },
  ] as ConvItem[]
  assert.equal(
    await replyCopyText(items, 'one', async () => ({ text: '卡片正文' }), 'missing'),
    '阅读重点？\n卡片正文\n证据'
  )
})
test('reply copy preserves message order, private comment filtering and one copy per binding', async () => {
  const items = [
    { kind: 'agent', turnId: 'one', text: '开始<!-- scholarseed-ref private -->' },
    {
      kind: 'display_card',
      turnId: 'one',
      card: { component: reference, content: {}, cardId: 'card' },
    },
    {
      kind: 'display_card',
      turnId: 'one',
      card: { component: reference, content: {}, cardId: 'duplicate' },
    },
    { kind: 'agent', turnId: 'two', text: '另一个回合' },
    { kind: 'agent', turnId: 'one', text: '结论' },
  ] as ConvItem[]
  let requests = 0
  assert.equal(
    await replyCopyText(
      items,
      'one',
      async () => {
        requests++
        return { text: '证据卡' }
      },
      '[卡片未提供文本]'
    ),
    '开始\n\n证据卡\n\n结论'
  )
  assert.equal(requests, 1)
})

test('card-only replies and missing card content are not silently dropped', async () => {
  const items: ConvItem[] = [
    {
      kind: 'hil',
      hilKind: 'question',
      turnId: 'one',
      requestId: 'request',
      questions: [{ id: 'focus', question: '阅读重点？', component: reference, options: [] }],
      answers: { focus: '证据' },
    },
  ]
  assert.equal(
    await replyCopyText(items, 'one', async () => null, '[卡片未提供文本]'),
    '阅读重点？\n[卡片未提供文本]\n证据'
  )
  await assert.rejects(
    replyCopyText(
      items,
      'one',
      async () => {
        throw new Error('denied')
      },
      'missing'
    ),
    /denied/
  )
})

test('multiline card questions are included only once', async () => {
  const question = '请选择阅读重点：\n实验结果还是研究方法？'
  const items: ConvItem[] = [
    {
      kind: 'interaction_reply',
      turnId: 'one',
      requestId: 'request',
      questions: [{ header: 'focus', question, component: reference, options: [] }],
      answers: { focus: '实验结果' },
    },
  ]
  const content = `${question}\n\n[x] 实验结果`
  assert.equal(
    await replyCopyText(items, 'one', async () => ({ text: content }), 'missing'),
    content
  )
})

test('answered question projections retain card content and the actual answer', async () => {
  const items: ConvItem[] = [
    {
      kind: 'interaction_reply',
      turnId: 'one',
      requestId: 'request',
      questions: [{ header: 'focus', question: '阅读重点？', component: reference, options: [] }],
      answers: { focus: '证据' },
    },
  ]
  assert.equal(
    await replyCopyText(items, 'one', async () => ({ text: '证据卡正文' }), 'missing'),
    '阅读重点？\n证据卡正文\n证据'
  )
})

test('native artifact, delivery and review cards remain in the copied conversation order', async () => {
  const items: ConvItem[] = [
    { kind: 'agent', turnId: 'one', text: '验证方案如下' },
    {
      kind: 'artifact',
      turnId: 'one',
      artifact: {
        artifact_id: 'plan',
        title: '研究验证方案',
        name: 'plan.md',
        path: 'outputs/plan.md',
        status: 'available',
      },
    },
    {
      kind: 'delivery',
      turnId: 'one',
      delivery: {
        deliveryId: 'delivery',
        label: '交付材料',
        status: 'ready',
        members: [
          {
            materialId: 'material',
            title: '实验清单',
            workspacePath: 'outputs/checklist.md',
            mediaType: 'text/markdown',
            previewAvailable: true,
            revision: 'v1',
            versionId: 'version',
            primary: true,
          },
        ],
      },
    },
    {
      kind: 'review',
      turnId: 'one',
      review: {
        batchId: 'batch',
        projectId: 'project',
        fileIds: ['file'],
        reviewIds: ['review'],
        paths: ['outputs/review.md'],
      },
    },
    { kind: 'agent', turnId: 'one', text: '请检查对照实验' },
  ]
  for (const item of items.slice(1, 4)) assert.equal(hasCopyCard(item), true)
  const copied = await replyCopyText(
    items,
    'one',
    async () => {
      throw new Error('not_a_plugin')
    },
    'missing'
  )
  for (const value of [
    '研究验证方案',
    'plan.md',
    'outputs/plan.md',
    'available',
    '交付材料',
    'ready',
    '实验清单',
    'outputs/checklist.md',
    'outputs/review.md',
  ])
    assert.ok(copied.includes(value), value)
  assert.ok(copied.indexOf('验证方案如下') < copied.indexOf('outputs/plan.md'))
  assert.ok(copied.indexOf('outputs/plan.md') < copied.indexOf('outputs/checklist.md'))
  assert.ok(copied.indexOf('outputs/review.md') < copied.indexOf('请检查对照实验'))
  assert.doesNotMatch(copied, /material|version|project|batch|missing/)
})

test('custom plugin cancel and submit receipts copy localized status instead of raw JSON', async () => {
  const localization = createInstance()
  await localization.init({
    lng: 'zh',
    fallbackLng: 'en',
    ns: ['conversation'],
    defaultNS: 'conversation',
    resources: {
      zh: { conversation: conversationZh },
      en: { conversation: conversationEn },
    },
    interpolation: { escapeValue: false },
  })
  const customReference = {
    plugin: 'interview-excerpt-review',
    component: 'review',
    fingerprint: 'sha256:review',
    binding: 'review-binding',
  }
  const makeItems = (action: 'cancel' | 'export'): ConvItem[] => [
    {
      kind: 'interaction_reply',
      turnId: 'one',
      requestId: 'req-review',
      questions: [
        {
          id: 'req-review',
          question: '访谈片段复核',
          component: customReference,
          options: [],
        },
      ],
      answers: {
        'req-review': JSON.stringify({ action, values: { selected_ids: ['P01', 'P03'] } }),
      },
    },
  ]
  const cancelledZh = await replyCopyText(
    makeItems('cancel'),
    'one',
    async () => ({ text: '已选 2 条：P01、P03' }),
    'missing',
    undefined,
    { policies: [], localization }
  )
  assert.equal(cancelledZh, '访谈片段复核\n已选 2 条：P01、P03\n已取消')
  assert.doesNotMatch(cancelledZh, /selected_ids|"action"/)
  const submittedZh = await replyCopyText(
    makeItems('export'),
    'one',
    async () => ({ text: '已选 2 条：P01、P03' }),
    'missing',
    undefined,
    { policies: [], localization }
  )
  assert.equal(submittedZh, '访谈片段复核\n已选 2 条：P01、P03\n已提交')
  await localization.changeLanguage('en')
  const cancelledEn = await replyCopyText(
    makeItems('cancel'),
    'one',
    async () => ({ text: 'Selected 2: P01, P03' }),
    'missing',
    undefined,
    { policies: [], localization }
  )
  assert.equal(cancelledEn, '访谈片段复核\nSelected 2: P01, P03\nCancelled')
})
