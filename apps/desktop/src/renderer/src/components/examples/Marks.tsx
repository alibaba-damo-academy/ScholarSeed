import { useState, type ReactNode } from 'react'
import { Check, CircleAlert, Clock3, Info, LoaderCircle, Sparkles } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Badge, Card, Tag, type TagTone } from '../ui'
import {
  ExampleCategories,
  ExampleChoice,
  ExampleCompositions,
  ExampleControls,
  ExampleGrid,
} from './Example'
import { instanceCode, type SceneReference } from './Scene'

const STATUSES = [
  {
    id: 'neutral',
    tone: 'neutral',
    labelKey: 'displayRevision.neutral',
    content: 'displayRevision.notStarted',
    tag: 'displayRevision.tagNeutral',
    icon: Clock3,
  },
  {
    id: 'info',
    tone: 'info',
    labelKey: 'displayRevision.info',
    content: 'displayRevision.pending',
    tag: 'displayRevision.tagNeutral',
    icon: Info,
  },
  {
    id: 'success',
    tone: 'success',
    labelKey: 'displayRevision.success',
    content: 'displayRevision.completed',
    tag: 'displayRevision.tagSuccess',
    icon: Check,
  },
  {
    id: 'warning',
    tone: 'warning',
    labelKey: 'displayRevision.warning',
    content: 'displayRevision.confirm',
    tag: 'displayRevision.tagWarning',
    icon: CircleAlert,
  },
  {
    id: 'danger',
    tone: 'danger',
    labelKey: 'displayRevision.danger',
    content: 'displayRevision.failed',
    tag: 'displayRevision.tagDanger',
    icon: CircleAlert,
  },
  {
    id: 'loading',
    tone: 'neutral',
    labelKey: 'displayRevision.loading',
    content: 'displayRevision.processing',
    tag: 'displayRevision.tagNeutral',
    icon: LoaderCircle,
  },
  {
    id: 'brand',
    tone: 'brand',
    labelKey: 'displayRevision.brand',
    content: 'displayRevision.enhanced',
    tag: 'displayRevision.tagBrand',
    icon: Sparkles,
  },
] as const
const DISPLAYS = [
  { value: 'text', labelKey: 'displayRevision.textOnly' },
  { value: 'dot', labelKey: 'displayRevision.dotText' },
  { value: 'leading', labelKey: 'displayRevision.leading' },
  { value: 'trailing', labelKey: 'displayRevision.trailing' },
] as const
type Display = (typeof DISPLAYS)[number]['value']

export function MarkSample({
  kind,
  status = 'neutral',
  size = 'md',
  display = 'text',
  closable = false,
}: {
  kind: 'tag' | 'badge'
  status?: string
  size?: 'sm' | 'md'
  display?: Display
  closable?: boolean
}): ReactNode {
  const { t } = useTranslation('examples')
  const [visible, setVisible] = useState(true)
  const item = STATUSES.find((item) => item.id === status) ?? STATUSES[0]
  if (!visible) return null
  if (kind === 'tag')
    return (
      <Tag
        tone={(item.tone === 'info' ? 'neutral' : item.tone) as TagTone}
        size={size === 'sm' ? 'small' : 'default'}
        onClose={closable ? () => setVisible(false) : undefined}
      >
        {t(item.tag)}
      </Tag>
    )
  const Icon = item.icon
  const icon = (
    <Icon aria-hidden className={item.id === 'loading' ? 'motion-safe:animate-spin' : undefined} />
  )
  return (
    <Badge
      appearance="filled"
      tone={item.tone}
      size={size}
      className={
        size === 'sm'
          ? 'gap-[var(--vds-space-1)] [&_svg]:size-[var(--vds-icon-6)]'
          : 'gap-[var(--vds-space-1)] [&_svg]:size-[var(--vds-icon-7)]'
      }
    >
      {(display === 'leading' || item.id === 'loading') && icon}
      {display === 'dot' && item.id !== 'loading' && (
        <span aria-hidden className="size-[var(--vds-space-1)] rounded-full bg-current" />
      )}
      {t(item.content)}
      {display === 'trailing' && item.id !== 'loading' && icon}
    </Badge>
  )
}

export function MarkScenes({
  kind,
  reference,
}: {
  kind: 'tag' | 'badge'
  reference?: SceneReference
}): ReactNode {
  const { t } = useTranslation('examples')
  const [size, setSize] = useState<'sm' | 'md'>('md')
  const [display, setDisplay] = useState<Display>('text')
  const [closable, setClosable] = useState(false)
  const [revision, setRevision] = useState(0)
  const [category, setCategory] = useState('neutral')
  const statuses =
    kind === 'badge'
      ? STATUSES
      : STATUSES.filter((item) => item.id !== 'info' && item.id !== 'loading')
  const items = statuses.map((item) => {
    const title = t(item.labelKey)
    const props = { kind, status: item.id, size, display, closable }
    const code = instanceCode('MarkSample', './Marks', props)
    return {
      id: item.id,
      label: title,
      content: (
        <>
          <ExampleControls
            onReset={() => {
              setSize('md')
              setDisplay('text')
              setClosable(false)
              setRevision((value) => value + 1)
            }}
          >
            <ExampleChoice
              label={t('displayRevision.size')}
              value={size}
              options={[
                { value: 'sm', label: t('displayRevision.small') },
                { value: 'md', label: t('displayRevision.medium') },
              ]}
              onChange={(value) => setSize(value === 'sm' ? 'sm' : 'md')}
            />
            {kind === 'badge' ? (
              <ExampleChoice
                label={t('displayRevision.display')}
                value={display}
                options={DISPLAYS.map((item) => ({ value: item.value, label: t(item.labelKey) }))}
                onChange={(value) =>
                  setDisplay(DISPLAYS.find((item) => item.value === value)?.value ?? 'text')
                }
              />
            ) : (
              <ExampleChoice
                label={t('displayRevision.closable')}
                value={closable ? 'yes' : 'no'}
                options={[
                  { value: 'yes', label: t('displayRevision.yes') },
                  { value: 'no', label: t('displayRevision.no') },
                ]}
                onChange={(value) => setClosable(value === 'yes')}
              />
            )}
          </ExampleControls>
          <ExampleGrid
            examples={[
              {
                id: `${kind}:${item.id}`,
                title,
                code,
                reference: reference?.(() => [title], code),
                preview: <MarkSample key={`${item.id}-${closable}-${revision}`} {...props} />,
              },
            ]}
          />
        </>
      ),
    }
  })
  const current = items.find((item) => item.id === category) ?? items[0]
  return (
    <>
      <ExampleCategories
        label={t(kind === 'badge' ? 'displayRevision.status' : 'displayRevision.style')}
        value={current.id}
        options={items.map((item) => ({ value: item.id, label: item.label }))}
        onChange={setCategory}
      >
        {current.content}
      </ExampleCategories>
      {kind === 'badge' && (
        <ExampleCompositions
          examples={[
            {
              id: 'badge:composition',
              title: t('displayRevision.status'),
              fullWidth: true,
              code: instanceCode('BadgeComposition', './Marks', {}),
              preview: <BadgeComposition />,
            },
          ]}
        />
      )}
    </>
  )
}

export function BadgeComposition(): ReactNode {
  const { t } = useTranslation('examples')
  return (
    <div data-testid="badge-composition" className="grid gap-[var(--vds-space-4)]">
      {DISPLAYS.map((display) => (
        <section
          key={display.value}
          data-testid={`badge-composition-${display.value}`}
          className="grid gap-[var(--vds-space-2)]"
        >
          <h4 className="m-0 text-[length:var(--vds-font-body-lv1)] font-medium">
            {t(display.labelKey)}
          </h4>
          <div className="grid grid-cols-7 gap-[var(--vds-space-2)] max-[900px]:grid-cols-4 max-[520px]:grid-cols-2">
            {STATUSES.map((item) => (
              <Card
                key={item.id}
                variant="plain"
                padding="none"
                className="flex min-h-[calc(var(--vds-component-preview-height)/3)] flex-col items-center justify-center gap-[var(--vds-space-1)] p-[var(--vds-space-2)] !shadow-none"
              >
                <MarkSample kind="badge" status={item.id} display={display.value} />
                <span className="text-[length:var(--vds-font-body-lv1)] text-[var(--vds-text-tertiary)]">
                  {t(item.labelKey)}
                </span>
              </Card>
            ))}
          </div>
        </section>
      ))}
    </div>
  )
}
