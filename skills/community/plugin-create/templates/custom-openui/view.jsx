import React from 'react'
import { createRoot } from 'react-dom/client'
import { createParser } from '@openuidev/lang-core'
import { createLibrary, defineComponent, Renderer } from '@openuidev/react-lang'
import { z } from 'zod/v4'
import layout from './layout.openui'

const evidence = z.object({ label: z.string().min(1), count: z.int().nonnegative() })
const EvidenceBadge = defineComponent({
  name: 'EvidenceBadge',
  description: 'The number of cited passages in the current result.',
  props: evidence,
  component: ({ props }) => (
    <dl style={{ margin: 0, padding: '0.75rem', border: '1px solid GrayText', borderRadius: '0.5rem' }}>
      <dt>{props.label}</dt>
      <dd style={{ margin: 0, fontSize: '1.25em', fontWeight: 600 }}>{props.count}</dd>
    </dl>
  ),
})
const library = createLibrary({
  id: 'evidence-badge',
  root: EvidenceBadge.name,
  components: [EvidenceBadge],
})
const parser = createParser(library.toJSONSchema(), library.root)
const container = document.getElementById('root')
const root = createRoot(container)
document.body.style.margin = '0'

window.plugin.onState(({ data, language, theme }) => {
  const result = evidence.safeParse(data)
  const chinese = language?.startsWith('zh')
  const error = chinese ? '证据数量无法展示，请检查组件数据。' : 'Check the data for this evidence count.'
  document.documentElement.lang = language || 'en'
  document.documentElement.style.colorScheme = theme === 'dark' ? 'dark' : 'light'
  container.style.color = 'CanvasText'
  if (!result.success) {
    root.render(<p role="alert">{error}</p>)
    return
  }
  const { label, count } = result.data
  const response = `${layout.trimEnd()}\nlabel = ${JSON.stringify(label)}\ncount = ${JSON.stringify(count)}`
  const parsed = parser.parse(response)
  if (!parsed.root || parsed.meta.incomplete || parsed.meta.errors.length ||
      parsed.meta.unresolved.length || parsed.meta.orphaned.length) {
    root.render(<p role="alert">{error}</p>)
    return
  }
  root.render(<Renderer response={response} library={library} isStreaming={false} publishObservability={false} />)
})
