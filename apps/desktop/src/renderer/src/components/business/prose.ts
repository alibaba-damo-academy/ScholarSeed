import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkGfm from 'remark-gfm'

const parser = unified().use(remarkParse).use(remarkGfm)
const FENCE = /^ {0,3}(`{3,}|~{3,})[^\n]*(?:\n|$)/
const TABLE_END = /^\r?\n[ \t]*\r?\n/
const TABLE_START = /^ {0,3}\|/m
const DISPLAY_FORMULA =
  /([:：](?:[ \t]*\r?\n)+)?^ {0,3}(\$\$(?!\$)[\s\S]*?\$\$(?!\$))([ \t]*(?:\[\[[FS]\d+\]\][ \t]*)*)[ \t\r\n]*/gm

/** Keep display math independent of citation visibility and adjacent segments. */
function formulaLayout(text: string): string {
  // Saved segments can join the introductory colon and the opening delimiter.
  const layout = text.replace(
    /([:：])[ \t]*(?=\$\$(?:(?!\$\$)[\s\S])*\$\$[ \t]*\[\[[FS]\d+\]\])/g,
    '$1\n\n'
  )
  return layout.replace(
    DISPLAY_FORMULA,
    (match, intro: string | undefined, formula: string, sources: string, offset: number) => {
      const markers = sources.trim()
      const prefix = intro && markers ? markers + intro : intro || ''
      const trailingSources = !intro && markers ? '\n\n' + markers : ''
      return (
        prefix + formula + trailingSources + (offset + match.length < layout.length ? '\n\n' : '')
      )
    }
  )
}

export interface ReadingBlock {
  start: number
  text: string
}

/** Keep prose live; mount a table or diagram only after its own boundary arrives. */
export function readingBlocks(text: string, pending = false): ReadingBlock[] {
  const nodes = parser.parse(text).children
  const blocks: ReadingBlock[] = []
  let offset = 0
  let tableSources = new Set<string>()
  const append = (start: number, end: number, prose = true): void => {
    let value = text.slice(start, end)
    if (prose && tableSources.size) {
      // Older readings may repeat cell sources in a citation-only paragraph after the table.
      value = value.replace(
        /^(\s*)((?:\[\[[FS]\d+\]\][ \t]*)+)(?=\s*(?:\n|$))/,
        (_match, space: string, sources: string) =>
          space +
          sources.replace(/\[\[([FS]\d+)\]\]/g, (marker: string, id: string) =>
            tableSources.has(id) ? '' : marker
          )
      )
    }
    tableSources = new Set()
    if (value.trim()) blocks.push({ start, text: prose ? formulaLayout(value) : value })
  }
  for (const [index, node] of nodes.entries()) {
    if (node.type !== 'code' && node.type !== 'table') continue
    const start = node.position?.start.offset
    const end = node.position?.end.offset
    if (start === undefined || end === undefined) continue
    const source = text.slice(start, end)
    const fence = source.match(FENCE)
    if (node.type === 'code' && !fence) continue
    append(offset, start)
    offset = end
    const closed = fence
      ? new RegExp(`^ {0,3}${fence[1][0]}{${fence[1].length},}[ \\t]*$`, 'm').test(
          source.slice(fence[0].length)
        )
      : !pending || index < nodes.length - 1 || TABLE_END.test(text.slice(end))
    if (closed) {
      append(start, end, false)
      if (node.type === 'table')
        tableSources = new Set([...source.matchAll(/\[\[([FS]\d+)\]\]/g)].map((match) => match[1]))
    }
  }
  let end = text.length
  if (pending) {
    // Hold a leading-pipe table header before its separator has arrived.
    const tail = nodes.at(-1)
    if (tail?.type === 'paragraph' && (tail.position?.start.offset ?? 0) >= offset) {
      const start = tail.position?.start.offset ?? offset
      const candidate = text.slice(start).match(TABLE_START)
      if (candidate?.index !== undefined) end = start + candidate.index
    }
  }
  append(offset, end)
  return blocks
}

/** Never turn citation-like code in a fenced block into an interactive link. */
export function mapReadingProse(text: string, transform: (text: string) => string): string {
  const nodes = parser.parse(text).children
  let offset = 0
  const parts: string[] = []
  for (const node of nodes) {
    if (node.type !== 'code') continue
    const start = node.position?.start.offset
    const end = node.position?.end.offset
    if (start === undefined || end === undefined) continue
    parts.push(transform(text.slice(offset, start)), text.slice(start, end))
    offset = end
  }
  parts.push(transform(text.slice(offset)))
  return parts.join('')
}
