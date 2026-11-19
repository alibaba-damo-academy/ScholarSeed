import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { expressions, jsxWithAttributes } from '../../../../test-helpers/syntax.ts'

const streamSource = readFileSync(new URL('./Stream.tsx', import.meta.url), 'utf8')

test('transcript refresh skips initial recovery but reloads after a running turn ends', async () => {
  const source = ts.createSourceFile(
    'Stream.tsx',
    streamSource,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX
  )
  let callback = ''
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      node.expression.getText(source) === 'useEffect' &&
      node.arguments[0]?.getText(source).includes('getHistoryWithTodos(sessionId)')
    ) {
      callback = node.arguments[0].getText(source)
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  assert.ok(callback)
  let reads = 0
  let patches = 0
  const context = {
    thread: { id: 'a', sessionId: 'a' },
    busy: false,
    historyActivity: { current: null },
    sessionRef: { current: 'a' },
    getHistoryWithTodos: async () => {
      reads++
      return {}
    },
    patchThread: () => {
      patches++
    },
  }
  const effect = runInNewContext(
    ts.transpileModule(`(${callback})`, {
      compilerOptions: { target: ts.ScriptTarget.ES2022 },
    }).outputText,
    context
  ) as () => () => void
  let cleanup = effect()
  assert.equal(reads, 0)
  cleanup()
  context.busy = true
  cleanup = effect()
  assert.equal(reads, 0)
  cleanup()
  context.busy = false
  cleanup = effect()
  assert.equal(reads, 1)
  await Promise.resolve()
  assert.equal(patches, 1)
  cleanup()
  context.busy = true
  cleanup = effect()
  cleanup()
  context.busy = false
  context.thread = { id: 'b', sessionId: 'b' }
  context.sessionRef.current = 'b'
  cleanup = effect()
  assert.equal(reads, 1, 'switching away from a running session must not reload another session')
  cleanup()
})

test('turn preview keeps navigation before the transcript and separates one-line input from three-line answer', () => {
  assert.ok(
    streamSource.indexOf('data-testid="turn-navigation"') < streamSource.indexOf('ref={streamRef}')
  )
  const question = jsxWithAttributes(streamSource, { 'data-testid': 'turn-preview-question' })
  const answer = jsxWithAttributes(streamSource, { 'data-testid': 'turn-preview-answer' })
  assert.match(question, /\btruncate\b/)
  assert.match(answer, /\bline-clamp-3\b/)
  assert.match(question, /--vds-fw-regular/)
  assert.match(question, /--vds-font-body-lv1/)
  assert.match(question, /--vds-text-primary/)
  assert.match(answer, /--vds-text-tertiary/)
  assert.match(answer, /--vds-fw-regular/)
  expressions(question)("turn.question || t('stream.navigation.emptyQuestion')")
  expressions(answer)('turn.answer || t(TURN_NAVIGATION_STATE_MESSAGES[turn.state])')
  assert.ok(!question.includes('stream.navigation.question'))
  assert.ok(!answer.includes('stream.navigation.answer'))
})

test('subagent progress reuses main agent thinking and tool presenters', () => {
  const progress = jsxWithAttributes(streamSource, { 'data-testid': 'subagent-progress' })
  const contains = expressions(progress)
  contains('TOOL_RUN_IO_STACK_CLASS')
  assert.match(progress, /<ThinkingActivityStep/)
  contains('false', { attribute: 'selectionEnabled' })
  assert.match(progress, /<ToolStep/)
  assert.match(progress, /<IoBlock\b/)
  contains('conversation(SUBAGENT_ACTION_KEYS[key].key)', { attribute: 'label' })
})

test('turn sources sit next to the answer before artifacts and copy actions', () => {
  const message = jsxWithAttributes(streamSource, { className: 'group/message' })
  const answer = message.indexOf('<AnnotatedAnswer')
  const sources = message.indexOf('{sourcesContent}')
  const artifacts = message.indexOf('{trailingContent}')
  const actions = message.indexOf('<MessageActions')
  assert.ok(answer >= 0 && sources > answer)
  assert.ok(artifacts > sources && actions > sources)
  expressions(message)('!item.turnId', { attribute: 'showSources' })
  expressions(message)('loadAnswerImage', { attribute: 'loadRemoteImage' })
  expressions(streamSource)('loadAnswerImage', { attribute: 'loadRemoteImage' })
})

test('turn sources use the final answer anchor with a card-only fallback', () => {
  const contains = expressions(streamSource)
  contains(
    'finalAgentRows.has(index) && row.item.turnId ? renderTurnSources(row.item.turnId) : undefined'
  )
  contains(
    'turnId && !turnsWithFinalAgent.has(turnId) && !rows.slice(index + 1).some((candidate) => rowTurnId(candidate) === turnId) && renderTurnSources(turnId)'
  )
  contains("thread.sessionId && thread.turnOutcomes?.[turnId] !== 'running'", 'renderTurnSources')
  assert.equal(streamSource.match(/<TurnCitationSources\b/g)?.length, 1)
})
