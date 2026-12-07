import { createHash } from 'node:crypto'
import { readFile, writeFile, rename, unlink } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { parseGuidelines } from '../console/guidelines.ts'

export const PRINCIPLES_PATH = '/__pdfe/design-principles'
const DOCUMENT = fileURLToPath(new URL('../../../docs/design/principles.json', import.meta.url))
const MAX_BYTES = 256 * 1024
const revision = (content: string): string => createHash('sha256').update(content).digest('hex')

/** The preview server owns one document; clients cannot supply filesystem paths. */
export function principlesDocument(filename = DOCUMENT) {
  let queue = Promise.resolve()
  return (request: IncomingMessage, response: ServerResponse): boolean => {
    if (request.url?.split('?')[0] !== PRINCIPLES_PATH) return false
    const reply = (status: number, value: unknown): void => {
      response.writeHead(status, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
      })
      response.end(JSON.stringify(value))
    }
    const run = async (): Promise<void> => {
      if (request.method !== 'GET' && request.method !== 'PUT') {
        reply(405, { error: 'method' })
        return
      }
      let update: { content: string; revision: string } | undefined
      if (request.method === 'PUT') {
        if (
          request.headers.origin !== `http://${request.headers.host}` ||
          request.headers['content-type'] !== 'application/json'
        ) {
          reply(403, { error: 'origin' })
          return
        }
        const chunks: Buffer[] = []
        let length = 0
        for await (const chunk of request) {
          length += chunk.length
          if (length > MAX_BYTES) {
            reply(413, { error: 'size' })
            return
          }
          chunks.push(Buffer.from(chunk))
        }
        try {
          update = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        } catch {
          reply(400, { error: 'body' })
          return
        }
        if (!update || typeof update.content !== 'string' || typeof update.revision !== 'string') {
          reply(400, { error: 'body' })
          return
        }
        try {
          parseGuidelines(update.content)
        } catch {
          reply(400, { error: 'document' })
          return
        }
      }
      const content = await readFile(filename, 'utf8')
      if (!update) {
        reply(200, { content, revision: revision(content) })
        return
      }
      if (update.revision !== revision(content)) {
        reply(409, { error: 'conflict' })
        return
      }
      const temporary = `${filename}.${process.pid}.tmp`
      try {
        await writeFile(temporary, update.content, { encoding: 'utf8', flag: 'wx' })
        await rename(temporary, filename)
      } finally {
        await unlink(temporary).catch(() => undefined)
      }
      reply(200, { content: update.content, revision: revision(update.content) })
    }
    queue = queue.then(run).catch(() => {
      if (!response.writableEnded) reply(500, { error: 'storage' })
    })
    return true
  }
}
