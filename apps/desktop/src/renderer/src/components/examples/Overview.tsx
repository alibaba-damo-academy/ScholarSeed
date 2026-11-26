import { useState, type JSX } from 'react'
import { useTranslation } from 'react-i18next'
import { Timer, FileText, BookOpen, Brain } from 'lucide-react'
import {
  Button,
  EllipsisText,
  ScrollArea,
  Switch,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '../ui'
import {
  OverviewGroup,
  OverviewSection,
  OVERVIEW_CARD_CLASS,
  OVERVIEW_ROW_CLASS,
} from '../business/SessionArtifacts'
import {
  ExampleCategories,
  ExampleChoice,
  ExampleCompositions,
  ExampleControls,
  ExampleGrid,
} from './Example'
import { instanceCode } from './Scene'
import { PROCESS_LABELS } from './tools'

const types = ['schedule', 'sources', 'artifacts', 'memory'] as const
type OverviewType = (typeof types)[number]
type OverviewState = 'normal' | 'overflow' | 'empty'
const icons = { schedule: Timer, sources: BookOpen, artifacts: FileText, memory: Brain }
const OVERVIEW_KEYS = {
  schedule: [
    'processTemplate.overviewRows.schedule.item0',
    'processTemplate.overviewRows.schedule.item1',
    'processTemplate.overviewRows.schedule.item2',
    'processTemplate.overviewRows.schedule.item3',
    'processTemplate.overviewRows.schedule.item4',
    'processTemplate.overviewRows.schedule.item5',
    'processTemplate.overviewRows.schedule.item6',
  ],
  sources: [
    'processTemplate.overviewRows.sources.item0',
    'processTemplate.overviewRows.sources.item1',
    'processTemplate.overviewRows.sources.item2',
    'processTemplate.overviewRows.sources.item3',
    'processTemplate.overviewRows.sources.item4',
    'processTemplate.overviewRows.sources.item5',
    'processTemplate.overviewRows.sources.item6',
  ],
  artifacts: [
    'processTemplate.overviewRows.artifacts.item0',
    'processTemplate.overviewRows.artifacts.item1',
    'processTemplate.overviewRows.artifacts.item2',
    'processTemplate.overviewRows.artifacts.item3',
    'processTemplate.overviewRows.artifacts.item4',
    'processTemplate.overviewRows.artifacts.item5',
    'processTemplate.overviewRows.artifacts.item6',
  ],
  memory: [
    'processTemplate.overviewRows.memory.item0',
    'processTemplate.overviewRows.memory.item1',
    'processTemplate.overviewRows.memory.item2',
    'processTemplate.overviewRows.memory.item3',
    'processTemplate.overviewRows.memory.item4',
    'processTemplate.overviewRows.memory.item5',
    'processTemplate.overviewRows.memory.item6',
  ],
} as const
const ignore = (): void => undefined

export function OverviewSample({
  type = 'all',
  state = 'normal',
}: {
  type?: OverviewType | 'all'
  state?: OverviewState
}): JSX.Element {
  const { t } = useTranslation('examples')
  const [selected, setSelected] = useState<string | null>(null)
  const [enabled, setEnabled] = useState(true)
  const groups = type === 'all' ? types : [type]
  return (
    <div
      className="mx-auto w-[var(--vds-task-overview-width)] max-w-full"
      data-testid="overview-sample"
      data-state={state}
    >
      <ScrollArea
        overlay
        shadow="auto"
        className="max-h-[var(--vds-task-overview-max-height)]"
        verticalControls={{
          previous: t('overview.scrollUp', { ns: 'components' }),
          next: t('overview.scrollDown', { ns: 'components' }),
          variant: 'image',
        }}
        viewportProps={{ 'aria-label': t('processTemplate.fullOverview') }}
      >
        <div className="grid gap-[var(--vds-space-1)] py-[var(--vds-space-2)]">
          {groups.map((kind) => {
            const Icon = icons[kind]
            const rows = OVERVIEW_KEYS[kind].map((key) => t(key))
            const visible =
              state === 'empty'
                ? []
                : state === 'overflow'
                  ? rows
                  : rows.slice(0, kind === 'schedule' ? 1 : 3)
            return (
              <section key={kind} className={OVERVIEW_CARD_CLASS} data-overview-kind={kind}>
                <OverviewSection
                  title={t(PROCESS_LABELS[kind].labelKey)}
                  defaultOpen
                  sectionGap="roomy"
                >
                  {kind === 'schedule' && visible.length > 0 && (
                    <Switch
                      checked={enabled}
                      onCheckedChange={setEnabled}
                      label={t('processTemplate.schedule')}
                    />
                  )}
                  <OverviewGroup
                    title={t(PROCESS_LABELS[kind].labelKey)}
                    showCount
                    items={visible.map((label) => (
                      <Button
                        unstyled
                        key={label}
                        className={OVERVIEW_ROW_CLASS}
                        onClick={() => setSelected(label)}
                      >
                        <Icon aria-hidden />
                        <EllipsisText wrapperClassName="min-w-0 flex-1" tooltipPortalled>
                          {label}
                        </EllipsisText>
                      </Button>
                    ))}
                  />
                </OverviewSection>
              </section>
            )
          })}
        </div>
      </ScrollArea>
      <Dialog
        open={selected !== null}
        onOpenChange={(open) => {
          if (!open) setSelected(null)
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{selected}</DialogTitle>
          </DialogHeader>
          <p>{t('processTemplate.sampleNotice')}</p>
        </DialogContent>
      </Dialog>
    </div>
  )
}

export function OverviewScenes(): JSX.Element {
  const { t } = useTranslation('examples')
  const [state, setState] = useState<OverviewState>('normal')
  const [revision, setRevision] = useState(0)
  const example = (type: OverviewType | 'all') => ({
    id: type,
    title: type === 'all' ? t('processTemplate.fullOverview') : t(PROCESS_LABELS[type].labelKey),
    code: instanceCode('OverviewSample', './Overview', { type, state }),
    preview: <OverviewSample key={`${type}-${state}-${revision}`} type={type} state={state} />,
  })
  return (
    <div className="grid min-w-0 gap-[var(--vds-space-8)]">
      <ExampleCategories
        label={t('contextExamples.categories')}
        value="type"
        onChange={ignore}
        options={[{ value: 'type', label: t('processTemplate.overviewType') }]}
      >
        <ExampleControls
          onReset={() => {
            setState('normal')
            setRevision((v) => v + 1)
          }}
        >
          <ExampleChoice
            label={t('processTemplate.display')}
            value={state}
            options={(['normal', 'overflow', 'empty'] as const).map((value) => ({
              value,
              label: t(PROCESS_LABELS[value].labelKey),
            }))}
            onChange={(value) => setState(value as OverviewState)}
          />
        </ExampleControls>
        <ExampleGrid examples={types.map(example)} />
      </ExampleCategories>
      <ExampleCompositions examples={[{ ...example('all'), fullWidth: true }]} />
    </div>
  )
}
