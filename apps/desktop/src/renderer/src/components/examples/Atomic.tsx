import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { ParseKeys } from 'i18next'
import { Button } from '../ui'
import { Scene, type SceneReference } from './Scene'
import pageSource from './ComponentsPage.tsx?raw'

function atomicCode(id: string, source: string): string {
  const start = `{/* atomic:${id}:start */}`
  const end = `{/* atomic:${id}:end */}`
  const offset = source.indexOf(start)
  const endOffset = source.indexOf(end, offset)
  if (offset < 0 || endOffset < 0) throw new Error(`Atomic example source missing: ${id}`)
  return source.slice(offset + start.length, endOffset).trim()
}

export interface AtomicVariant {
  id: string
  labelKey: Extract<ParseKeys<'examples'>, `atomicPreview.${string}.label`>
  descriptionKey: Extract<ParseKeys<'examples'>, `atomicPreview.${string}.description`>
  sample: ReactNode
  options?: ReactNode
}

export function AtomicScenes({
  variants,
  reference,
  onReset,
  source = pageSource,
  sampleClassName = 'grid min-w-0 gap-[var(--vds-space-4)]',
}: {
  variants: AtomicVariant[]
  reference?: SceneReference
  onReset?: () => void
  source?: string
  sampleClassName?: string
}): ReactNode {
  const { t } = useTranslation('examples')
  const [index, setIndex] = useState(0)
  const [revision, setRevision] = useState(0)
  const selected = variants[index] ?? variants[0]
  return (
    <Scene
      tabsInHeader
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
              variant={position === index ? 'primary' : 'outline'}
              aria-pressed={position === index}
              onClick={() => setIndex(position)}
            >
              {t(variant.labelKey)}
            </Button>
          ))}
        </div>
      }
      description={t(selected.descriptionKey)}
      label={t(selected.labelKey)}
      code={atomicCode(selected.id, source)}
      reference={reference}
      options={selected.options}
      onReset={() => {
        onReset?.()
        setRevision((value) => value + 1)
      }}
      testId="atomic-scene"
    >
      <div key={selected.id + revision} className={sampleClassName}>
        {selected.sample}
      </div>
    </Scene>
  )
}
