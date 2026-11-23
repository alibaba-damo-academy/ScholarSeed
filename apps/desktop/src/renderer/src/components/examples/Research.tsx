import { useState, type JSX } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '../ui'
import { Bound } from '../../../../../../../packages/ui/preview/bindings.jsx'
import { contracts } from '../../../../../../../packages/ui/preview/catalog.mjs'
import { researchExamples } from '../../../../../../../packages/ui/preview/samples/research.mjs'
import { Scene, instanceCode, type SceneReference } from './Scene'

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
  const [surface, setSurface] = useState<ResearchSurface>('conversation')
  const [revision, setRevision] = useState(0)
  const selected = surfaces.find((item) => item.id === surface) ?? surfaces[0]
  return (
    <Scene
      label={t(selected.labelKey)}
      description={t(descriptions[kind][surface])}
      code={instanceCode('ResearchSample', './Research', { kind, surface })}
      reference={reference}
      testId="research-scene"
      onReset={() => setRevision((value) => value + 1)}
      controls={
        <div
          role="group"
          aria-label={t('researchPreview.scenes')}
          className="flex flex-wrap items-center gap-[var(--vds-space-2)]"
        >
          {surfaces.map((item) => (
            <Button
              key={item.id}
              size="sm"
              variant={surface === item.id ? 'primary' : 'outline'}
              aria-pressed={surface === item.id}
              onClick={() => setSurface(item.id)}
            >
              {t(item.labelKey)}
            </Button>
          ))}
        </div>
      }
    >
      <ResearchSample
        key={`${kind}-${surface}-${revision}`}
        kind={kind}
        surface={surface}
        onOpen={() => setSurface('sidebar')}
      />
    </Scene>
  )
}
