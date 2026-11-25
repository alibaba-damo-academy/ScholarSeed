import { useState, type JSX, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Alert, Button } from '../ui'
import { ConversationAlertExamples } from './Alert'
import { instanceCode, type SceneReference } from './Scene'
import { bilingualTitle, ExampleCard, ExampleChoice, ExampleControls, ExampleGrid } from './Example'
import { TOOL_MATERIAL_STATES, type ToolMaterialState } from './tools'

const TOOL_SCENES = {
  running: {
    id: 'running',
    labelKey: 'processingPreview.labels.running',
    descriptionKey: 'processingPreview.usage.tools.running',
  },
  streaming: {
    id: 'streaming',
    labelKey: 'processingPreview.labels.streaming',
    descriptionKey: 'processingPreview.usage.tools.streaming',
  },
  completed: {
    id: 'completed',
    labelKey: 'processingPreview.labels.completed',
    descriptionKey: 'processingPreview.usage.tools.completed',
  },
  failed: {
    id: 'failed',
    labelKey: 'conversation.statesLabel.toolFailed',
    descriptionKey: 'processingPreview.usage.tools.failed',
  },
  paused: {
    id: 'paused',
    labelKey: 'processingPreview.labels.paused',
    descriptionKey: 'processingPreview.usage.tools.paused',
  },
  search: {
    id: 'search',
    labelKey: 'processingPreview.labels.search',
    descriptionKey: 'processingPreview.usage.tools.search',
  },
} as const
const SCENES = {
  tools: TOOL_MATERIAL_STATES.map((id) => TOOL_SCENES[id]),
  plan: [
    {
      id: 'running',
      labelKey: 'processingPreview.labels.running',
      descriptionKey: 'processingPreview.usage.plan.running',
    },
    {
      id: 'completed',
      labelKey: 'processingPreview.labels.completed',
      descriptionKey: 'processingPreview.usage.plan.completed',
    },
    {
      id: 'failed',
      labelKey: 'processingPreview.labels.failed',
      descriptionKey: 'processingPreview.usage.plan.failed',
    },
  ],
  exceptions: [
    {
      id: 'info',
      labelKey: 'processingPreview.labels.info',
      descriptionKey: 'processingPreview.usage.exceptions.info',
    },
    {
      id: 'warning',
      labelKey: 'processingPreview.labels.warning',
      descriptionKey: 'processingPreview.usage.exceptions.warning',
    },
    {
      id: 'error',
      labelKey: 'processingPreview.labels.error',
      descriptionKey: 'processingPreview.usage.exceptions.error',
    },
  ],
} as const
type ProcessingKind = keyof typeof SCENES
type ProcessingScene = (typeof SCENES)[ProcessingKind][number]['id']

export function ProcessingSample({
  kind,
  scene = 'running',
}: {
  kind: 'exceptions'
  scene?: ProcessingScene
}): JSX.Element | null {
  const { t } = useTranslation('examples')
  const [retrying, setRetrying] = useState(false)
  if (kind === 'exceptions') {
    const tone = scene === 'warning' ? 'warning' : scene === 'error' ? 'error' : 'info'
    if (tone !== 'error')
      return (
        <div className="grid gap-[var(--vds-space-3)]">
          <ConversationAlertExamples tone={tone} />
        </div>
      )
    return (
      <Alert
        data-testid="processing-alert"
        tone={tone}
        layout="stacked"
        title={t('processingPreview.alerts.error.title')}
        description={t('processingPreview.alerts.error.description')}
        action={
          <Button
            size="sm"
            variant="outline"
            loading={retrying}
            disabled={retrying}
            onClick={() => setRetrying(true)}
          >
            {retrying ? t('alerts.retrying') : t('processingPreview.alerts.error.action')}
          </Button>
        }
      />
    )
  }
  return null
}

export function ProcessingScenes({
  kind,
  reference,
  renderMaterial,
}: {
  kind: ProcessingKind
  reference?: SceneReference
  renderMaterial: (kind: 'tools' | 'plan', scene: ToolMaterialState) => ReactNode
}): JSX.Element {
  const { t } = useTranslation('examples')
  const [scene, setScene] = useState<ProcessingScene>(SCENES[kind][0].id)
  const [revision, setRevision] = useState(0)
  const selected = SCENES[kind].find((item) => item.id === scene) ?? SCENES[kind][0]
  const title = bilingualTitle(t(selected.labelKey), t(selected.labelKey, { lng: 'en' }))
  const toolScene = TOOL_MATERIAL_STATES.find((value) => value === scene) ?? TOOL_MATERIAL_STATES[0]
  const code = instanceCode('ConversationMaterialExample', './ComponentsPage', {
    material: kind,
    initialState: toolScene,
    compact: true,
  })
  return (
    <div className="grid min-w-0 gap-[var(--vds-space-4)]">
      <ExampleControls
        onReset={() => {
          setScene(SCENES[kind][0].id)
          setRevision((value) => value + 1)
        }}
      >
        {kind !== 'exceptions' && (
          <ExampleChoice
            label={t('buttonPreview.controls.state')}
            value={scene}
            options={SCENES[kind].map((item) => ({ value: item.id, label: t(item.labelKey) }))}
            onChange={(value) => {
              const item = SCENES[kind].find((item) => item.id === value)
              if (item) setScene(item.id)
            }}
          />
        )}
      </ExampleControls>
      {kind === 'exceptions' ? (
        <ExampleGrid
          examples={SCENES.exceptions.map((item) => {
            const title = bilingualTitle(t(item.labelKey), t(item.labelKey, { lng: 'en' }))
            const code = instanceCode('ProcessingSample', './Processing', { kind, scene: item.id })
            return {
              id: item.id,
              title,
              description: t(item.descriptionKey),
              code,
              wide: true,
              reference: reference?.(() => [title], code),
              preview: <ProcessingSample key={revision} kind={kind} scene={item.id} />,
            }
          })}
        />
      ) : (
        <ExampleCard
          example={{
            id: scene,
            title,
            description: t(selected.descriptionKey),
            code,
            reference: reference?.(() => [title], code),
            preview: (
              <div key={`${kind}-${scene}-${revision}`}>{renderMaterial(kind, toolScene)}</div>
            ),
          }}
        />
      )}
    </div>
  )
}
