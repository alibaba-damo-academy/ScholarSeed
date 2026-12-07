import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { ParseKeys } from 'i18next'
import type { SceneReference } from './Scene'
import { bilingualTitle, ExampleControls, ExampleGrid } from './Example'
import { wideComponentExamples } from './catalog'

export interface BusinessVariant {
  id: string
  labelKey: Extract<ParseKeys<'examples'>, `businessPreview.${string}.label`>
  descriptionKey: Extract<ParseKeys<'examples'>, `businessPreview.${string}.description`>
  sample: ReactNode
  code: string
  options?: ReactNode
  fullWidth?: boolean
}

export function BusinessScenes({
  variants,
  reference,
}: {
  variants: BusinessVariant[]
  reference?: SceneReference
}): ReactNode {
  const { t } = useTranslation('examples')
  const [revision, setRevision] = useState(0)
  return (
    <div className="grid min-w-0 gap-[var(--space-4)]" data-testid="business-scenes">
      <ExampleControls
        onReset={() => {
          setRevision((value) => value + 1)
        }}
      />
      <ExampleGrid
        examples={variants.map((variant) => {
          const code = variant.code
          const title = bilingualTitle(t(variant.labelKey), t(variant.labelKey, { lng: 'en' }))
          return {
            id: variant.id,
            title,
            description: t(variant.descriptionKey),
            wide: wideComponentExamples.has(variant.id.split(':')[0]),
            fullWidth: variant.fullWidth,
            code,
            reference: reference?.(() => [title], code),
            preview: (
              <div key={variant.id + revision} className="min-w-0">
                {variant.options}
                {variant.sample}
              </div>
            ),
          }
        })}
      />
    </div>
  )
}
