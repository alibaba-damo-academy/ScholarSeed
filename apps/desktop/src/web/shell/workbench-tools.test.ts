import assert from 'node:assert/strict'
import test from 'node:test'

import type { WorkbenchToolBridge } from '../../common/contracts/workbenchtools.ts'
import { bindWorkbenchTurn, captureWorkbenchTurn } from '../workbench-turn.ts'
import { pageToolRegistry, type PageTool } from './webmcp.ts'
import { connectWorkbenchToolBridge } from './workbench-tools.ts'
import { executeWorkbenchTool as executeRegisteredTool } from '../contracts/operationtools.ts'
import { literatureTools } from '../features/literature/commands.ts'
import { pdfTools } from '../features/workbench/pdf/operationtools.ts'
import { settingsTools } from '../features/settings/operations.ts'

const bound = { projectId: 'project-a', projectRevision: 1 }
const context = {
  currentProject: () => bound,
  openLiterature: async () => true,
  setFileAutosave: async (): Promise<{
    confirmed: boolean
    visible: boolean
    saved?: boolean
  }> => ({ confirmed: true, visible: true, saved: true }),
  requestSettingsPage: async () => true,
  setLanguage: async () => 'completed' as const,
}

function workbench(actions = context) {
  return {
    currentContext: actions.currentProject,
    entries: [
      ...literatureTools(
        actions.openLiterature,
        async () => 1,
        async () => undefined
      ),
      ...settingsTools(actions),
    ],
  }
}

function executeWorkbenchTool(
  name: string,
  input: unknown,
  turn: { projectId: string | null; projectRevision: number },
  actions = context
) {
  const { currentContext, entries } = workbench(actions)
  return executeRegisteredTool(
    entries.find((tool) => tool.name === name),
    input,
    turn,
    currentContext
  )
}

test('the renderer uses the project at submission even when discovery happens after a switch', async () => {
  let current = bound
  let handle: Parameters<WorkbenchToolBridge['onRequest']>[0] | undefined
  const dispose = connectWorkbenchToolBridge(
    {
      bindTurn: async () => true,
      onRequest: (run) => {
        handle = run
        return () => {
          handle = undefined
        }
      },
    },
    () =>
      workbench({
        ...context,
        currentProject: () => current,
        openLiterature: async () => assert.fail('a stale tool request changed navigation'),
      })
  )
  try {
    const turn = { sessionId: 'task', productTurnId: 'message' }
    const binding = captureWorkbenchTurn()
    current = { projectId: 'project-b', projectRevision: 2 }
    await bindWorkbenchTurn(turn, binding)
    assert.ok(handle)
    const request = { id: 'call', turn, deadline: Date.now() + 5000 }
    const listing = await handle({ ...request, operation: { operation: 'list_tools' } })
    assert.equal(listing.status, 'completed')
    assert.ok(Array.isArray(listing.tools))
    assert.ok(listing.tools.every((tool) => tool.name !== 'open_literature'))
    assert.deepEqual(
      await handle({
        ...request,
        operation: { operation: 'invoke_tool', name: 'open_literature', input: {} },
      }),
      { status: 'failed', error: 'context_changed' }
    )
  } finally {
    dispose()
  }
})

test('literature navigation uses the bound project and requires a selected project', async () => {
  assert.deepEqual(await executeWorkbenchTool('open_literature', {}, bound, context), {
    status: 'completed',
    view: 'literature',
    projectId: bound.projectId,
  })
  const result = await executeWorkbenchTool(
    'open_literature',
    {},
    { ...bound, projectId: null },
    {
      ...context,
      openLiterature: async () => assert.fail('request without a project opened literature'),
    }
  )
  assert.deepEqual(result, { status: 'failed', error: 'project_required' })
})

test('literature navigation rejects a stale project before acting', async () => {
  const result = await executeWorkbenchTool('open_literature', {}, bound, {
    ...context,
    currentProject: () => ({ projectId: 'project-b', projectRevision: 2 }),
    openLiterature: async () => assert.fail('stale request opened literature'),
  })
  assert.deepEqual(result, { status: 'failed', error: 'context_changed' })
})

test('literature navigation checks the project again after the view becomes ready', async () => {
  let currentProject = bound
  const result = await executeWorkbenchTool('open_literature', {}, bound, {
    ...context,
    currentProject: () => currentProject,
    openLiterature: async () => {
      currentProject = { projectId: 'project-a', projectRevision: 3 }
      return true
    },
  })
  assert.deepEqual(result, { status: 'failed', error: 'context_changed' })
})

test('auto-save requires a boolean and reports a rejected preference write', async () => {
  const malformed = await executeWorkbenchTool('set_file_autosave', { enabled: 'true' }, bound, {
    ...context,
    setFileAutosave: async () => assert.fail('invalid request changed preferences'),
  })
  assert.deepEqual(malformed, { status: 'failed', error: 'invalid_arguments' })

  const result = await executeWorkbenchTool('set_file_autosave', { enabled: true }, bound, {
    ...context,
    setFileAutosave: async () => ({ confirmed: false, visible: true, saved: false }),
  })
  assert.deepEqual(result, {
    status: 'failed',
    error: 'preference_save_failed',
    visible: true,
    saved: false,
  })
})

test('auto-save cannot report completion from a matching visible value alone', async () => {
  const result = await executeWorkbenchTool('set_file_autosave', { enabled: true }, bound, {
    ...context,
    setFileAutosave: async () => ({ confirmed: false, visible: true }),
  })
  assert.equal(result.status, 'failed')
  assert.equal(result.error, 'preference_save_failed')
})

test('a confirmed preference write returns the applied value', async () => {
  assert.equal(settingsTools(context).find((tool) => tool.name === 'set_file_autosave')?.page, true)
  assert.deepEqual(
    await executeWorkbenchTool('set_file_autosave', { enabled: true }, bound, context),
    {
      status: 'completed',
      saved: true,
      visible: true,
    }
  )
})

test('an unavailable tool does not execute a registered action', async () => {
  const result = await executeWorkbenchTool('unknown_tool', {}, bound, {
    ...context,
    openLiterature: async () => assert.fail('unavailable tool changed navigation'),
    setFileAutosave: async () => assert.fail('unavailable tool changed preferences'),
  })
  assert.deepEqual(result, { status: 'failed', error: 'tool_unavailable' })
})

test('discovery only returns tools for the requested capability', async () => {
  let handle: Parameters<WorkbenchToolBridge['onRequest']>[0] | undefined
  const dispose = connectWorkbenchToolBridge(
    {
      bindTurn: async () => true,
      onRequest: (run) => {
        handle = run
        return () => {}
      },
    },
    () => workbench()
  )
  try {
    const turn = { sessionId: 'task', productTurnId: 'scoped-discovery' }
    await bindWorkbenchTurn(turn, captureWorkbenchTurn())
    assert.ok(handle)
    const listing = await handle({
      id: 'discovery',
      turn,
      deadline: Date.now() + 5000,
      operation: { operation: 'list_tools', capability: 'settings' },
    })
    assert.equal(listing.status, 'completed')
    assert.ok(Array.isArray(listing.tools))
    assert.ok(listing.tools.some((tool) => tool.name === 'set_file_autosave'))
    assert.ok(listing.tools.every((tool) => tool.name !== 'open_literature'))
  } finally {
    dispose()
  }
})

test('page-only tools are neither discoverable nor callable through the session Bridge', async () => {
  const name = 'test_page_only'
  let handle: Parameters<WorkbenchToolBridge['onRequest']>[0] | undefined
  const dispose = connectWorkbenchToolBridge(
    {
      bindTurn: async () => true,
      onRequest: (run) => {
        handle = run
        return () => {}
      },
    },
    () => ({
      currentContext: () => bound,
      entries: [{
        name,
        description: 'Exercise page-only registration.',
        capability: 'literature',
        scope: 'project',
        page: true,
        bridge: false,
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        execute: async () => assert.fail('a page-only tool must not execute through the Bridge'),
      }],
    })
  )
  try {
    const turn = { sessionId: 'task', productTurnId: 'page-only' }
    await bindWorkbenchTurn(turn, captureWorkbenchTurn())
    assert.ok(handle)
    const request = { id: 'page-only', turn, deadline: Date.now() + 5000 }
    const listing = await handle({
      ...request,
      operation: { operation: 'list_tools', capability: 'literature' },
    })
    assert.deepEqual(listing, { status: 'completed', tools: [] })
    const invocation = await handle({
      ...request,
      operation: { operation: 'invoke_tool', name, input: {} },
    })
    assert.deepEqual(invocation, { status: 'failed', error: 'tool_unavailable' })
  } finally {
    dispose()
  }
})

test('settings navigation rejects unavailable destinations before dispatch', async () => {
  const entry = settingsTools({
    ...context,
    requestSettingsPage: async () => assert.fail('the settings allowlist was bypassed'),
  }).find((tool) => tool.name === 'open_settings_page')
  assert.deepEqual(
    await executeRegisteredTool(entry, { page: 'developer' }, bound, context.currentProject),
    { status: 'failed', error: 'invalid_arguments' }
  )
})

test('the language tool waits for an acknowledged write or reports that user confirmation is needed', async () => {
  for (const outcome of [
    'confirmation_required',
    'language_switch_in_progress',
    'preference_save_failed',
    'completed',
  ] as const) {
    const entry = settingsTools({
      ...context,
      setLanguage: async (mode) => {
        assert.equal(mode, 'system')
        return outcome
      },
    }).find((tool) => tool.name === 'set_interface_language')
    const result = await executeRegisteredTool(
      entry,
      { mode: 'system' },
      bound,
      context.currentProject
    )
    assert.deepEqual(
      result,
      outcome === 'preference_save_failed' || outcome === 'language_switch_in_progress'
        ? { status: 'failed', error: outcome }
        : { status: outcome, mode: 'system' }
    )
  }
})

test('PDF navigation rejects an old document even after returning to its tab', async () => {
  const previousDocument = { ...bound, documentId: 'pdf-a', documentRevision: 1, pdf: true }
  const entry = pdfTools(async () => assert.fail('a stale PDF request navigated'))[0]
  assert.deepEqual(
    await executeRegisteredTool(entry, { page: 8 }, previousDocument, () => ({
      ...previousDocument,
      documentRevision: 3,
    })),
    { status: 'failed', error: 'context_changed' }
  )
})

test('opening literature requires an exact reference and a one-based page', async () => {
  const entries = literatureTools(
    async () => true,
    async () => 1,
    async (target) => {
      assert.deepEqual(target, { literatureId: 'paper-a', attachmentId: 'pdf-a', page: 8 })
      return undefined
    }
  )
  const entry = entries.find((tool) => tool.name === 'open_literature_item')
  const target = { ref_id: 'literature:paper-a', attachment_id: 'pdf-a', page: 8 }
  assert.deepEqual(
    await executeRegisteredTool(entry, { ...target, page: 0 }, bound, context.currentProject),
    { status: 'failed', error: 'invalid_arguments' }
  )
  assert.deepEqual(await executeRegisteredTool(entry, target, bound, context.currentProject), {
    status: 'completed',
    view: 'pdf',
    projectId: bound.projectId,
    ...target,
  })
})

test('page tool registration changes preserve a running tool which remains available', async () => {
  const registrations = new Map<string, { tool: PageTool; signal: AbortSignal }>()
  const mockPage = {
    modelContext: {
      registerTool: (tool: PageTool, { signal }: { signal: AbortSignal }) => {
        registrations.set(tool.name, { tool, signal })
        return new Promise<void>((_, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true })
        })
      },
    },
  } as unknown as Document
  const registry = pageToolRegistry(mockPage)
  const makeTool = (name: string, execute: PageTool['execute']): PageTool => ({
    name,
    description: name,
    inputSchema: { type: 'object', properties: {} },
    execute,
  })
  const pdf = makeTool('show_pdf', () => undefined)
  const navigation = makeTool('open_pdf', async () => {
    registry.update([navigation, pdf])
    assert.equal(registrations.get('open_pdf')?.signal.aborted, false)
    return { status: 'completed' }
  })
  registry.update([navigation])
  assert.deepEqual(await registrations.get('open_pdf')?.tool.execute({}), { status: 'completed' })
  registry.update([navigation])
  assert.equal(registrations.get('show_pdf')?.signal.aborted, true)
  assert.equal(registrations.get('open_pdf')?.signal.aborted, false)
  registry.dispose()
  assert.equal(registrations.get('open_pdf')?.signal.aborted, true)
})

test('retained page callbacks are revoked across document generations and withdrawal', async () => {
  const callbacks: PageTool[] = []
  const frames = new Set<object>()
  const registry = pageToolRegistry({
    modelContext: { registerTool: () => assert.fail('Expected a document-owned registration') },
    body: { append: (frame: object) => frames.add(frame) },
    createElement: () => ({
      contentDocument: { modelContext: { registerTool: async (tool: PageTool) => { callbacks.push(tool) } } },
      remove() { assert.ok(frames.delete(this)) },
    }),
  } as unknown as Document)
  const update = (binding: string, value: string) => registry.update([{
    binding, name: 'go_to_pdf_page', description: '', inputSchema: { type: 'object', properties: {} },
    execute: () => value,
  }])
  const unavailable = {
    isError: true,
    content: [{ type: 'text', text: JSON.stringify({ status: 'failed', error: 'tool_unavailable' }) }],
  }
  update('A/1', 'A')
  const [originalFrame] = frames
  update('A/1', 'refreshed A')
  assert.equal(callbacks.length, 1)
  assert.equal(callbacks[0].execute({}), 'refreshed A')
  assert.equal('binding' in callbacks[0], false)
  update('B/2', 'B')
  assert.equal(frames.has(originalFrame), false)
  assert.equal(frames.size, 1)
  assert.deepEqual(callbacks[0].execute({}), unavailable)
  assert.equal(callbacks[1].execute({}), 'B')
  update('A/3', 'new A')
  assert.deepEqual(callbacks[0].execute({}), unavailable)
  assert.deepEqual(callbacks[1].execute({}), unavailable)
  registry.update([])
  assert.deepEqual(callbacks[2].execute({}), unavailable)
  update('B/4', 'new B')
  registry.dispose()
  assert.deepEqual(callbacks[3].execute({}), unavailable)
  assert.equal(frames.size, 0)
})

for (const failure of ['create', 'append', 'context', 'sync', 'async'] as const) {
  test(`a document tool can recover from a ${failure} failure without disrupting other tools`, async (t) => {
    const error = new Error(failure)
    const reported: unknown[] = []
    const frames = new Set<object>()
    const top = new Map<string, PageTool>()
    const child = new Map<string, PageTool>()
    const signals: AbortSignal[] = []
    let fail = true
    let frameCount = 0
    Object.defineProperty(globalThis, 'reportError', {
      configurable: true,
      value: (reason: unknown) => reported.push(reason),
    })
    const registry = pageToolRegistry({
      modelContext: {
        registerTool: async (tool: PageTool) => {
          top.set(tool.name, tool)
        },
      },
      body: {
        append(frame: { failing: boolean }) {
          frames.add(frame)
          if (frame.failing && failure === 'append') throw error
        },
      },
      createElement() {
        const failing = fail && ++frameCount === 1
        if (failing && failure === 'create') throw error
        return {
          failing,
          contentDocument:
            failing && failure === 'context'
              ? {}
              : {
                  modelContext: {
                    registerTool(tool: PageTool, { signal }: { signal: AbortSignal }) {
                      signals.push(signal)
                      if (failing && failure === 'sync') throw error
                      if (failing && failure === 'async') return Promise.reject(error)
                      child.set(tool.name, tool)
                      signal.addEventListener('abort', () => child.delete(tool.name), {
                        once: true,
                      })
                      return Promise.resolve()
                    },
                  },
                },
          remove() {
            frames.delete(this)
          },
        }
      },
    } as unknown as Document)
    t.after(() => {
      registry.dispose()
      Reflect.deleteProperty(globalThis, 'reportError')
    })
    const tool = (name: string, binding?: string): PageTool => ({
      name,
      binding,
      description: '',
      inputSchema: { type: 'object', properties: {} },
      execute: () => name,
    })
    const tools = [tool('open_pdf'), tool('go_to_pdf_page', 'A'), tool('read_pdf_page', 'A')]
    registry.update(tools)
    await Promise.resolve()
    assert.equal(reported.length, 1)
    if (failure === 'context') {
      assert.match(String(reported[0]), /Missing document tool context/)
    } else {
      assert.equal(reported[0], error)
    }
    if (failure === 'sync' || failure === 'async') assert.equal(signals[0].aborted, true)
    assert.deepEqual([...top.keys()], ['open_pdf'])
    assert.deepEqual([...child.keys()], ['read_pdf_page'])
    assert.equal(frames.size, 1)
    const sibling = child.get('read_pdf_page')
    assert.equal(top.get('open_pdf')?.execute({}), 'open_pdf')
    assert.equal(sibling?.execute({}), 'read_pdf_page')

    fail = false
    registry.update(tools)
    assert.equal(child.get('go_to_pdf_page')?.execute({}), 'go_to_pdf_page')
    assert.equal(child.get('read_pdf_page'), sibling)
    assert.deepEqual([...top.keys()], ['open_pdf'])
    assert.equal(frames.size, 2)
    registry.dispose()
    assert.equal(child.size, 0)
    assert.equal(frames.size, 0)
  })
}
