import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Badge,
  BadgeDot,
  Tag,
  Label,
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
  type BadgeVariantsOptions,
  type TagTone,
} from '../ui'
import { AtomicScenes, type AtomicVariant } from './Atomic'
import type { SceneReference } from './Scene'
import source from './Marks.tsx?raw'

function Choice({
  label,
  value,
  options,
  onChange,
}: {
  label: string
  value: string
  options: { value: string; label: string }[]
  onChange: (value: string) => void
}): ReactNode {
  return (
    <div className="grid w-fit gap-[var(--vds-space-2)]">
      <Label>{label}</Label>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger className="!w-auto !min-w-0" aria-label={label}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent sizing="content">
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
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
  const [variant, setVariant] = useState<NonNullable<BadgeVariantsOptions['variant']>>('default')
  const [tone, setTone] = useState<TagTone>('brand')
  const [compact, setCompact] = useState(false)
  const [visible, setVisible] = useState(true)
  const [dot, setDot] = useState<'danger' | 'neutral'>('danger')
  const appearances = [
    { value: 'default', label: t('elements.badgeDefault') },
    { value: 'secondary', label: t('elements.badgeSecondary') },
    { value: 'outline', label: t('elements.badgeOutline') },
    { value: 'destructive', label: t('elements.important') },
  ] as const
  const tones = [
    { value: 'brand', label: t('elements.brand') },
    { value: 'success', label: t('elements.success') },
    { value: 'warning', label: t('elements.caution') },
    { value: 'danger', label: t('elements.error') },
    { value: 'neutral', label: t('elements.badgeDefault') },
  ] as const
  const size = (
    <Choice
      label={t('buttonPreview.controls.size')}
      value={compact ? 'small' : 'default'}
      onChange={(value) => setCompact(value === 'small')}
      options={[
        { value: 'default', label: t('atomicPreview.dimensions.standard') },
        { value: 'small', label: t('atomicPreview.dimensions.small') },
      ]}
    />
  )
  const appearance = (
    <Choice
      label={t('atomicPreview.marks.appearance')}
      value={variant}
      onChange={(value) =>
        setVariant(appearances.find((item) => item.value === value)?.value ?? 'default')
      }
      options={[...appearances]}
    />
  )
  const color = (
    <Choice
      label={t('atomicPreview.marks.tone')}
      value={tone}
      onChange={(value) => setTone(tones.find((item) => item.value === value)?.value ?? 'brand')}
      options={[...tones]}
    />
  )
  const options = (children: ReactNode): ReactNode => (
    <div className="flex flex-wrap items-end gap-[var(--vds-space-4)]">{children}</div>
  )
  const variants: AtomicVariant[] =
    kind === 'tag'
      ? [
          {
            id: 'marks-tag:0',
            labelKey: 'atomicPreview.tag.v0.label',
            descriptionKey: 'atomicPreview.tag.v0.description',
            options: options(
              <>
                {appearance}
                {size}
              </>
            ),
            sample: (
              <>
                {/* atomic:marks-tag:0:start */}
                <Tag variant={variant} size={compact ? 'small' : 'default'}>
                  {t('elements.badgeDefault')}
                </Tag>
                {/* atomic:marks-tag:0:end */}
              </>
            ),
          },
          {
            id: 'marks-tag:1',
            labelKey: 'atomicPreview.tag.v1.label',
            descriptionKey: 'atomicPreview.tag.v1.description',
            options: options(
              <>
                {color}
                {size}
              </>
            ),
            sample: (
              <>
                {/* atomic:marks-tag:1:start */}
                <Tag tone={tone} size={compact ? 'small' : 'default'}>
                  {t('elements.tagOne')}
                </Tag>
                {/* atomic:marks-tag:1:end */}
              </>
            ),
          },
          {
            id: 'marks-tag:2',
            labelKey: 'atomicPreview.tag.v2.label',
            descriptionKey: 'atomicPreview.tag.v2.description',
            options: options(size),
            sample: (
              <>
                {/* atomic:marks-tag:2:start */}
                {visible && (
                  <Tag size={compact ? 'small' : 'default'} onClose={() => setVisible(false)}>
                    {t('elements.tagOne')}
                  </Tag>
                )}
                {/* atomic:marks-tag:2:end */}
              </>
            ),
          },
          {
            id: 'marks-tag:3',
            labelKey: 'atomicPreview.tag.v3.label',
            descriptionKey: 'atomicPreview.tag.v3.description',
            sample: (
              <>
                {/* atomic:marks-tag:3:start */}
                {visible && (
                  <Tag size="tab" tone="neutral" onClose={() => setVisible(false)}>
                    {t('elements.tagOne')}
                  </Tag>
                )}
                {/* atomic:marks-tag:3:end */}
              </>
            ),
          },
          {
            id: 'marks-tag:4',
            labelKey: 'atomicPreview.tag.v4.label',
            descriptionKey: 'atomicPreview.tag.v4.description',
            sample: (
              <>
                {/* atomic:marks-tag:4:start */}
                <Tag className="max-w-[180px]">{t('elements.truncated')}</Tag>
                {/* atomic:marks-tag:4:end */}
              </>
            ),
          },
        ]
      : [
          {
            id: 'marks-badge:0',
            labelKey: 'atomicPreview.badge.v0.label',
            descriptionKey: 'atomicPreview.badge.v0.description',
            options: options(
              <>
                {appearance}
                {size}
              </>
            ),
            sample: (
              <>
                {/* atomic:marks-badge:0:start */}
                <Badge variant={variant} size={compact ? 'sm' : 'md'}>
                  {t('elements.badgeDefault')}
                </Badge>
                {/* atomic:marks-badge:0:end */}
              </>
            ),
          },
          {
            id: 'marks-badge:1',
            labelKey: 'atomicPreview.badge.v1.label',
            descriptionKey: 'atomicPreview.badge.v1.description',
            options: options(
              <>
                {color}
                {size}
              </>
            ),
            sample: (
              <>
                {/* atomic:marks-badge:1:start */}
                <Badge tone={tone} size={compact ? 'sm' : 'md'}>
                  {t('elements.tagOne')}
                </Badge>
                {/* atomic:marks-badge:1:end */}
              </>
            ),
          },
          {
            id: 'marks-badge:2',
            labelKey: 'atomicPreview.badge.v2.label',
            descriptionKey: 'atomicPreview.badge.v2.description',
            options: options(
              <Choice
                label={t('atomicPreview.marks.tone')}
                value={dot}
                onChange={(value) => setDot(value === 'neutral' ? 'neutral' : 'danger')}
                options={[
                  { value: 'danger', label: t('elements.error') },
                  { value: 'neutral', label: t('elements.badgeDefault') },
                ]}
              />
            ),
            sample: (
              <>
                {/* atomic:marks-badge:2:start */}
                <BadgeDot
                  tone={dot}
                  role="img"
                  aria-label={t(dot === 'danger' ? 'elements.error' : 'elements.badgeDefault')}
                />
                {/* atomic:marks-badge:2:end */}
              </>
            ),
          },
          {
            id: 'marks-badge:3',
            labelKey: 'atomicPreview.badge.v3.label',
            descriptionKey: 'atomicPreview.badge.v3.description',
            options: options(size),
            sample: (
              <>
                {/* atomic:marks-badge:3:start */}
                {visible && (
                  <Badge
                    variant="outline"
                    size={compact ? 'sm' : 'md'}
                    onRemove={() => setVisible(false)}
                  >
                    {t('elements.tagOne')}
                  </Badge>
                )}
                {/* atomic:marks-badge:3:end */}
              </>
            ),
          },
          {
            id: 'marks-badge:4',
            labelKey: 'atomicPreview.badge.v4.label',
            descriptionKey: 'atomicPreview.badge.v4.description',
            sample: (
              <>
                {/* atomic:marks-badge:4:start */}
                <Badge className="max-w-[220px]" tone="brand">
                  {t('elements.longTag')}
                </Badge>
                {/* atomic:marks-badge:4:end */}
              </>
            ),
          },
        ]
  return (
    <AtomicScenes
      source={source}
      variants={variants}
      reference={reference}
      sampleClassName="flex min-w-0 flex-wrap items-center gap-[var(--vds-space-2)]"
      onReset={() => {
        setVariant('default')
        setTone('brand')
        setCompact(false)
        setVisible(true)
        setDot('danger')
      }}
    />
  )
}
