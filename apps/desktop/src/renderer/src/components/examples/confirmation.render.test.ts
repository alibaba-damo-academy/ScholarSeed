import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import { chromium, expect } from '@playwright/test'
import { createServer, type Plugin } from 'vite'
import { renderFixture } from '../../../../test-helpers/render.ts'
import componentsZh from '../../../../localization/locales/zh/components.json' with { type: 'json' }

const ROOT = path.resolve(import.meta.dirname, '../..')
const ENTRY = '\0confirmation-example'
const plugin: Plugin = {
  name: 'confirmation-example',
  resolveId: (source) => (source === 'confirmation-example' ? ENTRY : undefined),
  load(id) {
    if (id !== ENTRY) return
    if (process.env.CONFIRMATION_BUSINESS_FIXTURE === '1')
      return `
      import React, {useState} from 'react'
      import {createRoot} from 'react-dom/client'
      import {I18nextProvider} from 'react-i18next'
      import {createLocalization} from '/@fs/${path.resolve(ROOT, '../../localization/engine.ts')}'
      import {resources} from '/@fs/${path.resolve(ROOT, '../../localization/resources.ts')}'
      import {HilCard} from '/components/business/Stream.tsx'
      import {InteractionPolicyProvider} from '/components/business/Interactions.tsx'
      import {fileRecovery, saveRecovery} from '/features/assistant/recovery.ts'
      import {TooltipProvider} from '/components/ui'
      import '/styles.css'
      const localization = createLocalization('zh', resources, {report: () => undefined})
      const scenario = new URLSearchParams(location.search).get('case')
      const target = 'C:\\\\研究资料\\\\' + '长路径'.repeat(32) + '\\\\研究简报.md'
      const question = {id: 'file-recovery:fixture', header: scenario === 'read' ? 'file_read_failed' : 'file_write_denied', question: 'broken.pdf', options: [{label:'retry_file'},{label:scenario === 'read' ? 'remove_file' : 'cancel_save'}]}
      const initial = {kind:'hil', requestId:'request', turnId:'turn', body:'', hilState:'pending',
        hilKind:scenario === 'file' ? 'file_approval' : scenario === 'command' ? 'command_approval' : ['permission','destructive'].includes(scenario) ? 'permission' : 'question',
        ...(scenario === 'file' ? {changes:[{path:target,kind:'add'}]} : scenario === 'command' ? {command:'echo text > /outside.md'} : ['permission','destructive'].includes(scenario) ? {safetyTags:scenario === 'destructive' ? ['destructive'] : []} : {questions:[question]})}
      window.responses = []
      window.settingsOpened = 0
      window.scholarseed = {openSystemPermission:async () => {window.settingsOpened += 1;return true}}
      function Fixture() {
        const [item,setItem] = useState(initial)
        const controller = {sessionId:'session',threadId:'thread',
          patchThread:(_thread,update) => setItem(current => (typeof update === 'function' ? update({conversation:[current]}) : update).conversation?.[0] ?? current),
          respond:async (_session,_request,body) => {window.responses.push(body);return {ok:false,outcome:'failed',error:'fixture-rejected'}},
          interrupt:async () => ({})}
        return React.createElement(InteractionPolicyProvider,{policies:[fileRecovery,saveRecovery]},React.createElement(HilCard,{item,presentation:'dock',controller}))
      }
      createRoot(document.getElementById('root')).render(React.createElement(I18nextProvider,{i18n:localization},React.createElement(TooltipProvider,null,React.createElement(Fixture))))
    `
    return `
      import React, {useState} from 'react'
      import {createRoot} from 'react-dom/client'
      import {I18nextProvider} from 'react-i18next'
      import {createLocalization} from '/@fs/${path.resolve(ROOT, '../../localization/engine.ts')}'
      import {resources} from '/@fs/${path.resolve(ROOT, '../../localization/resources.ts')}'
      import {ConfirmationExample} from '/components/examples/Confirmation.tsx'
      import {ButtonScenes} from '/components/examples/Buttons.tsx'
      import {FieldScenes} from '/components/examples/Fields.tsx'
      import {ExampleGrid} from '/components/examples/Example.tsx'
      import {ExampleNavigationContext} from '/components/examples/context.ts'
      import {Showcase} from '/components/examples/Showcase.tsx'
      import {LiteratureAuthorizationCard} from '/features/literature/Scope.tsx'
      import {TooltipProvider,Card} from '/components/ui'
      import '/styles.css'
      const localization = createLocalization('zh', resources, {report: () => undefined})
      const AtomicInstance = React.lazy(async () => {
        await import('/browser.ts')
        const {ComponentsPage,AtomicExample,ToggleExamples,ComponentSample,ConversationMaterialExample,ContextScenes,TextMessageExample,ConversationMaterialScenes} = await import('/components/examples/ComponentsPage.tsx')
        const {PdfeMaterialsProvider} = await import('/@fs/${path.resolve(ROOT, '../../../preview/Materials.tsx')}')
        const {default:pdfeText} = await import('/@fs/${path.resolve(ROOT, '../../../preview/locales/zh.json')}')
        const {OpenUIScenes} = await import('/components/examples/OpenUI.tsx')
        const {ProcessingScenes} = await import('/components/examples/Processing.tsx')
        const {ArtifactScenes} = await import('/components/examples/Artifacts.tsx')
        const {CitationScenes} = await import('/components/examples/Citations.tsx')
        const {StoreProvider} = await import('/store.tsx')
        const {ToastProvider} = await import('/components/ui')
        const {DocumentWorkspace,DocumentWorkspaceContext} = await import('/features/workbench/workspace.ts')
        const documents = new DocumentWorkspace({load:async()=>{throw new Error('document not configured for this fixture')}})
        return {default: () => {
          const query = new URLSearchParams(location.search)
          if(query.get('template') === 'shell') sessionStorage.setItem('pdfe-design-system:null:'+query.get('category')+':mode','list')
          const sample = query.get('template') === 'shell' ? React.createElement(PdfeMaterialsProvider,{translate:key=>pdfeText[key]??key},React.createElement(ComponentsPage))
            : query.get('template') === 'context' ? React.createElement(ContextScenes)
            : query.get('template') === 'text' ? React.createElement(TextMessageExample)
            : query.get('template') === 'messages' ? React.createElement(ConversationMaterialScenes,{material:'messages'})
            : query.get('template') === 'clarification' ? React.createElement(ConversationMaterialScenes,{material:'clarification'})
            : query.get('template') === 'artifacts' ? React.createElement(ArtifactScenes,{kind:'files'})
            : ['sources','markers'].includes(query.get('template')) ? React.createElement(CitationScenes,{kind:query.get('template')})
            : query.has('processing')
            ? React.createElement(ProcessingScenes, {kind:'plan', renderMaterial:(material,scene) => React.createElement(ConversationMaterialExample,{material,initialState:scene,compact:true})})
            : query.has('upstream')
            ? query.has('scenes') ? React.createElement(OpenUIScenes, {name:query.get('upstream')}) : React.createElement(ComponentSample, {id:'openui-'+query.get('upstream')})
            : query.has('toggle-examples') ? React.createElement(ToggleExamples) : React.createElement(AtomicExample, {id:query.get('instance') ?? 'collapsible:0'})
          return React.createElement(DocumentWorkspaceContext.Provider,{value:documents},React.createElement(ToastProvider, null, React.createElement(StoreProvider, {assistantSources: []}, sample)))
        }}
      })
      function Showroom() {
        if (location.search.includes('card-theme')) return React.createElement('div',null,['bordered','flat','elevated'].map(variant=>React.createElement(Card,{key:variant,variant,'data-testid':'theme-'+variant},variant)))
        if (location.search.includes('atomic-instance')) return React.createElement(React.Suspense, null, React.createElement(AtomicInstance))
        if (location.search.includes('unequal')) return React.createElement(ExampleGrid, {examples: [
          {id:'tall',wide:true,title:'Tall',description:'Detailed sample',code:Array.from({length:200},(_,index)=>'// Code line ' + index).join('\\n'),preview:React.createElement('div', null, Array.from({length:12},(_,index) => React.createElement('p',{key:index},'Sample line ' + index)))},
          {id:'short',wide:true,title:'Short',description:'Compact sample',code:'<span />',preview:React.createElement('span',null,'Compact')},
        ]})
        if (location.search.includes('layout')) return React.createElement(ExampleNavigationContext.Provider, {
          value: {writeCode: async text => {window.copiedCode = text}},
        }, location.search.includes('fields') ? React.createElement(FieldScenes, {kind: new URLSearchParams(location.search).get('kind')}) : React.createElement(ButtonScenes))
        return React.createElement(Showcase, {
          componentId: location.search.includes('classified') ? 'button' : 'conversation-confirmation', title: 'Confirmation', description: 'Usage', code: '',
          sample: React.createElement('p', {'data-testid': 'basic-sample'}, 'Basic sample'),
          reference: React.createElement('span', {'data-testid': 'basic-reference'}, 'Reference'),
        }, location.search.includes('classified') ? React.createElement(ButtonScenes) : location.search.includes('configured') ? React.createElement(FieldScenes,{kind:'input'}) : React.createElement(ConfirmationExample,{reference:() => React.createElement('span',{'data-testid':'usage-reference'},'Reference')}))
      }
      function LongSelection() {
        const papers = Array.from({length: 30}, (_, index) => ({id: String(index), label: 'Paper ' + index}))
        const [selected, setSelected] = useState(papers.map(paper => paper.id))
        return React.createElement(LiteratureAuthorizationCard, {
          selectable: true, papers, selectedPaperIds: selected, expanded: true,
          onExpandedChange: () => undefined, onSelectionChange: setSelected,
          onAllow: () => undefined, onDeny: () => undefined,
        })
      }
      createRoot(document.getElementById('root')).render(
        React.createElement(I18nextProvider, {i18n: localization},
          React.createElement(TooltipProvider, null, React.createElement(
            location.search.includes('showroom') ? Showroom : location.search.includes('long-selection') ? LongSelection : ConfirmationExample))))
    `
  },
  configureServer(server) {
    server.middlewares.use('/confirmation-example.html', async (_request, response) => {
      response.setHeader('Content-Type', 'text/html')
      response.end(
        await server.transformIndexHtml(
          '/confirmation-example.html',
          '<!doctype html><div id="root"></div><script type="module">import "confirmation-example"</script>'
        )
      )
    })
  },
}

test(
  'conversation templates retain states, expose all reference types and edit real message text',
  { timeout: 90_000 },
  async (context) => {
    const fixture = await renderFixture(ROOT, {
      launch: () => chromium.launch({ headless: true, channel: process.env.PLAYWRIGHT_CHANNEL }),
      create: (config) => createServer({ ...config, plugins: [...(config.plugins ?? []), plugin] }),
    })
    context.after(() => fixture.close())
    const page = await fixture.page(context)
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.goto(
      new URL('/confirmation-example.html?showroom&atomic-instance&template=context', fixture.url)
        .href
    )
    await expect(page.getByTestId('component-example-card')).toHaveCount(9)
    const [simple, multiple, files] = await Promise.all([
      page.locator('[data-example-id="image"]').boundingBox(),
      page.locator('[data-example-id="images"]').boundingBox(),
      page.locator('[data-example-id="files"]').boundingBox(),
    ])
    assert.ok(simple && multiple && files && multiple.width > simple.width * 1.9)
    assert.equal(multiple.x, files.x)
    assert.ok(files.y >= multiple.y + multiple.height)
    for (const id of [
      'image',
      'file',
      'annotation',
      'selection',
      'skill',
      'session',
      'images',
      'files',
      'mixed',
    ]) {
      await expect(page.locator(`[data-example-id="${id}"]`)).toHaveCount(1)
    }
    await expect(
      page.locator('[data-example-id="mixed"] [data-attachment-scene="before"]')
    ).toHaveCount(1)
    await expect(
      page.locator('[data-example-id="mixed"] [data-attachment-scene="before"]')
    ).toHaveCSS('flex-wrap', 'nowrap')
    await expect(
      page.locator('[data-example-id="mixed"] [data-attachment-scene="before"]')
    ).toHaveCSS('overflow-x', 'auto')
    const file = page.locator('[data-example-id="file"]')
    const [fileCanvas, fileList] = await Promise.all([
      file.getByTestId('example-preview').boundingBox(),
      file.locator('[data-slot="attachment-list"]').boundingBox(),
    ])
    assert.ok(fileCanvas && fileList && Math.abs(fileList.x - fileCanvas.x) < 1)
    await file.locator('[data-slot="attachment-list"]').hover()
    const removeFile = file.getByRole('button', {
      name: '移除附件 protein-folding-survey.pdf',
      exact: true,
    })
    await expect(removeFile).toBeVisible()
    assert.equal(
      await removeFile.evaluate((button) => {
        const box = button.getBoundingClientRect()
        for (let ancestor = button.parentElement; ancestor; ancestor = ancestor.parentElement) {
          const style = getComputedStyle(ancestor)
          if (!/(auto|scroll|hidden)/.test(style.overflowX)) continue
          const clip = ancestor.getBoundingClientRect()
          if (box.left < clip.left - 1 || box.right > clip.right + 1) return false
        }
        return true
      }),
      true
    )
    await page
      .locator('[data-example-id="selection"]')
      .getByRole('button', { name: '3 条划词', exact: true })
      .hover()
    const quotes = ['研究目的 · 引言', '数据划分 · 方法', '验证方案 · 实验']
    const contents: string[] = []
    for (const name of quotes) {
      const quote = page.getByRole('button', { name, exact: true })
      await expect(quote).toBeVisible()
      contents.push(await quote.innerText())
    }
    assert.equal(new Set(contents).size, 3)
    const imageRemove = page
      .locator('[data-example-id="mixed"]')
      .getByRole('button', { name: '移除图片 reasoning-evaluation.png', exact: true })
    await page.locator('[data-example-id="mixed"]').getByTestId('attachment-images').hover()
    assert.equal(
      await imageRemove.evaluate((button) => {
        const box = button.getBoundingClientRect()
        for (let ancestor = button.parentElement; ancestor; ancestor = ancestor.parentElement) {
          const style = getComputedStyle(ancestor)
          if (!/(auto|scroll|hidden)/.test(style.overflowX)) continue
          const clip = ancestor.getBoundingClientRect()
          if (box.left < clip.left - 1 || box.right > clip.right + 1) return false
        }
        return true
      }),
      true
    )
    await expect(page.getByRole('tab', { name: '状态', exact: true })).toHaveCount(0)
    await expect(page.getByRole('tablist', { name: '状态', exact: true })).toHaveCount(1)
    await page.getByRole('tab', { name: '发送后', exact: true }).click()
    await expect(
      page.locator('[data-example-id="mixed"] [data-attachment-scene="after"]')
    ).toHaveCount(1)
    const mixed = page.locator('[data-example-id="mixed"]')
    const layers = await Promise.all(
      [
        'context-sent-selections',
        'context-sent-images',
        'context-sent-files',
        'context-sent-inline',
      ].map((id) => mixed.getByTestId(id).boundingBox())
    )
    for (let index = 1; index < layers.length; index++) {
      assert.ok(
        layers[index - 1] &&
          layers[index] &&
          layers[index]!.y >= layers[index - 1]!.y + layers[index - 1]!.height
      )
    }
    await expect(mixed.getByRole('button', { name: /移除/ })).toHaveCount(0)
    await page.goto(
      new URL('/confirmation-example.html?showroom&atomic-instance&template=messages', fixture.url)
        .href
    )
    for (const name of ['常规消息', '编辑文字消息'])
      await expect(page.getByRole('tab', { name, exact: true })).toHaveCount(1)
    await expect(page.getByRole('tab', { name: '常规消息', exact: true })).toHaveAttribute(
      'aria-selected',
      'true'
    )
    await expect(page.getByRole('tab', { name: '历史与末条回复', exact: true })).toHaveCount(0)
    const [longMessage, shortMessage] = await Promise.all([
      page.locator('[data-example-id="long"]').boundingBox(),
      page.locator('[data-example-id="short"]').boundingBox(),
    ])
    assert.ok(longMessage && shortMessage && longMessage.y >= shortMessage.y + shortMessage.height)
    assert.equal(longMessage.width, shortMessage.width)
    const [categories, reset] = await Promise.all([
      page.getByRole('tablist', { name: '示例分类', exact: true }).boundingBox(),
      page.getByRole('button', { name: '重置', exact: true }).boundingBox(),
    ])
    assert.ok(categories && reset && reset.y < categories.y)
    await page.getByRole('tab', { name: '编辑文字消息', exact: true }).click()
    await expect(page.getByTestId('message-revision-editor')).toBeVisible()
    await expect(page.getByTestId('component-example-card')).toHaveCount(1)
    await page.goto(
      new URL('/confirmation-example.html?showroom&atomic-instance&template=text', fixture.url).href
    )
    await page.getByTestId('user-bubble').hover()
    await page.getByRole('button', { name: '编辑', exact: true }).click()
    const editor = page.getByTestId('message-revision-editor')
    await expect(editor).toBeVisible()
    const input = editor.getByRole('textbox')
    const original = await input.inputValue()
    assert.ok(original.length > 100)
    const paragraphs = original.split('\n\n')
    assert.equal(new Set(paragraphs).size, paragraphs.length)
    await input.fill('Cancelled change')
    await editor.getByRole('button', { name: '取消', exact: true }).click()
    await page.getByTestId('user-bubble').hover()
    await page.getByRole('button', { name: '编辑', exact: true }).click()
    await expect(editor.getByRole('textbox')).toHaveValue(original)
    await editor.getByRole('textbox').fill('Updated message for the preview')
    await editor.getByRole('textbox').press('Control+Enter')
    await expect(editor).toHaveCount(0)
    await expect(page.getByTestId('user-message-text').first()).toContainText(
      'Updated message for the preview'
    )
  }
)

test(
  'artifact, citation and clarification templates expose real categories and configured states',
  { timeout: 120_000 },
  async (context) => {
    const fixture = await renderFixture(ROOT, {
      launch: () => chromium.launch({ headless: true, channel: process.env.PLAYWRIGHT_CHANNEL }),
      create: (config) => createServer({ ...config, plugins: [...(config.plugins ?? []), plugin] }),
    })
    context.after(() => fixture.close())
    const page = await fixture.page(context)
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    const visit = async (template: string) =>
      page.goto(
        new URL(
          '/confirmation-example.html?showroom&atomic-instance&template=' + template,
          fixture.url
        ).href
      )
    await visit('artifacts')
    await expect(page.getByRole('tab', { name: '文件类型', exact: true })).toBeVisible()
    for (const id of ['md', 'folder', 'ppt', 'image', 'pdf', 'csv'])
      await expect(page.locator(`[data-example-id="${id}"]`)).toHaveCount(1)
    await expect(
      page.locator('[data-example-id="mixed"] [data-testid="artifact-image-group"]')
    ).toHaveCount(1)
    await page.getByRole('tab', { name: '文件数量', exact: true }).click()
    await expect(
      page.locator('[data-example-id="group"] [data-testid="artifact-group"]')
    ).toBeVisible()
    await expect(
      page.locator('[data-example-id="images"] [data-testid="artifact-image-group"]')
    ).toBeVisible()
    const scrolling = page.locator(
      '[data-example-id="scroll"] [data-slot="conversation-images-viewport"]'
    )
    await expect
      .poll(() => scrolling.evaluate((element) => element.scrollWidth > element.clientWidth))
      .toBe(true)
    await scrolling.hover()
    await page.mouse.wheel(600, 0)
    await expect.poll(() => scrolling.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0)
    const urls = await scrolling
      .locator('img')
      .evaluateAll((images) => images.map((image) => image.getAttribute('src')))
    assert.equal(new Set(urls).size, 4)
    await visit('sources')
    await expect(page.locator('[data-example-id="paper"]')).toBeVisible()
    await expect(page.locator('[data-example-id="file"]')).toBeVisible()
    await expect(page.locator('[data-example-id="mixed"]')).toContainText('结构预测方案')
    await visit('markers')
    for (const id of ['web', 'paper', 'file', 'group'])
      await expect(page.locator(`[data-example-id="${id}"]`)).toHaveCount(1)
    await expect(page.locator('[data-example-id="inline"]')).toContainText('实验记录')
    await visit('clarification')
    for (const id of ['single', 'multiple', 'text'])
      await expect(page.locator(`[data-example-id="${id}"]`)).toHaveCount(1)
    await expect(page.locator('[data-example-id="text"] textarea').first()).toBeVisible()
    await page
      .getByRole('tablist', { name: '示例状态', exact: true })
      .getByRole('tab', { name: '提交中', exact: true })
      .click()
    await expect(
      page.locator('[data-example-id="single"] [data-hil-state="submitting"]')
    ).toBeVisible()
    await page
      .locator('[data-example-id="single"]')
      .getByRole('tab', { name: '查看代码', exact: true })
      .click()
    await expect(
      page.locator('[data-example-id="single"] [data-testid="scene-code"]')
    ).toContainText('questionKind="single"')
    await page.getByRole('button', { name: '重置', exact: true }).click()
    await expect(
      page.locator('[data-example-id="single"] [data-testid="scene-code"]')
    ).toContainText('initialState="pending"')
    await expect(
      page.locator('[data-example-id="clarification-flow"] [data-hil-state="pending"]')
    ).toBeVisible()
    const flow = page.locator('[data-example-id="clarification-flow"]')
    await flow.getByTestId('hil-question-option-0-0').click()
    await flow.getByTestId('hil-question-next').click()
    await flow.getByTestId('hil-question-option-1-0').click()
    await flow.getByTestId('hil-question-option-1-1').click()
    await flow.getByTestId('hil-question-next').click()
    await flow.getByRole('textbox').fill('限单卡 24 GB 显存；固定家族划分并保留失败案例。')
    await flow.getByTestId('hil-question-confirm').click()
    await expect(flow.getByTestId('hil-card')).toHaveCount(0)
    await expect(flow.getByTestId('conversation-preview')).toContainText('24 GB')
    assert.deepEqual(errors, [])
  }
)

test(
  'confirmation categories preserve read-only states and the literature decision flow',
  { timeout: 90_000 },
  async (context) => {
    const fixture = await renderFixture(ROOT, {
      launch: () => chromium.launch({ headless: true, channel: process.env.PLAYWRIGHT_CHANNEL }),
      create: (config) => createServer({ ...config, plugins: [...(config.plugins ?? []), plugin] }),
    })
    context.after(() => fixture.close())
    const page = await fixture.page(context)
    await page.goto(new URL('/confirmation-example.html', fixture.url).href)
    await page.getByRole('tab', { name: '带勾选功能', exact: true }).click()
    const normal = page.locator('[data-example-id="normal"]')
    await expect(normal.getByRole('checkbox')).toHaveCount(3)
    for (const checkbox of await normal.getByRole('checkbox').all()) await checkbox.click()
    await expect(normal.getByRole('button', { name: '允许一次', exact: true })).toBeDisabled()
    await page.getByRole('tab', { name: '状态', exact: true }).click()
    for (const id of ['confirmed', 'expired'])
      await expect(
        page
          .locator(`[data-example-id="${id}"]`)
          .getByRole('button', { name: '允许一次', exact: true })
      ).toHaveCount(0)
    await expect(page.locator('[data-example-id="expired"] [role="status"]')).toHaveText('已过期')
    const flow = page.getByTestId('literature-authorization-flow')
    await flow.getByRole('button', { name: '确认授权', exact: true }).click()
    await expect(flow.getByRole('status')).toContainText('3 篇文献')
    await page.getByRole('button', { name: '重置', exact: true }).click()
    await flow.getByRole('button', { name: '拒绝', exact: true }).click()
    await expect(flow.getByRole('status')).toContainText('已拒绝')
    await page.goto(new URL('/confirmation-example.html?showroom', fixture.url).href)
    await page.getByRole('tab', { name: '状态', exact: true }).click()
    const [heading, reset] = await Promise.all([
      page.getByRole('heading', { name: '使用示例', exact: true }).boundingBox(),
      page.getByRole('button', { name: '重置', exact: true }).boundingBox(),
    ])
    assert.ok(
      heading && reset && Math.abs(heading.y + heading.height / 2 - reset.y - reset.height / 2) < 1
    )
  }
)

test(
  'all component directories use 180px menus and edge-aligned independent scrollbars',
  { timeout: 120_000 },
  async (context) => {
    const fixture = await renderFixture(ROOT, {
      launch: () => chromium.launch({ headless: true, channel: process.env.PLAYWRIGHT_CHANNEL }),
      create: (config) => createServer({ ...config, plugins: [...(config.plugins ?? []), plugin] }),
    })
    context.after(() => fixture.close())
    const page = await fixture.page(context)
    await page.setViewportSize({ width: 1200, height: 480 })
    for (const [category, scene] of [
      ['conversation', 'components-states'],
      ['atomic', 'components-atomic'],
      ['business', 'components-business'],
    ]) {
      await page.goto(
        new URL(
          '/confirmation-example.html?showroom&atomic-instance&template=shell&category=' +
            category +
            '&scene=' +
            scene,
          fixture.url
        ).href
      )
      for (const width of [1200, 720]) {
        await page.setViewportSize({ width, height: 480 })
        const menu = page.getByTestId('component-menu-scroll')
        const content = page.getByTestId('component-page-scroll')
        const aside = page.getByRole('complementary', { name: '组件菜单', exact: true })
        await expect(aside).toHaveCSS('width', '180px')
        const [menuBox, asideBox, contentBox] = await Promise.all([
          menu.boundingBox(),
          aside.boundingBox(),
          content.boundingBox(),
        ])
        assert.ok(menuBox && asideBox && contentBox)
        assert.ok(Math.abs(menuBox.x + menuBox.width - asideBox.x - asideBox.width) <= 1)
        assert.ok(Math.abs(contentBox.x + contentBox.width - width) <= 1)
        for (const root of [menu, content]) {
          const bar = root.getByRole('scrollbar')
          await expect(bar).toHaveCount(1)
          const [rootBox, barBox] = await Promise.all([root.boundingBox(), bar.boundingBox()])
          assert.ok(
            rootBox && barBox && Math.abs(rootBox.x + rootBox.width - barBox.x - barBox.width) <= 1
          )
        }
        const menuViewport = page.getByTestId('component-menu-viewport')
        const search = aside.getByRole('searchbox')
        await expect(menuViewport.getByRole('searchbox')).toHaveCount(0)
        const searchBefore = await search.boundingBox()
        await menuViewport.hover()
        await page.mouse.wheel(0, 500)
        await expect
          .poll(() => menuViewport.evaluate((element) => element.scrollTop))
          .toBeGreaterThan(0)
        assert.deepEqual(await search.boundingBox(), searchBefore)
        const count = await menu.getByRole('button').count()
        await search.fill('no-matching-component')
        await expect(menu.getByRole('button')).toHaveCount(0)
        await search.fill('')
        await expect(menu.getByRole('button')).toHaveCount(count)
        const contentViewport = page.getByTestId('component-page-viewport')
        await contentViewport.hover()
        await page.mouse.wheel(0, 500)
        await expect
          .poll(() => contentViewport.evaluate((element) => element.scrollTop))
          .toBeGreaterThan(0)
        assert.equal(
          await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
          true
        )
      }
    }
  }
)

test(
  'card boundaries remain visible in explicit and system dark themes',
  { timeout: 90_000 },
  async (context) => {
    const fixture = await renderFixture(ROOT, {
      launch: () => chromium.launch({ headless: true, channel: process.env.PLAYWRIGHT_CHANNEL }),
      create: (config) => createServer({ ...config, plugins: [...(config.plugins ?? []), plugin] }),
    })
    context.after(() => fixture.close())
    const page = await fixture.page(context)
    await page.goto(
      new URL('/confirmation-example.html?showroom&atomic-instance&template=artifacts', fixture.url)
        .href
    )
    for (const theme of ['light', 'dark', 'system'] as const) {
      await page.emulateMedia({ colorScheme: theme === 'light' ? 'light' : 'dark' })
      await page.evaluate(
        (value) =>
          value === 'system'
            ? document.documentElement.removeAttribute('data-theme')
            : document.documentElement.setAttribute('data-theme', value),
        theme
      )
      for (const selector of [
        '[data-testid="component-example-card"]',
        '[data-artifact-receipt]',
      ]) {
        const colors = await page
          .locator(selector)
          .first()
          .evaluate((element) => {
            const style = getComputedStyle(element)
            return {
              border: style.borderTopColor,
              background: style.backgroundColor,
              width: style.borderTopWidth,
              kind: style.borderTopStyle,
            }
          })
        assert.equal(colors.width, '1px')
        assert.equal(colors.kind, 'solid')
        assert.notEqual(colors.border, colors.background)
        assert.equal(colors.border, theme === 'light' ? 'rgb(232, 232, 232)' : 'rgb(70, 70, 70)')
      }
      const tabs = await page
        .getByRole('tablist', { name: '示例分类', exact: true })
        .evaluate((element) => getComputedStyle(element).borderBottomColor)
      assert.notEqual(tabs, theme === 'light' ? 'rgb(255, 255, 255)' : 'rgb(48, 48, 48)')
    }
    await page.goto(new URL('/confirmation-example.html?showroom&card-theme', fixture.url).href)
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'))
    for (const variant of ['flat', 'elevated'])
      await expect(page.getByTestId('theme-' + variant)).toHaveCSS(
        'border-top-color',
        'rgba(0, 0, 0, 0)'
      )
  }
)

test(
  'two-column example cards stretch their preview canvases to the same row height',
  { timeout: 90_000 },
  async (context) => {
    const fixture = await renderFixture(ROOT, {
      launch: () => chromium.launch({ headless: true, channel: process.env.PLAYWRIGHT_CHANNEL }),
      create: (config) => createServer({ ...config, plugins: [...(config.plugins ?? []), plugin] }),
    })
    context.after(() => fixture.close())
    const page = await fixture.page(context)
    await page.setViewportSize({ width: 1040, height: 840 })
    await page.goto(new URL('/confirmation-example.html?showroom&unequal', fixture.url).href)
    const cards = page.getByTestId('component-example-card')
    await expect(cards).toHaveCount(2)
    const originalHeight = (await cards.first().boundingBox())!.height
    for (const mode of ['preview', 'code']) {
      if (mode === 'code')
        await cards.first().getByRole('tab', { name: '查看代码', exact: true }).click()
      const [first, second] = await Promise.all([
        cards.first().boundingBox(),
        cards.last().boundingBox(),
      ])
      assert.ok(first && second && first.x < second.x)
      assert.equal(first.y, second.y)
      assert.equal(first.height, second.height)
      assert.equal(first.height, originalHeight)
      if (mode === 'code')
        assert.equal(
          await cards
            .first()
            .getByTestId('scene-code')
            .evaluate((element) => element.scrollHeight > element.clientHeight),
          true
        )
      const canvases = page.getByTestId('example-stage')
      const [left, right] = await Promise.all([
        canvases.first().boundingBox(),
        canvases.last().boundingBox(),
      ])
      assert.ok(left && right)
      assert.equal(left.y + left.height, right.y + right.height)
    }
    await page.setViewportSize({ width: 360, height: 840 })
    const [top, bottom] = await Promise.all([
      cards.first().boundingBox(),
      cards.last().boundingBox(),
    ])
    assert.ok(top && bottom && top.y < bottom.y)
    assert.equal(top.x, bottom.x)
    assert.ok(top.x + top.width <= 360)
  }
)

test(
  'copied atomic instances retain real controlled interactions without the workbench shell',
  { timeout: 90_000 },
  async (context) => {
    const fixture = await renderFixture(ROOT, {
      launch: () => chromium.launch({ headless: true, channel: process.env.PLAYWRIGHT_CHANNEL }),
      create: (config) => createServer({ ...config, plugins: [...(config.plugins ?? []), plugin] }),
    })
    context.after(() => fixture.close())
    const page = await fixture.page(context)
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.goto(
      new URL('/confirmation-example.html?showroom&atomic-instance', fixture.url).href
    )
    const trigger = page.getByRole('button', { name: '展开查看详细信息', exact: true })
    await expect(trigger).toBeVisible({ timeout: 30_000 })
    await expect(page.getByTestId('component-detail')).toHaveCount(0)
    await expect(page.getByTestId('component-example-card')).toHaveCount(0)
    await expect(page.getByText('这是可折叠的内容区域。', { exact: true })).toBeHidden()
    await trigger.click()
    await expect(page.getByText('这是可折叠的内容区域。', { exact: true })).toBeVisible()
    await trigger.click()
    await expect(page.getByText('这是可折叠的内容区域。', { exact: true })).toBeHidden()
    await page.goto(
      new URL('/confirmation-example.html?showroom&atomic-instance&instance=dialog:0', fixture.url)
        .href
    )
    await expect(page.getByRole('dialog')).toBeVisible()
    await expect(page.getByTestId('component-example-card')).toHaveCount(0)
    await page.goto(
      new URL('/confirmation-example.html?showroom&atomic-instance&toggle-examples', fixture.url)
        .href
    )
    const cards = page.getByTestId('component-example-card')
    await expect(cards).toHaveCount(4)
    await page
      .getByRole('tablist', { name: '尺寸', exact: true })
      .getByRole('tab', { name: '小尺寸', exact: true })
      .click()
    await page.getByRole('combobox', { name: '状态', exact: true }).click()
    await page.getByRole('option', { name: '禁用', exact: true }).click()
    await expect(
      cards.first().getByRole('button', { name: '切换斜体', exact: true })
    ).toBeDisabled()
    await cards.first().getByRole('tab', { name: '查看代码', exact: true }).click()
    await expect(cards.first().getByTestId('scene-code')).toContainText('size="sm"')
    await expect(cards.first().getByTestId('scene-code')).toContainText('state="disabled"')
    await page.getByRole('button', { name: '重置', exact: true }).click()
    await expect(cards.first().getByTestId('scene-code')).toContainText('state="normal"')
    for (const name of ['Button', 'Input', 'SelectItem']) {
      await page.goto(
        new URL('/confirmation-example.html?showroom&atomic-instance&upstream=' + name, fixture.url)
          .href
      )
      await expect(
        page.locator('[data-upstream-preview][data-component="' + name + '"]')
      ).toBeVisible()
      await expect(page.getByText('未建设', { exact: true })).toHaveCount(0)
    }
    await page.goto(
      new URL(
        '/confirmation-example.html?showroom&atomic-instance&upstream=Button&scenes',
        fixture.url
      ).href
    )
    await expect(cards).toHaveCount(1)
    await expect(page.getByRole('button', { name: '编辑 JSON', exact: true })).toBeVisible()
    await cards.first().getByRole('tab', { name: '查看代码', exact: true }).click()
    await expect(cards.first().getByTestId('scene-code')).toContainText(
      'OpenUIPreview name="Button"'
    )
    assert.deepEqual(errors, [])
  }
)

test(
  'processing state controls update the actual plan preview and copied configuration',
  { timeout: 90_000 },
  async (context) => {
    const fixture = await renderFixture(ROOT, {
      launch: () => chromium.launch({ headless: true, channel: process.env.PLAYWRIGHT_CHANNEL }),
      create: (config) => createServer({ ...config, plugins: [...(config.plugins ?? []), plugin] }),
    })
    context.after(() => fixture.close())
    const page = await fixture.page(context)
    await page.goto(
      new URL('/confirmation-example.html?showroom&atomic-instance&processing', fixture.url).href
    )
    const card = page.getByTestId('component-example-card')
    const preview = card.getByTestId('conversation-preview')
    await expect(preview).toBeVisible({ timeout: 30_000 })
    await expect(preview.getByRole('button', { name: '已完成 执行步骤', exact: true })).toBeHidden()
    await page
      .getByRole('tablist', { name: '状态', exact: true })
      .getByRole('tab', { name: '已完成', exact: true })
      .click()
    await expect(
      preview.getByRole('button', { name: '已完成 执行步骤', exact: true })
    ).toBeVisible()
    await card.getByRole('tab', { name: '查看代码', exact: true }).click()
    await expect(card.getByTestId('scene-code')).toContainText('initialState="completed"')
    await page.getByRole('button', { name: '重置', exact: true }).click()
    await expect(card.getByTestId('scene-code')).toContainText('initialState="running"')
    await card.getByRole('tab', { name: '组件预览', exact: true }).click()
    await expect(preview.getByRole('button', { name: '已完成 执行步骤', exact: true })).toBeHidden()
  }
)

test(
  'field examples share real size and state controls without removing supported forms',
  { timeout: 90_000 },
  async (context) => {
    const fixture = await renderFixture(ROOT, {
      launch: () => chromium.launch({ headless: true, channel: process.env.PLAYWRIGHT_CHANNEL }),
      create: (config) => createServer({ ...config, plugins: [...(config.plugins ?? []), plugin] }),
    })
    context.after(() => fixture.close())
    const page = await fixture.page(context)
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    for (const [kind, count] of Object.entries({
      input: 5,
      textarea: 3,
      select: 4,
      checkbox: 2,
      radio: 3,
      switch: 3,
      slider: 3,
      loading: 4,
      'input-otp': 3,
    })) {
      await page.goto(
        new URL('/confirmation-example.html?showroom&layout&fields&kind=' + kind, fixture.url).href
      )
      const cards = page.getByTestId('component-example-card')
      await expect(cards).toHaveCount(count)
      if (kind === 'loading') continue
      const state = page.getByRole('combobox', { name: '状态', exact: true })
      await state.click()
      await page.getByRole('option', { name: '禁用', exact: true }).click()
      const first = cards.first()
      const controls = first
        .getByTestId('example-preview')
        .locator(
          'input, textarea, select, button[role="radio"], button[role="checkbox"], button[role="switch"], button[role="combobox"]'
        )
      await expect(controls.first()).toBeDisabled()
      await first.getByRole('tab', { name: '查看代码', exact: true }).click()
      await expect(first.getByTestId('scene-code')).toContainText('state="disabled"')
      await expect(first.getByTestId('scene-code')).toContainText('kind="' + kind + '"')
      await page.getByRole('button', { name: '重置', exact: true }).click()
      await expect(first.getByTestId('scene-code')).toContainText('state="normal"')
    }
    assert.deepEqual(errors, [])
  }
)

test(
  'example cards align headings, preserve descriptions and copy the selected configuration',
  { timeout: 90_000 },
  async (context) => {
    const fixture = await renderFixture(ROOT, {
      launch: () => chromium.launch({ headless: true, channel: process.env.PLAYWRIGHT_CHANNEL }),
      create: (config) => createServer({ ...config, plugins: [...(config.plugins ?? []), plugin] }),
    })
    context.after(() => fixture.close())
    const page = await fixture.page(context)
    await page.setViewportSize({ width: 1040, height: 840 })
    await page.goto(new URL('/confirmation-example.html?showroom&layout', fixture.url).href)
    const cards = page.getByTestId('component-example-card')
    await expect(cards).toHaveCount(11)
    const card = page.locator('[data-example-id="primary"]')
    const heading = card.getByRole('heading')
    const tabs = card.getByRole('tablist')
    assert.equal((await tabs.boundingBox())?.height, 28)
    const description = card.locator('p').first()
    const descriptionText = description.locator('[data-slot="ellipsis-text"]')
    await expect(descriptionText).toHaveCSS('white-space', 'nowrap')
    await page.setViewportSize({ width: 640, height: 840 })
    await expect(descriptionText).toHaveAttribute('data-overflowing', 'true')
    await descriptionText.hover()
    await expect(page.getByRole('tooltip')).toHaveText(await descriptionText.innerText())
    await page.setViewportSize({ width: 1040, height: 840 })
    const bounds = await Promise.all([
      heading.boundingBox(),
      tabs.boundingBox(),
      description.boundingBox(),
    ])
    assert.ok(bounds.every(Boolean))
    const [titleBounds, tabsBounds, descriptionBounds] = bounds as {
      x: number
      y: number
      width: number
      height: number
    }[]
    assert.ok(
      Math.abs(titleBounds.y + titleBounds.height / 2 - tabsBounds.y - tabsBounds.height / 2) < 1
    )
    assert.ok(descriptionBounds.y >= tabsBounds.y + tabsBounds.height)
    assert.ok(descriptionBounds.x + descriptionBounds.width >= tabsBounds.x + tabsBounds.width - 1)
    const dimensions = page.getByRole('tablist', { name: '尺寸', exact: true })
    const state = page.getByRole('combobox', { name: '状态', exact: true })
    const reset = page.getByRole('button', { name: '重置', exact: true })
    for (const control of [dimensions, state, reset])
      assert.equal((await control.boundingBox())?.height, 28)
    await dimensions.getByRole('tab', { name: '小号 · 28', exact: true }).click()
    await state.click()
    await page.getByRole('option', { name: '禁用', exact: true }).click()
    await expect(card.getByRole('button', { name: '保存修改', exact: true })).toBeDisabled()
    await card.getByRole('tab', { name: '查看代码', exact: true }).click()
    const code = card.getByTestId('scene-code')
    await expect(code).toContainText('size="sm"')
    await expect(code).toContainText('state="disabled"')
    const copy = card.getByRole('button', { name: '复制代码', exact: true })
    await copy.hover()
    await expect(page.getByRole('tooltip', { name: '复制代码', exact: true })).toBeVisible()
    await copy.click()
    assert.equal(
      await page.evaluate(() => (window as unknown as { copiedCode: string }).copiedCode),
      await code.innerText()
    )
    await reset.click()
    await expect(code).toContainText('size="standard"')
    await expect(code).toContainText('state="normal"')
    await page.getByRole('tab', { name: '内容构成', exact: true }).click()
    await expect(cards).toHaveCount(7)
    await expect(page.getByTestId('button-sample')).toHaveCount(3)
    await expect(page.locator('[data-example-id="text"]')).toContainText('纯文本')
    await expect(page.locator('[data-example-id="iconText"]')).toContainText('文本＋图标')
    const navigation = page.locator('[data-example-id="navigation"]')
    await expect(navigation.getByRole('button')).toHaveCount(1)
    await expect(navigation.locator('[data-slot="navigation-label"]')).toBeVisible()
    for (const id of ['icon', 'multiline', 'dropzone'])
      await expect(page.locator('[data-example-id="' + id + '"]')).toHaveCount(0)
  }
)

test(
  'file approval and recovery use custom confirmation without changing decisions',
  { timeout: 90_000 },
  async (context) => {
    process.env.CONFIRMATION_BUSINESS_FIXTURE = '1'
    context.after(() => {
      delete process.env.CONFIRMATION_BUSINESS_FIXTURE
    })
    const fixture = await renderFixture(ROOT, {
      launch: () => chromium.launch({ headless: true, channel: process.env.PLAYWRIGHT_CHANNEL }),
      create: (config) => createServer({ ...config, plugins: [...(config.plugins ?? []), plugin] }),
    })
    context.after(() => fixture.close())
    const page = await fixture.page(context)
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    for (const scenario of ['file', 'read', 'write', 'command', 'permission', 'destructive']) {
      await page.goto(new URL('/confirmation-example.html?case=' + scenario, fixture.url).href)
      const card = page.getByTestId('hil-card')
      const confirmation = card.getByRole('group').first()
      await expect(confirmation).toBeVisible()
      if (scenario === 'file') {
        await expect(confirmation).toHaveAttribute('aria-label', '请求文件访问权限')
        await expect(confirmation).toContainText('路径')
        await expect(confirmation).toContainText('创建并写入文件')
        await expect(confirmation).toContainText('仅本次文件变更、仅上述路径')
        await expect(
          confirmation.getByRole('button', { name: '允许本次访问', exact: true })
        ).toBeVisible()
        await page.setViewportSize({ width: 480, height: 720 })
        assert.equal(
          await confirmation.evaluate((element) => element.scrollWidth <= element.clientWidth),
          true
        )
        const detail = confirmation.locator('dd').first()
        assert.equal(
          await detail.evaluate((element) => element.scrollWidth <= element.clientWidth),
          true
        )
        await confirmation.getByRole('button', { name: '允许本次访问', exact: true }).click()
        await expect
          .poll(() =>
            page.evaluate(() => (window as unknown as { responses: unknown[] }).responses)
          )
          .toEqual([{ option_id: 'accept' }])
        await expect(card.getByTestId('hil-submit-error')).toBeVisible()
        await expect(
          confirmation.getByRole('button', { name: '允许本次访问', exact: true })
        ).toBeEnabled()
        await card.focus()
        await page.keyboard.press('Escape')
        await expect
          .poll(() =>
            page.evaluate(() => (window as unknown as { responses: unknown[] }).responses)
          )
          .toEqual([{ option_id: 'accept' }, { option_id: 'decline' }])
      } else if (scenario === 'permission' || scenario === 'destructive') {
        await expect(confirmation.locator('.lucide-triangle-alert')).toHaveCount(
          scenario === 'destructive' ? 1 : 0
        )
        await expect(confirmation.locator('kbd')).toHaveCount(0)
        await confirmation.locator('[data-hil-decision="allow-once"]').click()
        await expect(card.getByTestId('hil-submit-error')).toBeVisible()
        await expect(confirmation.locator('[data-hil-decision="deny"]')).toBeEnabled()
        await confirmation.locator('[data-hil-decision="deny"]').click()
        await expect
          .poll(() =>
            page.evaluate(() => (window as unknown as { responses: unknown[] }).responses)
          )
          .toEqual([{ option_id: 'accept' }, { option_id: 'decline' }])
      } else if (scenario === 'command') {
        await expect(confirmation).toHaveAccessibleName(componentsZh.stream.hil.access.commandTitle)
        await expect(confirmation).not.toContainText('仅本次文件变更')
        await expect(confirmation).toContainText(componentsZh.stream.hil.access.commandScope)
        await expect(confirmation.getByTestId('hil-command-details')).toHaveText(
          'echo text > /outside.md'
        )
        await expect(confirmation.locator('dd')).toHaveCount(3)
      } else {
        const primary = confirmation.getByTestId('hil-question-option-0-0')
        if (scenario === 'write') {
          await expect(primary).toHaveText('去授权')
          await primary.click()
          await expect
            .poll(() =>
              page.evaluate(() => (window as unknown as { settingsOpened: number }).settingsOpened)
            )
            .toBe(1)
          assert.deepEqual(
            await page.evaluate(() => (window as unknown as { responses: unknown[] }).responses),
            []
          )
        }
        await expect(primary).toHaveText('重试')
        await primary.click()
        await expect
          .poll(() =>
            page.evaluate(() => (window as unknown as { responses: unknown[] }).responses)
          )
          .toEqual([{ answers: { 'file-recovery:fixture': 'retry_file' } }])
        await expect(card.getByTestId('hil-submit-error')).toBeVisible()
        await expect(primary).toBeEnabled()
        await confirmation.getByTestId('hil-question-option-0-1').click()
        await expect
          .poll(() =>
            page.evaluate(() => (window as unknown as { responses: unknown[] }).responses.length)
          )
          .toBe(2)
        const responses = await page.evaluate(
          () => (window as unknown as { responses: unknown[] }).responses
        )
        assert.deepEqual(responses[1], {
          answers: { 'file-recovery:fixture': scenario === 'read' ? 'remove_file' : 'cancel_save' },
        })
      }
    }
    assert.deepEqual(errors, [])
  }
)

test(
  'authorization selection scrolls papers without moving select all',
  { timeout: 60_000 },
  async (context) => {
    const fixture = await renderFixture(ROOT, {
      launch: () => chromium.launch({ headless: true, channel: process.env.PLAYWRIGHT_CHANNEL }),
      create: (config) => createServer({ ...config, plugins: [...(config.plugins ?? []), plugin] }),
    })
    context.after(() => fixture.close())
    const page = await fixture.page(context)
    await page.goto(new URL('/confirmation-example.html?long-selection', fixture.url).href)
    const viewport = page.getByTestId('hil-question-scroll-area')
    const selectAll = page.getByTestId('hil-subset-all-0')
    await expect(selectAll).toBeVisible()
    assert.equal(await viewport.getByTestId('hil-subset-all-0').count(), 0)
    const before = await selectAll.boundingBox()
    await viewport.hover()
    await page.mouse.wheel(0, 1000)
    await expect.poll(() => viewport.evaluate((element) => element.scrollTop)).toBeGreaterThan(0)
    assert.deepEqual(await selectAll.boundingBox(), before)
    await selectAll.click()
    await expect(page.getByRole('button', { name: '确认授权', exact: true })).toBeDisabled()
    await selectAll.click()
    await expect(page.getByTestId('hil-subset-paper-0-29')).toBeChecked()
  }
)

test(
  'confirmation detail preserves its basic preview and independently documents every variant',
  { timeout: 90_000 },
  async (context) => {
    const fixture = await renderFixture(ROOT, {
      create: (config) => createServer({ ...config, plugins: [...(config.plugins ?? []), plugin] }),
      launch: () => chromium.launch({ headless: true, channel: process.env.PLAYWRIGHT_CHANNEL }),
    })
    context.after(() => fixture.close())
    const page = await fixture.page(context)
    await page.setViewportSize({ width: 1040, height: 840 })
    await page.goto(new URL('/confirmation-example.html?showroom', fixture.url).href)
    const categories = page.getByRole('tablist', { name: '示例分类', exact: true })
    await expect(categories.getByRole('tab')).toHaveCount(1)
    await expect(categories.getByRole('tab')).toHaveText('表现形式')
    await expect(categories.getByRole('tab')).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByTestId('basic-sample')).toBeVisible()
    const basic = await page.getByTestId('component-basic-preview').boundingBox()
    const content = await page.getByTestId('basic-sample').boundingBox()
    assert.ok(basic && content && content.width > basic.width * 0.75)
    const title = await page.getByRole('heading', { level: 1 }).boundingBox()
    assert.ok(title && basic.x > title.x + title.width)
    assert.equal(basic.y, title.y)
    await expect(page.getByTestId('basic-reference')).toHaveCount(0)
    await expect(page.getByTestId('usage-reference')).toHaveCount(0)
    await expect(page.getByTestId('component-copy-code')).toHaveCount(5)
    const usageHeading = page.getByRole('heading', { name: '使用示例', exact: true })
    const reset = page.getByRole('button', { name: '重置', exact: true })
    const [usageBounds, resetBounds] = await Promise.all([
      usageHeading.boundingBox(),
      reset.boundingBox(),
    ])
    assert.ok(usageBounds && resetBounds)
    assert.ok(resetBounds.y > usageBounds.y + usageBounds.height)
    await expect(page.getByTestId('component-example-card')).toHaveCount(4)
    const normal = page.locator('[data-example-id="normal"]')
    await normal.getByRole('tab', { name: '查看代码', exact: true }).click()
    await expect(normal.getByTestId('scene-code')).toContainText('ConfirmationSample')
    await expect(page.getByTestId('basic-sample')).toBeVisible()
    await normal.getByRole('tab', { name: '组件预览', exact: true }).click()
    await expect(normal.getByRole('group', { name: '请求权限', exact: true })).toBeVisible()
    for (const card of await page.getByTestId('component-example-card').all()) {
      assert.equal(
        await card.evaluate((element) => element.scrollWidth <= element.clientWidth),
        true
      )
    }
    await page.goto(new URL('/confirmation-example.html?showroom&classified', fixture.url).href)
    const category = await page
      .getByRole('tablist', { name: '示例分类', exact: true })
      .boundingBox()
    const categoryReset = await page
      .getByRole('button', { name: '重置', exact: true })
      .boundingBox()
    assert.ok(category && categoryReset && categoryReset.y >= category.y + category.height)
    await page.goto(new URL('/confirmation-example.html?showroom&configured', fixture.url).href)
    await expect(
      page
        .getByTestId('component-example-controls')
        .getByRole('button', { name: '重置', exact: true })
    ).toBeVisible()
    const configuredHeading = await page
      .getByRole('heading', { name: '使用示例', exact: true })
      .boundingBox()
    const configuredReset = await page
      .getByRole('button', { name: '重置', exact: true })
      .boundingBox()
    assert.ok(
      configuredHeading &&
        configuredReset &&
        configuredReset.y > configuredHeading.y + configuredHeading.height
    )
  }
)

test(
  'confirmation variants keep selection, independent decisions and reset interactions',
  { timeout: 90_000 },
  async (context) => {
    const fixture = await renderFixture(ROOT, {
      create: (config) => createServer({ ...config, plugins: [...(config.plugins ?? []), plugin] }),
      launch: () => chromium.launch({ headless: true, channel: process.env.PLAYWRIGHT_CHANNEL }),
    })
    context.after(() => fixture.close())
    const page = await fixture.page(context)
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.goto(new URL('/confirmation-example.html', fixture.url).href)
    const selection = page.locator('[data-example-id="selection"]')
    const toggle = selection.getByTestId('hil-question-toggle')
    await expect(toggle).toHaveAttribute('aria-expanded', 'true')
    await expect(selection.getByRole('checkbox')).toHaveCount(4)
    await toggle.focus()
    await page.keyboard.press('Enter')
    await toggle.click()
    await selection.getByTestId('hil-subset-all-0').click()
    await expect(selection.getByRole('button', { name: '确认授权', exact: true })).toBeDisabled()
    await expect(selection.getByRole('button', { name: '拒绝', exact: true })).toBeEnabled()
    await selection.getByTestId('hil-subset-paper-0-paper-a').click()
    await toggle.click()
    await toggle.click()
    await expect(selection.getByTestId('hil-subset-paper-0-paper-a')).toBeChecked()
    await expect(page.locator('[data-example-id="high"] svg.lucide-triangle-alert')).toBeVisible()
    const custom = page.locator('[data-example-id="custom"]')
    await expect(
      custom.getByText('~/Documents/组会材料/研究简报.md', { exact: true })
    ).toBeVisible()
    await custom.getByRole('button', { name: '允许本次访问', exact: true }).click()
    await expect(custom.getByRole('group', { name: '请求文件访问权限', exact: true })).toHaveCount(
      0
    )
    await expect(selection.getByTestId('hil-subset-paper-0-paper-a')).toBeChecked()
    await page.getByRole('button', { name: '重置', exact: true }).click()
    await expect(custom.getByRole('group', { name: '请求文件访问权限', exact: true })).toBeVisible()
    await expect(selection.getByTestId('hil-question-toggle')).toHaveAttribute(
      'aria-expanded',
      'true'
    )
    assert.deepEqual(errors, [])
  }
)
