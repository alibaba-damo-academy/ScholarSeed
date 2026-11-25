import { useState, type JSX } from 'react'
import { useTranslation } from 'react-i18next'
import { Bound } from '../../../../../../../packages/ui/preview/bindings.jsx'
import { contracts } from '../../../../../../../packages/ui/preview/catalog.mjs'
import { researchExamples } from '../../../../../../../packages/ui/preview/samples/research.mjs'
import { instanceCode, type SceneReference } from './Scene'
import { bilingualTitle, ExampleControls, ExampleGrid } from './Example'

type ResearchKind = 'results' | 'review'
type ResearchSurface = 'conversation' | 'sidebar'
const examples = {
  results: { name: 'Results', preset: 'many' },
  review: { name: 'Review', preset: 'agents' },
} as const
const surfaces = [
  { id: 'conversation', labelKey: 'researchPreview.conversation' },
  { id: 'sidebar', labelKey: 'researchPreview.sidebar' },
] as const
const descriptions = {
  results: {
    conversation: 'researchPreview.usage.results.conversation',
    sidebar: 'researchPreview.usage.results.sidebar',
  },
  review: {
    conversation: 'researchPreview.usage.review.conversation',
    sidebar: 'researchPreview.usage.review.sidebar',
  },
} as const
const ignoreAction = (): void => undefined

export function ResearchSample({
  kind,
  surface = 'conversation',
  onOpen,
}: {
  kind: ResearchKind
  surface?: ResearchSurface
  onOpen?: () => void
}): JSX.Element {
  const [opened, setOpened] = useState(false)
  const { name, preset } = examples[kind]
  const sample = researchExamples[name].find((item) => item.id === preset)
  if (!sample) throw new Error('research_example_missing')
  const mode = opened ? 'sidebar' : surface
  return (
    <div data-testid="research-sample" data-surface={mode} className="min-w-0">
      <Bound
        key={`${kind}-${mode}`}
        name={name}
        contract={contracts[name]}
        data={sample.data}
        surface={mode}
        onAction={ignoreAction}
        onOpenWebSource={ignoreAction}
        onOpenSidebar={() => (onOpen ? onOpen() : setOpened(true))}
      />
    </div>
  )
}

export function ResearchScenes({
  kind,
  reference,
}: {
  kind: ResearchKind
  reference?: SceneReference
}): JSX.Element {
  const { t } = useTranslation('examples')
  const [revision, setRevision] = useState(0)
  return (
    <div className="grid min-w-0 gap-[var(--vds-space-4)]">
      <ExampleControls onReset={() => setRevision((value) => value + 1)} />
      <ExampleGrid
        examples={surfaces.map((item) => {
          const title = bilingualTitle(t(item.labelKey), t(item.labelKey, { lng: 'en' }))
          const code = instanceCode('ResearchSample', './Research', { kind, surface: item.id })
          return {
            id: item.id,
            title,
            description: t(descriptions[kind][item.id]),
            code,
            wide: true,
            reference: reference?.(() => [title], code),
            preview: <ResearchSample key={revision} kind={kind} surface={item.id} />,
          }
        })}
      />
    </div>
  )
}
