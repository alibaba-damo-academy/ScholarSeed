import { useState, type JSX, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Alert, Button, Switch } from '../ui'
import { instanceCode, type SceneReference } from './Scene'
import { ExampleCategories, ExampleChoice, ExampleControls, ExampleGrid } from './Example'
import type { RecordContent, RecordStatus, RecordOutcome } from './tools'
import { PROCESS_LABELS } from './tools'
const ALERT_KEYS = {
  info: {
    titleKey: 'processTemplate.alert.info.title',
    descriptionKey: 'processTemplate.alert.info.description',
    actionKey: 'processTemplate.alert.info.action',
  },
  warning: {
    titleKey: 'processTemplate.alert.warning.title',
    descriptionKey: 'processTemplate.alert.warning.description',
    actionKey: 'processTemplate.alert.warning.action',
  },
  error: {
    titleKey: 'processTemplate.alert.error.title',
    descriptionKey: 'processTemplate.alert.error.description',
    actionKey: 'processTemplate.alert.error.action',
  },
} as const

export interface ProcessingOptions {
  content: RecordContent
  status: RecordStatus
  outcome: RecordOutcome
}
const contents = ['tool', 'authorization', 'clarification', 'compression', 'search'] as const
const plans = ['running', 'completed', 'paused', 'failed'] as const
const tones = ['info', 'warning', 'error'] as const

export function ProcessingSample({
  kind,
  scene = 'info',
  withAction = true,
}: {
  kind: 'exceptions'
  scene?: string
  withAction?: boolean
}): JSX.Element {
  const { t } = useTranslation('examples')
  const [retrying, setRetrying] = useState(false)
  const tone = scene === 'warning' ? 'warning' : scene === 'error' ? 'error' : 'info'
  return (
    <Alert
      data-testid="processing-alert"
      data-kind={kind}
      tone={tone}
      layout="stacked"
      title={t(ALERT_KEYS[tone].titleKey)}
      description={t(ALERT_KEYS[tone].descriptionKey)}
      action={
        withAction ? (
          <Button
            size="sm"
            variant="outline"
            loading={retrying}
            disabled={retrying}
            onClick={() => setRetrying(true)}
          >
            {retrying ? t('alerts.retrying') : t(ALERT_KEYS[tone].actionKey)}
          </Button>
        ) : undefined
      }
    />
  )
}

export function ProcessingScenes({
  kind,
  reference,
  renderMaterial,
}: {
  kind: 'tools' | 'plan' | 'exceptions'
  reference?: SceneReference
  renderMaterial: (kind: 'tools' | 'plan', scene: string, options: ProcessingOptions) => ReactNode
}): JSX.Element {
  const { t } = useTranslation('examples')
  const [revision, setRevision] = useState(0)
  const [status, setStatus] = useState<RecordStatus>('success')
  const [outcome, setOutcome] = useState<RecordOutcome>('completed')
  const [withAction, setWithAction] = useState(true)
  const category = kind === 'tools' ? 'content' : kind === 'plan' ? 'execution' : 'feedback'
  const items = kind === 'tools' ? contents : kind === 'plan' ? plans : tones
  return (
    <ExampleCategories
      label={t('contextExamples.categories')}
      value={category}
      options={[{ value: category, label: t(PROCESS_LABELS[category].labelKey) }]}
      onChange={() => {}}
    >
      <ExampleControls
        onReset={() => {
          setStatus('success')
          setOutcome('completed')
          setWithAction(true)
          setRevision((v) => v + 1)
        }}
      >
        {kind === 'tools' && (
          <>
            <ExampleChoice
              label={t('processTemplate.status')}
              value={status}
              options={(['success', 'error', 'expired'] as const).map((value) => ({
                value,
                label: t(PROCESS_LABELS[value].labelKey),
              }))}
              onChange={(value) => setStatus(value as RecordStatus)}
            />
            <ExampleChoice
              label={t('processTemplate.execution')}
              value={outcome}
              options={(['completed', 'interrupted', 'failed'] as const).map((value) => ({
                value,
                label: t(PROCESS_LABELS[value].labelKey),
              }))}
              onChange={(value) => setOutcome(value as RecordOutcome)}
            />
          </>
        )}
        {kind === 'exceptions' && (
          <label className="flex items-center gap-[var(--vds-space-2)] text-[length:var(--vds-font-body-lv2)] text-[var(--vds-text-secondary)]">
            <span>{t('processTemplate.withAction')}</span>
            <Switch
              checked={withAction}
              onCheckedChange={setWithAction}
              label={t('processTemplate.withAction')}
            />
          </label>
        )}
      </ExampleControls>
      <ExampleGrid
        examples={items.map((item) => {
          const options = { content: item as RecordContent, status, outcome }
          const props =
            kind === 'exceptions'
              ? { kind, scene: item, withAction }
              : {
                  material: kind,
                  initialState: kind === 'plan' ? item : 'completed',
                  compact: true,
                  ...(kind === 'tools' ? { recordOptions: options } : {}),
                }
          const code = instanceCode(
            kind === 'exceptions' ? 'ProcessingSample' : 'ConversationMaterialExample',
            kind === 'exceptions' ? './Processing' : './ComponentsPage',
            props
          )
          const title =
            item === 'error' && kind === 'exceptions'
              ? t('processingPreview.labels.error')
              : t(PROCESS_LABELS[item].labelKey)
          return {
            id: item,
            title,
            code,
            fullWidth: kind !== 'plan',
            reference: reference?.(() => [title], code),
            preview: (
              <div key={`${item}-${status}-${outcome}-${withAction}-${revision}`}>
                {kind === 'exceptions' ? (
                  <ProcessingSample kind="exceptions" scene={item} withAction={withAction} />
                ) : (
                  renderMaterial(kind, kind === 'plan' ? item : 'completed', options)
                )}
              </div>
            ),
          }
        })}
      />
    </ExampleCategories>
  )
}
