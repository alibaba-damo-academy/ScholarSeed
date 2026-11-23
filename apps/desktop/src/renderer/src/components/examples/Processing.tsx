import { Fragment, useState, type JSX, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Plan, type PlanItem } from '../business/Plan'
import { Alert, Button } from '../ui'
import { ConversationAlertExamples } from './Alert'
import { Scene, instanceCode, type SceneReference } from './Scene'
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
  kind: Exclude<ProcessingKind, 'tools'>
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
  if (kind === 'plan') {
    const status = scene === 'completed' ? 'done' : scene === 'failed' ? 'failed' : 'running'
    const items: PlanItem[] = [
      { id: 'scope', content: t('business.seed.todo.scope'), status: 'done' },
      { id: 'search', content: t('business.seed.todo.search'), status },
      {
        id: 'write',
        content: t('business.seed.todo.write'),
        status: status === 'done' ? 'done' : 'todo',
      },
    ]
    return (
      <Plan
        id="example-plan"
        items={items}
        running={status === 'running'}
        summary={{
          status,
          label:
            status === 'done'
              ? t('processingPreview.planSummary.done')
              : status === 'failed'
                ? t('processingPreview.planSummary.failed')
                : t('processingPreview.planSummary.running'),
        }}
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
  const toolScene = TOOL_MATERIAL_STATES.find((value) => value === scene) ?? TOOL_MATERIAL_STATES[0]
  const selected = SCENES[kind].find((item) => item.id === scene) ?? SCENES[kind][0]
  const code =
    kind !== 'exceptions'
      ? instanceCode('ConversationMaterialExample', './ComponentsPage', {
          material: kind,
          initialState: toolScene,
          compact: true,
        })
      : instanceCode('ProcessingSample', './Processing', { kind, scene })
  return (
    <Scene
      code={code}
      label={t(selected.labelKey)}
      reference={reference}
      description={t(selected.descriptionKey)}
      onReset={() => setRevision((value) => value + 1)}
      testId="processing-scene"
      controls={
        <div
          role="group"
          aria-label={t('processingPreview.scenes')}
          className="flex flex-wrap items-center gap-[var(--vds-space-2)]"
        >
          {SCENES[kind].map((item) => (
            <Button
              key={item.id}
              size="sm"
              variant={item.id === scene ? 'primary' : 'outline'}
              aria-pressed={item.id === scene}
              onClick={() => setScene(item.id)}
            >
              {t(item.labelKey)}
            </Button>
          ))}
        </div>
      }
    >
      {kind !== 'exceptions' ? (
        <Fragment key={`${kind}-${scene}-${revision}`}>{renderMaterial(kind, toolScene)}</Fragment>
      ) : (
        <ProcessingSample key={`${kind}-${scene}-${revision}`} kind={kind} scene={scene} />
      )}
    </Scene>
  )
}
