import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createServer } from 'node:http'
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { principlesDocument, PRINCIPLES_PATH } from '../../src/pdfe/server/document.ts'

test('principles persist valid edits, reject stale writes and protect document boundaries', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'pdfe-principles-'))
  const filename = join(directory, 'principles.json')
  const initial = await readFile(new URL('../../docs/design/principles.json', import.meta.url), 'utf8')
  await writeFile(filename, initial)
  const handle = principlesDocument(filename)
  const server = createServer((request, response) => { if (!handle(request, response)) response.writeHead(404).end() })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address() as { port: number }
  const origin = `http://127.0.0.1:${address.port}`
  const url = origin + PRINCIPLES_PATH
  const put = (value: unknown, requestOrigin = origin) => fetch(url, { method: 'PUT', headers: { 'Content-Type': 'application/json', Origin: requestOrigin }, body: JSON.stringify(value) })
  try {
    const original = await (await fetch(url)).json()
    const parsed = JSON.parse(original.content)
    parsed.categories[0].do.zh += '\n\nTest update'
    const update = { content: JSON.stringify(parsed), revision: original.revision }
    const results = await Promise.all([put(update), put(update)])
    assert.deepEqual(results.map(result => result.status).sort(), [200, 409])
    assert.equal(await readFile(filename, 'utf8'), update.content)
    const current = await (await fetch(url)).json()
    assert.notEqual(current.revision, original.revision)
    assert.equal((await put({ ...current, content: '{}' })).status, 400)
    assert.equal((await put(current, 'https://example.com')).status, 403)
    assert.equal((await put({ ...current, content: 'x'.repeat(300_000) })).status, 413)
    assert.equal((await fetch(url, { method: 'DELETE' })).status, 405)
    assert.equal((await fetch(origin + '/__pdfe/design-principles/other')).status, 404)
    assert.equal(await readFile(filename, 'utf8'), update.content)
  } finally {
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
    await rm(directory, { recursive: true, force: true })
  }
})
