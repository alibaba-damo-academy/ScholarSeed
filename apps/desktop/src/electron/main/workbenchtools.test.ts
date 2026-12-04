import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import type { WebContents, WebFrameMain } from 'electron'
import { WORKBENCH_TOOL_CHANNEL, type WorkbenchToolRequest } from '../../common/contracts/workbenchtools.ts'
import { WorkbenchToolHost } from './workbenchtools.ts'

test('authenticates replies to the bound frame, deduplicates callbacks, and invalidates on navigation', async () => {
  const contents = new EventEmitter()
  const sent: WorkbenchToolRequest[] = []
  const frame = {
    send(channel: string, request: WorkbenchToolRequest) {
      assert.equal(channel, WORKBENCH_TOOL_CHANNEL.request)
      sent.push(request)
    },
  } as WebFrameMain
  const binding = { contents: contents as WebContents, frame, generation: 1 }
  const host = new WorkbenchToolHost((source) => source.generation === 1)
  const turn = { sessionId: 'session-a', productTurnId: 'turn-a' }
  const operation = { operation: 'list_tools' } as const
  assert.deepEqual(await host.invoke(turn, operation, 'call-0'), {
    status: 'failed',
    error: 'window_unavailable',
  })
  assert.equal(host.bind(turn, binding), true)
  const pending = host.invoke(turn, operation, 'call-1')
  assert.equal(host.invoke(turn, operation, 'call-1'), pending)
  assert.equal(sent.length, 1)
  host.reply(sent[0].id, { status: 'forged' }, { ...binding, frame: {} as WebFrameMain })
  host.reply(sent[0].id, { status: 'completed' }, binding)
  assert.deepEqual(await pending, { status: 'completed' })
  const interrupted = host.invoke(turn, operation, 'call-2')
  contents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
  assert.deepEqual(await interrupted, { status: 'failed', error: 'window_unavailable' })
  assert.deepEqual(await host.invoke(turn, operation, 'call-3'), {
    status: 'failed',
    error: 'window_unavailable',
  })
})

test('a timed-out workbench request has one terminal result even if a reply arrives later', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  let sent: WorkbenchToolRequest | undefined
  const binding = {
    contents: new EventEmitter() as WebContents,
    frame: {
      send: (_channel: string, request: WorkbenchToolRequest) => {
        sent = request
      },
    } as WebFrameMain,
    generation: 1,
  }
  const host = new WorkbenchToolHost(() => true)
  const turn = { sessionId: 'session', productTurnId: 'turn' }
  assert.equal(host.bind(turn, binding), true)
  const operation = { operation: 'list_tools' } as const
  const pending = host.invoke(turn, operation, 'once')
  assert.ok(sent)
  context.mock.timers.tick(5000)
  host.reply(sent.id, { status: 'completed' }, binding)
  assert.deepEqual(await pending, { status: 'failed', error: 'outcome_unconfirmed' })
  assert.equal(host.invoke(turn, operation, 'once'), pending)
})
