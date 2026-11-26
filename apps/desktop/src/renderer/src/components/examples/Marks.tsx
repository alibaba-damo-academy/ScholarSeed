import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { ParseKeys } from 'i18next'
import {
  Badge,
  BadgeDot,
  Tag,
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
  type TagTone,
} from '../ui'
import { ExampleChoice, ExampleControls, ExampleGrid } from './Example'
import { instanceCode, type SceneReference } from './Scene'

const APPEARANCES = ['default', 'secondary', 'outline', 'destructive'] as const
type Appearance = (typeof APPEARANCES)[number]
const TONES = ['brand', 'success', 'warning', 'danger', 'neutral'] as const
const LABELS = {
  default: 'elements.badgeDefault',
  secondary: 'elements.badgeSecondary',
  outline: 'elements.badgeOutline',
  destructive: 'elements.important',
  brand: 'elements.brand',
  success: 'elements.success',
  warning: 'elements.caution',
  danger: 'elements.error',
  neutral: 'elements.badgeDefault',
} as const

export function MarkSample({
  kind,
  variant,
  appearance = 'default',
  tone = 'brand',
  size = 'default',
  dot = 'danger',
}: {
  kind: 'tag' | 'badge'
  variant: number
  appearance?: Appearance
  tone?: TagTone
  size?: 'small' | 'default'
  dot?: 'danger' | 'neutral'
}): ReactNode {
  const { t } = useTranslation('examples')
  const [visible, setVisible] = useState(true)
  const label = t(
    variant === 4 ? (kind === 'tag' ? 'elements.truncated' : 'elements.longTag') : 'elements.tagOne'
  )
  if (kind === 'badge' && variant === 2)
    return <BadgeDot tone={dot} role="img" aria-label={t(LABELS[dot])} />
  if (!visible) return null
  if (kind === 'tag')
    return (
      <Tag
        variant={variant === 0 ? appearance : undefined}
        tone={variant === 1 ? tone : variant === 3 ? 'neutral' : undefined}
        size={variant === 3 ? 'tab' : size}
        onClose={variant === 2 || variant === 3 ? () => setVisible(false) : undefined}
        className={variant === 4 ? 'max-w-full' : undefined}
      >
        {variant === 0 ? t('elements.badgeDefault') : label}
      </Tag>
    )
  return (
    <Badge
      variant={variant === 0 ? appearance : variant === 3 ? 'outline' : undefined}
      tone={variant === 1 ? tone : variant === 4 ? 'brand' : undefined}
      size={size === 'small' ? 'sm' : 'md'}
      onRemove={variant === 3 ? () => setVisible(false) : undefined}
      className={variant === 4 ? 'max-w-full' : undefined}
    >
      {variant === 0 ? t('elements.badgeDefault') : label}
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
  const [appearance, setAppearance] = useState<Appearance>('default')
  const [tone, setTone] = useState<TagTone>('brand')
  const [size, setSize] = useState<'small' | 'default'>('default')
  const [dot, setDot] = useState<'danger' | 'neutral'>('danger')
  const [revision, setRevision] = useState(0)
  const choice = (
    label: string,
    value: string,
    values: readonly string[],
    onChange: (value: string) => void
  ) => (
    <div className="flex items-center gap-[var(--vds-space-2)]">
      <span>{label}</span>
      <Select size="sm" value={value} onValueChange={onChange}>
        <SelectTrigger aria-label={label}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {values.map((value) => (
            <SelectItem key={value} value={value}>
              {t(LABELS[value as keyof typeof LABELS])}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
  return (
    <div className="grid min-w-0 gap-[var(--vds-space-4)]">
      <ExampleControls
        onReset={() => {
          setAppearance('default')
          setTone('brand')
          setSize('default')
          setDot('danger')
          setRevision((value) => value + 1)
        }}
      >
        <ExampleChoice
          label={t('buttonPreview.controls.size')}
          value={size}
          options={[
            { value: 'small', label: t('atomicPreview.dimensions.small') },
            { value: 'default', label: t('atomicPreview.dimensions.standard') },
          ]}
          onChange={(value) => setSize(value === 'small' ? 'small' : 'default')}
        />
        {choice(t('atomicPreview.marks.appearance'), appearance, APPEARANCES, (value) =>
          setAppearance(APPEARANCES.find((item) => item === value) ?? 'default')
        )}
        {choice(t('atomicPreview.marks.tone'), tone, TONES, (value) =>
          setTone(TONES.find((item) => item === value) ?? 'brand')
        )}
        {kind === 'badge' &&
          choice(t('atomicPreview.badge.v2.label'), dot, ['danger', 'neutral'], (value) =>
            setDot(value === 'neutral' ? 'neutral' : 'danger')
          )}
      </ExampleControls>
      <ExampleGrid
        examples={[0, 1, 2, 3, 4].map((variant) => {
          const labelKey = `atomicPreview.${kind}.v${variant}.label` as Extract<
            ParseKeys<'examples'>,
            `atomicPreview.${string}.label`
          >
          const descriptionKey = `atomicPreview.${kind}.v${variant}.description` as Extract<
            ParseKeys<'examples'>,
            `atomicPreview.${string}.description`
          >
          const title = `${t(labelKey)}/${t(labelKey, { lng: 'en' })}`
          const code = instanceCode('MarkSample', './Marks', {
            kind,
            variant,
            appearance,
            tone,
            size,
            dot,
          })
          return {
            id: `${kind}:${variant}`,
            title,
            description: t(descriptionKey),
            code,
            reference: reference?.(() => [title], code),
            preview: (
              <MarkSample
                key={revision}
                kind={kind}
                variant={variant}
                appearance={appearance}
                tone={tone}
                size={size}
                dot={dot}
              />
            ),
          }
        })}
      />
    </div>
  )
}
