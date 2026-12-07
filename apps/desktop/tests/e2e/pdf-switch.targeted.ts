import { expect, test, type JSHandle, type Page } from '@playwright/test'
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { apiBase, DesktopSession, waitForFinishedTurn } from './fixtures/electron'
import { startWorkbenchModel } from './fixtures/workbench-model'
import { handleFeatureGuide } from './fixtures/onboarding'
import { openProjectMenu, projectOption } from './fixtures/projects'
import { bindRemoteRenderer } from './fixtures/remote'
import { createRuntime } from './fixtures/runtime'

interface Tool { name: string }
interface Context {
  getTools(): Promise<Tool[]>
  executeTool(tool: Tool, input: string): Promise<string>
}

function context(page: Page) {
  return page.evaluateHandle(() => (document as Document & { modelContext: Context }).modelContext)
}

test('switch two bound PDF readers and withdraw their page tools', async ({}, info) => {
  const out = process.env.SCHOLARSEED_EVALUATION_OUTPUT!
  const save = (name: string, value: object) => writeFileSync(join(out, name), JSON.stringify(value))
  const binding = process.env.SCHOLARSEED_TARGETED_CDP
  delete process.env.SCHOLARSEED_TARGETED_CDP
  const remote = binding ? await bindRemoteRenderer(binding) : undefined
  const runtime = createRuntime(info)
  const lifecycle = process.env.SCHOLARSEED_EVALUATION_CONTROLS === '1'
  let beforeInvoke: (() => Promise<void>) | undefined
  const bridgeStep = {
    args: { capability: 'workbench', operation: 'invoke_tool', request: { name: 'go_to_pdf_page', input: { page: 1 } } },
    beforeCall: async () => {
      if (!beforeInvoke) throw Error('Missing reader transition')
      await beforeInvoke()
    },
    expectedResult: 'request_id',
  }
  const switchPrompt = '请将当前 PDF 切换到第一页。'
  const closePrompt = '请再次调用当前 PDF 的翻页工具。'
  const assistant = lifecycle && !remote ? await startWorkbenchModel(runtime, [
    { ...bridgeStep, userPrompt: switchPrompt },
    { ...bridgeStep, userPrompt: closePrompt },
  ]) : undefined
  const desktop = new DesktopSession(runtime, info, { webmcp: true })
  try {
    const page = remote?.page ?? await desktop.launch()
    await handleFeatureGuide(page)
    const skip = page.getByTestId('landing-skip')
    await page.addLocatorHandler(skip, () => skip.click())
    const script = await page.locator('script[type="module"][src]').first().evaluate(node => (node as HTMLScriptElement).src)
    const scriptInfo = remote?.script ?? {
      relativeScript: new URL(script).pathname.slice(1),
      scriptSha256: createHash('sha256').update(await (await page.request.get(script)).body()).digest('hex'),
    }
    save('instance.json', scriptInfo)
    const base = await apiBase(page)
    const name = 'PDF-' + randomUUID().slice(0, 8)
    await page.getByTestId('activity-home').click()
    const back = page.getByRole('button', { name: 'Back to Project Center', exact: true })
    if (await back.isVisible()) await back.click()
    await page.getByTestId('home-project-create-top').click()
    await page.getByTestId('project-create-name').fill(name)
    const committed = page.waitForResponse(async r => r.ok() && r.url().includes('/api/content/operations/') && (await r.json()).result?.name === name)
    await page.getByTestId('project-create').click()
    const { result: project } = await (await committed).json()
    const model = await context(page)
    const tools = () => model.evaluate(async ctx => (await ctx.getTools()).map(tool => tool.name))
    const reader = page.getByTestId('pdf-document').filter({ visible: true })
    const documentIds: Record<string, string> = {}
    const observeBody = async (step: string, key: string, number: number) => {
      const expected = documentIds[key]
      const body = reader.getByTestId('pdf-page-' + number)
      const input = reader.getByTestId('pdf-page-input')
      try {
        await expect(reader).toHaveAttribute('data-ob-document', expected)
        await expect(input).toHaveValue(String(number))
        await expect(body).toBeInViewport()
      } finally {
        const actual = await reader.count() === 1 ? await reader.getAttribute('data-ob-document') : null
        const ratio = await body.count() === 1 ? await body.evaluate(element =>
          new Promise<number>(resolve => {
            const observer = new IntersectionObserver(([entry]) => {
              observer.disconnect()
              resolve(entry.intersectionRatio)
            })
            observer.observe(element)
          })) : null
        const currentPage = await input.count() === 1 ? await input.inputValue() : null
        save(step + '-body.json', { documentId: actual, page: number, currentPage, ratio })
        await page.screenshot({ path: join(out, step + '.png') })
      }
    }
    const ids: Record<string, string> = {}
    let oldTool
    let restoreFrameContext: JSHandle<() => { errors: string[]; connected: number }> | undefined
    for (const [key, source, number, digest] of [
      ['a', 'pdf-multipage/files/multipage.pdf', 8, '255322ad540ce1297af7252a4a807eb8f56c7a847e29347cc76229d4066a672d'],
      ['b', 'evaluation/files/sample.pdf', 2, 'ebcb3b918e0367e4d5715efe7628ff5a9e6701fc89a163776270d49700d74a36'],
    ] as const) {
      const bytes = readFileSync(resolve(__dirname, '../../../../examples/projects', source))
      expect(createHash('sha256').update(bytes).digest('hex')).toBe(digest)
      const target = await page.evaluate(async ({ base, projectId, file, data }) => {
        const form = new FormData()
        form.append('file', new Blob([Uint8Array.from(atob(data), c => c.charCodeAt(0))], { type: 'application/pdf' }), file)
        const query = '?project_id=' + encodeURIComponent(projectId)
        const imported = await fetch(base + '/api/v1/imports/pdf' + query, { method: 'POST', body: form })
        if (!imported.ok) throw Error('PDF import status ' + imported.status)
        const { id } = await imported.json()
        const detail = await fetch(base + '/api/v1/literatures/' + id + query)
        if (!detail.ok) throw Error('Literature detail status ' + detail.status)
        return { ref_id: 'literature:' + id, attachment_id: (await detail.json()).primary_attachment.id }
      }, { base, projectId: project.id, file: basename(source), data: bytes.toString('base64') })
      ids[key] = target.attachment_id
      documentIds[key] = target.ref_id + ':attachment:' + target.attachment_id
      save('start.json', { project: project.id, attachments: ids, documents: documentIds })
      if (key === 'a') {
        await openProjectMenu(page)
        await projectOption(page, name).click()
        await expect.poll(tools).toContain('open_literature_item')
        if (lifecycle) expect(await tools()).not.toContain('go_to_pdf_page')
      }
      if (key === 'b' && lifecycle && !remote) {
        restoreFrameContext = await page.evaluateHandle(() => {
          const createElement = document.createElement
          const reportError = window.reportError
          const readDocument = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'contentDocument')!.get!
          const frames = new Set<HTMLIFrameElement>()
          const errors: string[] = []
          Reflect.set(document, 'createElement', (tag: string, options?: ElementCreationOptions) => {
            const element = Reflect.apply(createElement, document, [tag, options]) as HTMLElement
            if (element instanceof HTMLIFrameElement) {
              Object.defineProperty(element, 'contentDocument', {
                get() {
                  if (!element.hidden) return readDocument.call(element)
                  frames.add(element)
                  return null
                },
              })
            }
            return element
          })
          window.reportError = (error: unknown) => {
            if (error instanceof Error && error.message === 'Missing document tool context') {
              errors.push(error.message)
            } else {
              reportError.call(window, error)
            }
          }
          return () => {
            document.createElement = createElement
            window.reportError = reportError
            return { errors, connected: [...frames].filter(frame => frame.isConnected).length }
          }
        })
      }
      const raw = await model.evaluate(async (ctx, input) => {
        const tool = (await ctx.getTools()).find(t => t.name === 'open_literature_item')
        if (!tool) throw Error('Missing literature opener')
        return ctx.executeTool(tool, JSON.stringify(input))
      }, { ...target, page: number })
      save(key + '-response.json', { target, page: number, raw })
      const receipt = JSON.parse(JSON.parse(raw).content[0].text)
      save(key + '-navigation.json', { expected: { ...target, projectId: project.id, page: number, status: 'completed', view: 'pdf' }, receipt })
      expect(receipt).toMatchObject({ ...target, status: 'completed', view: 'pdf', page: number, projectId: project.id })
      await observeBody(key, key, number)
      if (lifecycle && key === 'a') {
        await expect.poll(tools).toContain('go_to_pdf_page')
        oldTool = await model.evaluateHandle(async ctx => {
          const matches = (await ctx.getTools()).filter(tool => tool.name === 'go_to_pdf_page')
          if (matches.length !== 1) throw Error('Expected one bound PDF page tool')
          return matches[0]
        })
      }
    }
    if (lifecycle && oldTool) {
      const tabA = page.getByRole('tab', { name: /multipage/i })
      const tabB = page.getByRole('tab', { name: /sample/i })
      const expectRejected = async (step: string, handle: JSHandle<Tool>) => {
        const outcome = await model.evaluate(async (ctx, tool) => {
          try {
            return { raw: await ctx.executeTool(tool, JSON.stringify({ page: 1 })) }
          } catch (error) {
            if (error instanceof DOMException && error.name === 'InvalidStateError' &&
                error.message === 'Target frame is detached.') {
              return { exception: { type: 'DOMException', name: error.name, message: error.message } }
            }
            throw error
          }
        }, handle).catch(error => {
          save(step, { exception: String(error) })
          throw error
        })
        save(step, { ...outcome, entry: 'native-retained', tool: 'go_to_pdf_page' })
        if (!outcome.exception) {
          const result = JSON.parse(JSON.parse(outcome.raw).content[0].text)
          expect.soft(result.status).toBe('failed')
          expect.soft(['context_changed', 'tool_unavailable']).toContain(result.error)
        }
      }
      await expectRejected('stale.json', oldTool)
      await observeBody('b-after-stale', 'b', 2)
      if (restoreFrameContext) {
        const inventory = await tools()
        const fault = await restoreFrameContext.evaluate(restore => restore())
        await restoreFrameContext.dispose()
        save('frame-context-failure.json', { ...fault, inventory })
        expect(fault.errors).toContain('Missing document tool context')
        expect(fault.connected).toBe(0)
        expect(inventory).toContain('open_literature_item')
        expect(inventory).not.toContain('go_to_pdf_page')
      }
      await tabA.click()
      await observeBody('a-after-stale', 'a', 8)
      const invokeAfter = async (step: string, prompt: string, transition: () => Promise<void>) => {
        if (!assistant) return transition()
        beforeInvoke = transition
        const prior = assistant.results.length
        const composer = page.getByTestId('composer-input').filter({ visible: true })
        await composer.fill(prompt)
        await page.getByTestId('composer-send').filter({ visible: true }).click()
        await expect.poll(() => assistant.results.length, { timeout: 100_000 }).toBe(prior + 1)
        const raw = assistant.results[prior]
        save(step, { raw })
        const output: string = JSON.parse(raw)
        const marker = '\nOutput:\n'
        expect(output).toContain(marker)
        const receipt = JSON.parse(output.slice(output.indexOf(marker) + marker.length))
        expect(receipt).toMatchObject({ status: 'failed', ok: false, request_id: expect.any(String) })
        expect(['context_changed', 'tool_unavailable']).toContain(receipt.error)
        expect(assistant.failures).toEqual([])
        await waitForFinishedTurn(page)
      }
      await invokeAfter('bridge-stale.json', switchPrompt, async () => {
        await tabB.click()
        await expect(reader).toHaveAttribute('data-ob-document', documentIds.b)
      })
      await observeBody('b-before-fresh', 'b', 2)
      const fresh = await model.evaluateHandle(async ctx => {
        const matches = (await ctx.getTools()).filter(tool => tool.name === 'go_to_pdf_page')
        if (matches.length !== 1) throw Error('Expected one current PDF page tool')
        return matches[0]
      })
      const raw = await model.evaluate((ctx, tool) => ctx.executeTool(tool, JSON.stringify({ page: 1 })), fresh)
      save('fresh.json', { raw })
      expect(JSON.parse(JSON.parse(raw).content[0].text).status).toBe('completed')
      await observeBody('b-after-fresh', 'b', 1)
      await invokeAfter('bridge-closed.json', closePrompt, async () => {
        for (const tab of [tabB, tabA]) {
          if (tab === tabA) {
            await tabA.click()
            await observeBody('a-after-fresh', 'a', 8)
          }
          await tab.click({ button: 'right' })
          await page.getByTestId('tab-close').click()
          await expect(tab).toHaveCount(0)
        }
        await expect(reader).toHaveCount(0)
      })
      await expect(reader).toHaveCount(0)
      await page.screenshot({ path: join(out, 'closed.png') })
      await expect.poll(async () => {
        const inventory = await tools()
        save('closed-tools.json', { inventory })
        return inventory
      }).not.toContain('go_to_pdf_page')
      await expectRejected('closed-invocation.json', fresh)
      await expect(reader).toHaveCount(0)
      save('closed-readers.json', { count: await reader.count() })
    }
    if (remote) expect(remote.errors).toEqual([])
    else desktop.assertNoPageErrors()
  } finally {
    try {
      if (remote) await remote.disconnect()
      else await desktop.attachArtifacts()
    } finally {
      await assistant?.close()
    }
  }
})
