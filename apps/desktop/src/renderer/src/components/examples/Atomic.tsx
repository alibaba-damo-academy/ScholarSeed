import { useContext, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { ParseKeys } from 'i18next'
import { instanceCode, type SceneReference } from './Scene'
import { bilingualTitle, ExampleControls, ExampleGrid } from './Example'
import { AtomicInstanceContext } from './context'
import { wideComponentExamples } from './catalog'

export interface AtomicVariant {
  id: string
  labelKey: Extract<ParseKeys<'examples'>, `atomicPreview.${string}.label`>
  descriptionKey: Extract<ParseKeys<'examples'>, `atomicPreview.${string}.description`>
  sample: ReactNode
  code?: string
  options?: ReactNode
  fullWidth?: boolean
}

export function AtomicScenes({
  variants,
  reference,
  onReset,
  controls,
  sampleClassName = 'grid min-w-0 gap-[var(--vds-space-4)]',
}: {
  variants: AtomicVariant[]
  reference?: SceneReference
  onReset?: () => void
  controls?: ReactNode
  sampleClassName?: string
}): ReactNode {
  const { t } = useTranslation('examples')
  const [revision, setRevision] = useState(0)
  const instance = useContext(AtomicInstanceContext)
  if (instance) {
    const variant = variants.find((variant) => variant.id === instance)
    return variant ? (
      <div className={sampleClassName}>
        {variant.options}
        {variant.sample}
      </div>
    ) : null
  }
  return (
    <div className="grid min-w-0 gap-[var(--vds-space-4)]" data-testid="atomic-scenes">
      <ExampleControls
        onReset={() => {
          onReset?.()
          setRevision((value) => value + 1)
        }}
      >
        {controls}
      </ExampleControls>
      <ExampleGrid
        examples={variants.map((variant) => {
          const code =
            variant.code ?? instanceCode('AtomicExample', './ComponentsPage', { id: variant.id })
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
              <div key={variant.id + revision} className={sampleClassName}>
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
