import type { ConvItem } from '../../model'

const MATERIAL_FINALIZATIONS_ROUTE = '/api/resource/finalizations'

type PreviewFetchTarget = { fetch: typeof fetch }
type PreviewFetchLayer = { fetch: typeof fetch }
const previewFetchTargets = new WeakMap<
  PreviewFetchTarget,
  {
    original: typeof fetch
    dispatch: typeof fetch
    layers: PreviewFetchLayer[]
  }
>()

/** Keep concurrent sample cleanup from restoring another sample's stale interceptor. */
export function installExampleFetch(
  target: PreviewFetchTarget,
  create: (next: typeof fetch) => typeof fetch
): () => void {
  let state = previewFetchTargets.get(target)
  if (!state) {
    const original = target.fetch.bind(target)
    const layers: PreviewFetchLayer[] = []
    const dispatch: typeof fetch = (...args) => (layers.at(-1)?.fetch ?? original)(...args)
    state = { original: target.fetch, dispatch, layers }
    previewFetchTargets.set(target, state)
    target.fetch = dispatch
  }
  const current = state
  const layer: PreviewFetchLayer = {
    fetch: (...args) => next(...args),
  }
  const next: typeof fetch = (...args) => {
    const previous = current.layers[current.layers.indexOf(layer) - 1]
    return (previous?.fetch ?? current.original.bind(target))(...args)
  }
  layer.fetch = create(next)
  current.layers.push(layer)
  return () => {
    const index = current.layers.indexOf(layer)
    if (index < 0) return
    current.layers.splice(index, 1)
    if (!current.layers.length) {
      if (target.fetch === current.dispatch) target.fetch = current.original
      previewFetchTargets.delete(target)
    }
  }
}

export function materialSessionRead(
  url: URL,
  method: string,
  project: { id: string; path: string },
  session: string,
  conversation: readonly ConvItem[] = []
): Response | null {
  if (method !== 'GET' || !session) return null
  const answer = conversation.find(
    (item) =>
      item.kind === 'agent' &&
      item.turnId &&
      url.pathname ===
        `/api/assistant/sessions/${encodeURIComponent(session)}/turns/${encodeURIComponent(item.turnId)}/sources`
  )
  if (answer?.kind === 'agent')
    return new Response(
      JSON.stringify({
        sources: [],
        markdown: answer.text,
        answer_id: answer.itemId,
      }),
      { headers: { 'content-type': 'application/json' } }
    )
  if (url.pathname === `/api/serve/sessions/${encodeURIComponent(session)}/runtime/reconfigure`)
    return new Response(null, { status: 204 })
  if (
    url.pathname === MATERIAL_FINALIZATIONS_ROUTE &&
    url.searchParams.get('session_id') === session &&
    [project.id, project.path].includes(url.searchParams.get('project') ?? '')
  )
    return new Response(JSON.stringify({ entries: [], next_cursor: null }), {
      headers: { 'content-type': 'application/json' },
    })
  return null
}

export function exampleSectionCode(source: string, id: string): string {
  const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = new RegExp(
    `<section\\s+className=\\{exampleSectionClass\\('${escaped}', activeExample\\)\\}\\s+id="${escaped}"\\s*>`
  ).exec(source)
  const sectionStart = match?.index ?? -1
  if (sectionStart < 0) return ''
  const indentation = source.slice(source.lastIndexOf('\n', sectionStart) + 1, sectionStart)
  const afterStart = source.indexOf('\n', sectionStart + (match?.[0].length ?? 0))
  const sectionEnd = source.indexOf(`\n${indentation}</section>`, sectionStart)
  if (afterStart < 0 || sectionEnd < 0) return ''
  const lines = source
    .slice(afterStart + 1, sectionEnd)
    .replace(/\n\s*<CodePreview[^>]*\/>/g, '')
    .split('\n')
  const nonEmptyLines = lines.filter((line) => line.trim())
  const minIndent = nonEmptyLines.reduce(
    (minimum, line) => Math.min(minimum, line.match(/^\s*/)?.[0].length ?? 0),
    Number.POSITIVE_INFINITY
  )
  return lines
    .map((line) => line.slice(Number.isFinite(minIndent) ? minIndent : 0))
    .join('\n')
    .trim()
}
