import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { ParseKeys } from 'i18next'
import { Button } from '../ui'
import { Scene, type SceneReference } from './Scene'

export interface BusinessVariant {
  id: string
  labelKey: Extract<ParseKeys<'examples'>, `businessPreview.${string}.label`>
  descriptionKey: Extract<ParseKeys<'examples'>, `businessPreview.${string}.description`>
  sample: ReactNode
  code: string
  options?: ReactNode
}

export function BusinessScenes({
  variants,
  reference,
}: {
  variants: BusinessVariant[]
  reference?: SceneReference
}): ReactNode {
  const { t } = useTranslation('examples')
  const [index, setIndex] = useState(0)
  const [revision, setRevision] = useState(0)
  const selected = variants[index] ?? variants[0]
  return (
    <Scene
      tabsInHeader
      testId="business-scene"
      label={t(selected.labelKey)}
      description={t(selected.descriptionKey)}
      code={selected.code}
      reference={reference}
      options={selected.options}
      onReset={() => setRevision((value) => value + 1)}
      controls={
        <div
          role="group"
          aria-label={t('generalPreview.variants')}
          className="flex flex-wrap gap-[var(--vds-space-2)]"
        >
          {variants.map((variant, position) => (
            <Button
              key={variant.id}
              size="sm"
              variant={index === position ? 'primary' : 'outline'}
              aria-pressed={index === position}
              onClick={() => setIndex(position)}
            >
              {t(variant.labelKey)}
            </Button>
          ))}
        </div>
      }
    >
      <div key={`${selected.id}:${revision}`} className="min-w-0">
        {selected.sample}
      </div>
    </Scene>
  )
}
