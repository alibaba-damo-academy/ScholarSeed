import { useState, type ReactNode } from 'react'
import { BookOpen, NotebookPen, FileText, Highlighter, ZoomIn } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import * as UI from '../ui'
import {
  ExampleCategories,
  ExampleChoice,
  ExampleCompositions,
  ExampleControls,
  ExampleGrid,
} from './Example'
import { ATOMIC_LABELS } from './atomic-copy'
import { instanceCode, type SceneReference } from './Scene'

const TOGGLE_APPEARANCES = ['primary', 'normal', 'tab'] as const
type ResearchToggleAppearance = (typeof TOGGLE_APPEARANCES)[number]

export function ResearchToggleSample({
  multiple = false,
  variant = 'normal',
  size = 'sm',
  scene = 'readerNavigation',
}: {
  multiple?: boolean
  variant?: ResearchToggleAppearance
  size?: 'sm' | 'lg'
  scene?: 'readerNavigation' | 'toolbar' | 'dateSelection'
}): ReactNode {
  const { t } = useTranslation('examples')
  const [selected, setSelected] = useState<string[]>(['0'])
  const labels =
    scene === 'dateSelection'
      ? (['today', 'week', 'month'] as const)
      : variant === 'tab'
        ? (['allResearch', 'discovery', 'design', 'analysis', 'modeling', 'experiments'] as const)
        : scene === 'toolbar'
          ? (['notes', 'view', 'zoom'] as const)
          : (['outline', 'notes', 'references'] as const)
  const icons =
    scene === 'toolbar' ? [NotebookPen, Highlighter, ZoomIn] : [BookOpen, NotebookPen, FileText]
  return (
    <UI.ToggleGroup
      type={multiple ? 'multiple' : 'single'}
      value={multiple ? selected : (selected[0] ?? '')}
      onValueChange={(value) => setSelected(typeof value === 'string' ? [value] : value)}
      variant={variant}
      size={size}
      aria-label={t(ATOMIC_LABELS[scene])}
      className="max-w-full flex-wrap"
    >
      {labels.map((label, index) => {
        const Icon = icons[index % icons.length]
        return (
          <UI.ToggleGroupItem
            key={label}
            value={String(index)}
            aria-label={t(ATOMIC_LABELS[label])}
          >
            {scene !== 'dateSelection' && variant !== 'tab' && <Icon aria-hidden />}
            {(scene === 'dateSelection' || variant !== 'normal') && t(ATOMIC_LABELS[label])}
          </UI.ToggleGroupItem>
        )
      })}
    </UI.ToggleGroup>
  )
}

export function ResearchToggleScenes({ reference }: { reference?: SceneReference }): ReactNode {
  const { t } = useTranslation('examples')
  const [variant, setVariant] = useState<ResearchToggleAppearance>('primary')
  const [multiple, setMultiple] = useState(false)
  const [size, setSize] = useState<'sm' | 'lg'>('sm')
  const [revision, setRevision] = useState(0)
  const title = t(ATOMIC_LABELS[variant])
  const props = { variant, multiple, size }
  const code = instanceCode('ResearchToggleSample', './InputExamples', props)
  return (
    <>
      <ExampleCategories
        label={t('contextExamples.categories')}
        value={variant}
        options={TOGGLE_APPEARANCES.map((value) => ({
          value,
          label: t(ATOMIC_LABELS[value]),
        }))}
        onChange={(value) =>
          setVariant(TOGGLE_APPEARANCES.find((item) => item === value) ?? 'primary')
        }
      >
        <ExampleControls
          onReset={() => {
            setVariant('primary')
            setMultiple(false)
            setSize('sm')
            setRevision((value) => value + 1)
          }}
        >
          <ExampleChoice
            label={t('atomicRevision.componentType')}
            value={multiple ? 'multiple' : 'single'}
            options={[
              { value: 'single', label: t('atomicRevision.single') },
              { value: 'multiple', label: t('atomicRevision.multipleSelection') },
            ]}
            onChange={(value) => setMultiple(value === 'multiple')}
          />
          <ExampleChoice
            label={t('buttonPreview.controls.size')}
            value={size}
            options={[
              { value: 'sm', label: t('atomicRevision.small') },
              { value: 'lg', label: t('atomicRevision.large') },
            ]}
            onChange={(value) => setSize(value === 'lg' ? 'lg' : 'sm')}
          />
        </ExampleControls>
        <ExampleGrid
          examples={[
            {
              id: variant,
              title,
              code,
              wide: true,
              reference: reference?.(() => [title], code),
              preview: (
                <ResearchToggleSample key={variant + multiple + size + revision} {...props} />
              ),
            },
          ]}
        />
      </ExampleCategories>
      <ExampleCompositions
        examples={(['toolbar', 'readerNavigation', 'dateSelection'] as const).map((scene) => ({
          id: scene,
          title: t(ATOMIC_LABELS[scene]),
          code: instanceCode('ResearchToggleSample', './InputExamples', {
            scene,
            variant: scene === 'dateSelection' ? 'tab' : 'normal',
            multiple: scene === 'toolbar',
            size,
          }),
          preview: (
            <ResearchToggleSample
              key={scene + size + revision}
              scene={scene}
              variant={scene === 'dateSelection' ? 'tab' : 'normal'}
              multiple={scene === 'toolbar'}
              size={size}
            />
          ),
        }))}
      />
    </>
  )
}

function ResearchCommands({ onSelect }: { onSelect?: (value: string) => void }): ReactNode {
  const { t } = useTranslation('examples')
  return (
    <>
      <UI.CommandInput placeholder={t('atomicRevision.commandPlaceholder')} />
      <UI.CommandList>
        <UI.CommandEmpty>{t('atomicRevision.commandEmpty')}</UI.CommandEmpty>
        <UI.CommandGroup heading={t('atomicRevision.papers')}>
          <UI.CommandItem value={t('atomicRevision.documents.rna')} onSelect={onSelect}>
            <BookOpen />
            {t('atomicRevision.documents.rna')}
          </UI.CommandItem>
          <UI.CommandItem value={t('atomicRevision.documents.spatial')} onSelect={onSelect}>
            <FileText />
            {t('atomicRevision.documents.spatial')}
          </UI.CommandItem>
        </UI.CommandGroup>
        <UI.CommandSeparator />
        <UI.CommandGroup heading={t('atomicRevision.protocols')}>
          <UI.CommandItem value={t('atomicRevision.documents.protocol')} onSelect={onSelect}>
            <NotebookPen />
            {t('atomicRevision.documents.protocol')}
          </UI.CommandItem>
        </UI.CommandGroup>
      </UI.CommandList>
    </>
  )
}

export function ResearchCommandSample({ dialog = false }: { dialog?: boolean }): ReactNode {
  const { t } = useTranslation('examples')
  const [open, setOpen] = useState(false)
  const [selected, setSelected] = useState('')
  const select = (value: string) => {
    setSelected(value)
    setOpen(false)
  }
  return (
    <div className="grid gap-[var(--vds-space-4)]">
      {dialog ? (
        <>
          <UI.Button className="w-fit" variant="outline" onClick={() => setOpen(true)}>
            {t('atomicRevision.commandOpen')}
          </UI.Button>
          <UI.Dialog open={open} onOpenChange={setOpen}>
            <UI.Portal>
              <UI.DialogContent
                className={UI.cx(UI.searchPanelClassName, '!p-0 !gap-0')}
                overlayProps={{ onPointerDown: () => setOpen(false) }}
                hideCloseButton
              >
                <UI.DialogTitle className="sr-only">
                  {t('atomicRevision.commandTitle')}
                </UI.DialogTitle>
                <UI.Command>
                  <ResearchCommands onSelect={select} />
                </UI.Command>
              </UI.DialogContent>
            </UI.Portal>
          </UI.Dialog>
        </>
      ) : (
        <UI.Command>
          <ResearchCommands onSelect={setSelected} />
        </UI.Command>
      )}
      {selected && <p role="status">{t('atomicRevision.selected', { value: selected })}</p>}
    </div>
  )
}

export function ResearchCommandScenes({ reference }: { reference?: SceneReference }): ReactNode {
  const { t } = useTranslation('examples')
  const [revision, setRevision] = useState(0)
  return (
    <>
      <ExampleControls onReset={() => setRevision((value) => value + 1)} />
      <ExampleGrid
        examples={[false, true].map((dialog) => {
          const title = t(dialog ? 'atomicRevision.commandOpen' : 'atomicRevision.commandTitle')
          const code = instanceCode('ResearchCommandSample', './InputExamples', { dialog })
          return {
            id: String(dialog),
            title,
            code,
            fullWidth: true,
            reference: reference?.(() => [title], code),
            preview: <ResearchCommandSample key={String(dialog) + revision} dialog={dialog} />,
          }
        })}
      />
    </>
  )
}
