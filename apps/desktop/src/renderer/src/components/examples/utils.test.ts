import assert from 'node:assert/strict'
import test from 'node:test'
import { exampleSectionCode, installExampleFetch, materialSessionRead } from './utils.ts'

test('concurrent examples release fetch interceptors in either unmount order', async () => {
  for (const order of [
    [0, 1],
    [1, 0],
  ]) {
    const original: typeof fetch = async () => new Response('original')
    const target = { fetch: original }
    const release = ['account', 'business'].map((name) =>
      installExampleFetch(
        target,
        (next) => async (input, init) =>
          String(input) === name ? new Response(name) : next(input, init)
      )
    )
    assert.equal(await (await target.fetch('account')).text(), 'account')
    assert.equal(await (await target.fetch('business')).text(), 'business')
    release[order[0]]()
    const remaining = order[1] === 0 ? 'account' : 'business'
    assert.equal(await (await target.fetch(remaining)).text(), remaining)
    release[order[1]]()
    assert.equal(target.fetch, original)
    assert.equal(await (await target.fetch('account')).text(), 'original')
  }
})

test('material sessions provide idle runtime and empty finalizations only inside their own read scope', async () => {
  const project = { id: 'sample', path: '/sample' }
  const read = (path: string, method = 'GET') =>
    materialSessionRead(new URL(path, 'http://localhost'), method, project, 'material')
  assert.equal(read('/api/serve/sessions/material/runtime/reconfigure')?.status, 204)
  assert.equal(read('/api/serve/sessions/material/runtime/reconfigure', 'POST'), null)
  assert.equal(read('/api/serve/sessions/other/runtime/reconfigure'), null)
  for (const value of [project.id, project.path]) {
    const response = read(
      `/api/resource/finalizations?session_id=material&project=${encodeURIComponent(value)}`
    )
    assert.deepEqual(await response?.json(), { entries: [], next_cursor: null })
  }
  assert.equal(read('/api/resource/finalizations?session_id=material&project=other'), null)
  assert.equal(read('/api/resource/finalizations?session_id=other&project=sample'), null)
})

test('material answer sources resolve only for the matching sample session and turn', async () => {
  const conversation = [
    { kind: 'agent' as const, turnId: 'record turn', itemId: 'answer', text: 'Sample answer' },
  ]
  const read = (path: string, method = 'GET') =>
    materialSessionRead(
      new URL(path, 'http://localhost'),
      method,
      { id: 'sample', path: '/sample' },
      'material',
      conversation
    )
  const path = '/api/assistant/sessions/material/turns/record%20turn/sources'
  assert.deepEqual(await read(path)?.json(), {
    sources: [],
    markdown: 'Sample answer',
    answer_id: 'answer',
  })
  assert.equal(read(path.replace('material', 'other')), null)
  assert.equal(read(path.replace('record%20turn', 'other')), null)
  assert.equal(read(path, 'POST'), null)
})

test('example source extraction follows the section indentation and preserves multiline headings', () => {
  const source = `
            <section className={exampleSectionClass('link', activeExample)} id="link">
              <h2 className="title">
                {t('link.title')}
              </h2>
              <Link href="#destination">Example</Link>
            </section>
            <section>Other example</section>`
  assert.equal(
    exampleSectionCode(source, 'link'),
    `<h2 className="title">
  {t('link.title')}
</h2>
<Link href="#destination">Example</Link>`
  )
})

test('nested sections do not terminate the containing example', () => {
  const source = `
  <section className={exampleSectionClass('nested', activeExample)} id="nested">
    <section>
      <Link href="#nested">Nested</Link>
    </section>
    <Link href="#tail">Tail</Link>
  </section>`
  assert.equal(
    exampleSectionCode(source, 'nested'),
    `<section>
  <Link href="#nested">Nested</Link>
</section>
<Link href="#tail">Tail</Link>`
  )
  assert.equal(exampleSectionCode(source, 'missing'), '')
  assert.equal(exampleSectionCode(source.replace('\n  </section>', ''), 'nested'), '')
})
