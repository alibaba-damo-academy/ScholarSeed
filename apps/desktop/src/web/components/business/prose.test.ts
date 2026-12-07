import assert from 'node:assert/strict'
import test from 'node:test'
import { readingBlocks, mapReadingProse } from './prose.ts'
import { readingCitations } from './provenance.ts'

test('saved display formulas keep boundaries with and without citations', () => {
  const text = 'First:\n\n$$P(U)=1$$[[S1]] Second:\n\n$$L=2$$[[S2]]'
  const citations = [1, 2].map((n) => ({
    marker: `S${n}`,
    evidence: [{ page: n, quote: `Source ${n}` }],
  }))
  for (const pending of [true, false]) {
    const block = readingBlocks(text, pending)[0]
    assert.equal(block.text, 'First[[S1]]:\n\n$$P(U)=1$$\n\nSecond[[S2]]:\n\n$$L=2$$')
    for (const show of [true, false]) {
      const rendered = readingCitations({ text: block.text, citations }, new Map(), show)
      assert.match(rendered.text, /\$\$P\(U\)=1\$\$\n/)
      assert.match(rendered.text, /\n\nSecond/)
      assert.match(rendered.text, /\$\$L=2\$\$(?:\n|$)/)
      assert.equal(rendered.citations.length, show ? 2 : 0)
    }
  }
})

test('formula layout preserves inline math, explanations, code and incomplete streams', () => {
  for (const text of [
    'Inline $x=1$ continues.',
    'Intro:\n\n$$x=',
    '```text\n$$x$$[[S1]]\n```',
    '| Formula |\n| --- |\n| $$x$$[[S1]] |',
  ]) {
    assert.equal(readingBlocks(text)[0].text, text)
  }
  assert.equal(
    readingBlocks('Intro:\n$$x=1$$\nwhere x is a value[[S1]].')[0].text,
    'Intro:\n$$x=1$$\n\nwhere x is a value[[S1]].'
  )
  assert.equal(
    readingBlocks('归一化处理：\n\n$$x=1$$[[S7]][[S8]]')[0].text,
    '归一化处理[[S7]][[S8]]：\n\n$$x=1$$'
  )
  assert.equal(readingBlocks('Formula.\n$$x$$[[S1]]')[0].text, 'Formula.\n$$x$$\n\n[[S1]]')
  assert.equal(readingBlocks('$$x=1$$\n\n$$y=2$$')[0].text, '$$x=1$$\n\n$$y=2$$')
})

const prose = 'An explanation arrives immediately.\n\n'
const table = '| Setting | Score |\n| --- | --- |\n| A | 12[[S1]] |'
const diagram = '```mermaid\nflowchart LR\nA[[Input]] --> B[Output]\n```'

test('reading prose stays live while a table waits for its own boundary', () => {
  for (const tail of ['| Setting', '| Setting | Score |\n', table]) {
    const blocks = readingBlocks(prose + tail, true)
    assert.deepEqual(blocks, [{ start: 0, text: prose }])
  }
  assert.equal(readingBlocks(prose + table + '\n\n', true)[1].text, table)
  assert.equal(readingBlocks(prose + table, false)[1].text, table)
  assert.equal(readingBlocks(prose + table + '\n## Next section', true)[1].text, table)
  assert.equal(readingBlocks('Partial sentence', true)[0].text, 'Partial sentence')
})

test('only a closed fence can reach the diagram renderer, including interrupted results', () => {
  for (let length = 3; length < diagram.length - 2; length++) {
    assert.deepEqual(readingBlocks(prose + diagram.slice(0, length), true), [
      { start: 0, text: prose },
    ])
  }
  assert.deepEqual(readingBlocks(prose + diagram.slice(0, -3), false), [{ start: 0, text: prose }])
  const complete = readingBlocks(prose + diagram, true)
  assert.equal(complete[1].text, diagram)
  const later = readingBlocks(prose + diagram + '\n\nMore explanation.', true)
  assert.deepEqual(later.slice(0, 2), complete)
  assert.equal(later[2].text, '\n\nMore explanation.')
})

test('longer fences, tilde fences and more than one rich block preserve boundaries', () => {
  const fenced = '~~~~mermaid\nA --> B\n~~~\n~~~~'
  assert.equal(readingBlocks(fenced, true)[0].text, fenced)
  const text = prose + table + '\n\n' + fenced + '\n\nCaption[[S2]].'
  assert.deepEqual(
    readingBlocks(text, true).map((block) => block.text.trim()),
    [prose.trim(), table, fenced, 'Caption[[S2]].']
  )
})

test('citation transforms preserve diagram source while still visiting cell and caption markers', () => {
  const code = '```mermaid\nA[[S1]] --> B[Output]\n```'
  const text = table + '\n\n' + code + '\n\nCaption[[S2]].'
  const mapped = mapReadingProse(text, (part) => part.replace(/\[\[(S\d+)\]\]/g, 'source-$1'))
  assert.match(mapped, /12source-S1/)
  assert.match(mapped, /Captionsource-S2/)
  assert.ok(mapped.includes(code))
  assert.ok(mapReadingProse(code.slice(0, -3), () => 'changed').includes('A[[S1]]'))
})

test('saved tables remove only repeated trailing sources from the same table', () => {
  for (const pending of [true, false]) {
    assert.deepEqual(
      readingBlocks(table + '\n\n[[S1]]', pending).map((b) => b.text),
      [table]
    )
    assert.equal(readingBlocks(table + '\n\n[[S1]][[S2]]', pending)[1].text.trim(), '[[S2]]')
    assert.ok(
      readingBlocks(table + '\n\nAnother claim[[S1]].', pending)[1].text.includes(
        'Another claim[[S1]].'
      )
    )
    assert.ok(
      readingBlocks(table + '\n\n[[S1]] supports another claim.', pending)[1].text.includes(
        '[[S1]] supports another claim.'
      )
    )
  }
})
