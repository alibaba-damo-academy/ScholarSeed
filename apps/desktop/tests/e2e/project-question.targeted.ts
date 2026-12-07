import { expect, test } from '@playwright/test'
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { apiBase, DesktopSession, liveStatus, waitForFinishedTurn } from './fixtures/electron'
import { handleFeatureGuide } from './fixtures/onboarding'
import { openProjectMenu, projectOption } from './fixtures/projects'
import { bindRemoteRenderer } from './fixtures/remote'
import { createRuntime, seedLiveConfig } from './fixtures/runtime'

const remoteAnswerTimeoutMs = 20 * 60_000

test('answer a project question and recover the completed turn', async ({}, info) => {
  const binding = process.env.SCHOLARSEED_TARGETED_CDP
  delete process.env.SCHOLARSEED_TARGETED_CDP
  const out = process.env.SCHOLARSEED_EVALUATION_OUTPUT!
  const source = resolve(__dirname, '../../../../tests/evaluation/project-question')
  const question = readFileSync(join(source, 'request.txt'), 'utf8').trim()
  const material = readFileSync(join(source, 'material.md'))
  const save = (name: string, value: object) => writeFileSync(join(out, name), JSON.stringify(value))
  const runtime = createRuntime(info)
  if (!binding && process.env.SCHOLARSEED_REAL_HOME) seedLiveConfig(runtime)
  const desktop = new DesktopSession(runtime, info, { preserveRuntime: true, recordTrace: false })
  let remote = binding ? await bindRemoteRenderer(binding) : undefined
  try {
    let page = remote?.page ?? await desktop.launch()
    const base = await apiBase(page)
    const signedIn = () => page.evaluate(async url => {
      const response = await fetch(url + '/api/auth/me', { credentials: 'include' })
      return response.ok && (await response.json()).auth === true
    }, base)
    save('account-state.json', { signedIn: await signedIn() })
    if (process.env.SCHOLARSEED_EVALUATION_ACCOUNT_LOGIN && !(await signedIn())) {
      info.setTimeout(900_000)
      await handleFeatureGuide(page)
      await page.getByTestId('activity-account').click()
      await page.getByTestId('account-menu-anonymous-login').click()
      await expect.poll(signedIn, { timeout: 600_000 }).toBe(true)
      save('account-state.json', { signedIn: true, verifiedBy: '/api/auth/me' })
    }
    await handleFeatureGuide(page)
    const skip = page.getByTestId('landing-skip')
    await page.addLocatorHandler(skip, () => skip.click())
    const name = 'Counts-' + randomUUID().slice(0, 8)
    await page.getByTestId('activity-home').click()
    const back = page.getByRole('button', { name: 'Back to Project Center', exact: true })
    if (await back.isVisible()) await back.click()
    await page.getByTestId('home-project-create-top').click()
    await page.getByTestId('project-create-name').fill(name)
    const committed = page.waitForResponse(async response =>
      response.ok() && response.url().includes('/api/content/operations/') &&
      (await response.json()).result?.name === name)
    await page.getByTestId('project-create').click()
    const { result: project } = await (await committed).json()
    const actual = await page.evaluate(async ({ base, id, content }) => {
      const path = 'resources/Count summary.md'
      const response = await fetch(base + '/api/resource/write', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ project: id, path, content }),
      })
      if (!response.ok) throw Error('Material preparation failed: ' + response.status)
      const raw = await fetch(base + '/api/resource/raw?' + new URLSearchParams({ project: id, path }))
      if (!raw.ok) throw Error('Material readback failed: ' + raw.status)
      const hash = await crypto.subtle.digest('SHA-256', await raw.arrayBuffer())
      return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
    }, { base, id: project.id, content: material.toString('utf8') })
    save('start.json', { projectId: project.id, question, materialSha256: actual })
    expect(actual).toBe(createHash('sha256').update(material).digest('hex'))
    await openProjectMenu(page)
    await projectOption(page, project.name).click()
    const script = await page.locator('script[type="module"][src]').first().evaluate(node => (node as HTMLScriptElement).src)
    expect(new URL(script).origin).toBe(new URL(page.url()).origin)
    if (remote) save('instance.json', remote.script)
    else {
      const response = await page.request.get(script)
      expect(response.ok()).toBe(true)
      save('instance.json', { relativeScript: new URL(script).pathname.slice(1), scriptSha256: createHash('sha256').update(await response.body()).digest('hex') })
    }
    const composer = page.getByTestId('composer-input')
    await expect(composer).toBeVisible()
    if (await composer.isDisabled()) {
      const placeholder = await composer.getAttribute('placeholder')
      save('composer-state.json', { signedIn: await signedIn(), disabled: true, placeholder })
      await page.screenshot({ path: join(out, 'composer-disabled.png') })
    }
    await composer.fill(question)
    await page.screenshot({ path: join(out, 'before.png') })
    const before = (await liveStatus(page))?.lastSeq ?? -1
    const send = page.getByTestId('composer-send')
    try {
      await expect(send).toBeEnabled()
    } catch (error) {
      save('send-state.json', {
        signedIn: await signedIn(), blockers: await send.getAttribute('data-admission-blockers'),
        reason: await send.getAttribute('title'),
      })
      await page.screenshot({ path: join(out, 'send-disabled.png') })
      throw error
    }
    const submission = page.waitForResponse(response =>
      response.request().method() === 'POST' && /\/api\/serve\/sessions\/[^/]+\/turns$/.test(new URL(response.url()).pathname))
    const [, accepted] = await Promise.all([send.click(), submission])
    const sessionId = decodeURIComponent(new URL(accepted.url()).pathname.split('/').at(-2)!)
    save('submission.json', { sessionId, status: accepted.status(), projectId: project.id })
    expect(accepted.ok()).toBe(true)
    const remoteTurn = async () => {
      // Allow the full answer window after setup, including interactive login.
      info.setTimeout(info.timeout + remoteAnswerTimeoutMs)
      await expect.poll(async () => {
        if (!page.context().browser()?.isConnected() || page.isClosed()) {
          expect(remote!.errors).toEqual([])
          remote = await bindRemoteRenderer(binding!)
          page = remote.page
        }
        let next
        try {
          next = await liveStatus(page)
        } catch (error) {
          if (!page.context().browser()?.isConnected() || page.isClosed()) return false
          throw error
        }
        if (!next?.activeSession || next.lastSeq <= before) return false
        expect(next.activeSession).toBe(sessionId)
        if (next.running || next.conversationLength < 2) return false
        return true
      }, { timeout: remoteAnswerTimeoutMs, intervals: [1000, 2000] }).toBe(true)
    }
    if (remote) await remoteTurn()
    else expect((await waitForFinishedTurn(page, before)).activeSession).toBe(sessionId)
    const url = (await apiBase(page)) + '/api/serve/history/' + encodeURIComponent(sessionId)
    const history = await page.evaluate(async endpoint => {
      const response = await fetch(endpoint)
      if (!response.ok) throw Error('Session history unavailable: ' + response.status)
      return response.json()
    }, url)
    type Row = { role: string; kind: string; text: string; turn_id: string; item_id?: string }
    const rows: Row[] = history.turns
    const prompt = rows.find(row => row.kind === 'user' && row.text === question)
    expect(prompt?.turn_id).toBeTruthy()
    const answer = rows.filter(row => row.role === 'assistant' && row.kind === 'text' && row.turn_id === prompt!.turn_id).at(-1)
    expect(answer?.text).toBeTruthy()
    expect(answer?.item_id).toBeTruthy()
    const rendered = page.locator('[data-message-item-id]')
    const visible = await rendered.evaluateAll((nodes, identity) => {
      const matches = nodes.filter(node =>
        node.getAttribute('data-message-item-id') === identity.item &&
        node.getAttribute('data-message-turn-id') === identity.turn)
      if (matches.length !== 1) return null
      // A display: contents row has no box; its rendered children carry the answer.
      const row = matches[0] as HTMLElement
      const visibleChild = Array.from(row.children).some(child =>
        child.checkVisibility() && child.getClientRects().length > 0)
      return visibleChild ? row.innerText : null
    }, { item: answer!.item_id, turn: prompt!.turn_id })
    expect(visible?.trim()).toBeTruthy()
    await page.screenshot({ path: join(out, 'after.png') })
    save('terminal.json', { sessionId, historySessionId: sessionId, historyQuestion: prompt!.text,
      historyAnswer: answer!.text, answer: visible, itemId: answer!.item_id })
    if (remote) expect(remote.errors).toEqual([])
    else desktop.assertNoPageErrors()
  } finally {
    if (remote) await remote.disconnect()
    else await desktop.attachArtifacts()
  }
})
