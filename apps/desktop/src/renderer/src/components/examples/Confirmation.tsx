import { useState, type JSX, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { RotateCcw } from 'lucide-react'
import { ConfirmationCard } from '../primitive/Confirmation'
import { LiteratureAuthorizationCard } from '../../features/literature/Scope'
import { Button, IconButton, ScrollArea, Tabs, TabsList, TabsTrigger } from '../ui'
import { ExampleCode } from './Showcase'

const CONFIRMATION_VARIANTS = [
  { value: 'normal', labelKey: 'confirmation.normal', descriptionKey: 'confirmation.usage.normal' },
  { value: 'high', labelKey: 'confirmation.high', descriptionKey: 'confirmation.usage.high' },
  {
    value: 'details',
    labelKey: 'confirmation.details',
    descriptionKey: 'confirmation.usage.details',
  },
  {
    value: 'selection',
    labelKey: 'confirmation.selection',
    descriptionKey: 'confirmation.usage.selection',
  },
  { value: 'custom', labelKey: 'confirmation.custom', descriptionKey: 'confirmation.usage.custom' },
] as const
type ConfirmationVariant = (typeof CONFIRMATION_VARIANTS)[number]['value']
const SAMPLE_PAPERS = ['paper-a', 'paper-b', 'paper-c'] as const
const SAMPLE_PATH = '~/Documents/组会材料/研究简报.md'

export function ConfirmationExample({
  reference,
}: {
  reference?: (selected: () => string[], code: string) => ReactNode
}): JSX.Element {
  const { t } = useTranslation('examples')
  const [variant, setVariant] = useState<ConfirmationVariant>('normal')
  const [mode, setMode] = useState('preview')
  const [open, setOpen] = useState(true)
  const [expanded, setExpanded] = useState(false)
  const [selected, setSelected] = useState<string[]>([...SAMPLE_PAPERS])
  const reset = (): void => {
    setOpen(true)
    setExpanded(false)
    setSelected([...SAMPLE_PAPERS])
  }
  const papers = SAMPLE_PAPERS.map((id, index) => ({
    id,
    label: t('confirmation.paper', { index: index + 1 }),
  }))
  const cardProps = {
    compact: variant === 'custom',
    title: t(variant === 'custom' ? 'confirmation.fileTitle' : 'authorization.title'),
    description:
      variant === 'custom'
        ? t('confirmation.fileDescription')
        : t('authorization.command', { command: 'echo preview' }),
    risk: variant === 'high' ? ('high' as const) : ('normal' as const),
    allowLabel: t(variant === 'custom' ? 'confirmation.fileAllow' : 'authorization.allow'),
    denyLabel: t('authorization.deny'),
    ...(variant === 'custom' || variant === 'details'
      ? {
          details: [
            { id: 'path', label: t('confirmation.path'), value: SAMPLE_PATH, highlighted: true },
            { id: 'operation', label: t('confirmation.operation'), value: t('confirmation.write') },
            { id: 'scope', label: t('confirmation.scope'), value: t('confirmation.currentScope') },
          ],
        }
      : {}),
  }
  const code =
    variant === 'selection'
      ? `import { useState } from 'react'
import { LiteratureAuthorizationCard } from '../../features/literature/Scope'

export function Example() {
  const [open, setOpen] = useState(true)
  const [expanded, setExpanded] = useState(false)
  const [selected, setSelected] = useState<string[]>(${JSON.stringify(SAMPLE_PAPERS)})
  return open ? (
    <LiteratureAuthorizationCard
      selectable
      papers={${JSON.stringify(papers, null, 2).replaceAll('\n', '\n      ')}}
      selectedPaperIds={selected}
      expanded={expanded}
      onExpandedChange={setExpanded}
      onSelectionChange={setSelected}
      onAllow={() => setOpen(false)}
      onDeny={() => setOpen(false)}
    />
  ) : null
}`
      : `import { useState } from 'react'
import { ConfirmationCard } from '../primitive/Confirmation'

export function Example() {
  const [open, setOpen] = useState(true)
  return (
    <ConfirmationCard
      {...${JSON.stringify(cardProps, null, 2).replaceAll('\n', '\n      ')}}
      open={open}
      onAllow={() => setOpen(false)}
      onDeny={() => setOpen(false)}
    />
  )
}`
  return (
    <div className="grid min-w-0 gap-[var(--vds-space-4)]">
      <div
        className="flex flex-wrap items-center gap-[var(--vds-space-2)]"
        role="group"
        aria-label={t('confirmation.variants')}
      >
        {CONFIRMATION_VARIANTS.map(({ value, labelKey }) => (
          <Button
            key={value}
            size="sm"
            variant={variant === value ? 'primary' : 'outline'}
            aria-pressed={variant === value}
            onClick={() => {
              setVariant(value)
              reset()
            }}
          >
            {t(labelKey)}
          </Button>
        ))}
        <Tabs className="ml-auto w-fit shrink-0" value={mode} onValueChange={setMode}>
          <TabsList aria-label={t('shell.preview')}>
            <TabsTrigger value="preview">{t('shell.preview')}</TabsTrigger>
            <TabsTrigger value="code">{t('shell.code')}</TabsTrigger>
          </TabsList>
        </Tabs>
      </div>
      <p className="m-0 text-[length:var(--vds-font-body-lv2)] leading-[var(--vds-lh-body-lv2)] text-[var(--vds-text-primary)]">
        {t(CONFIRMATION_VARIANTS.find(({ value }) => value === variant)!.descriptionKey)}
      </p>
      <div className="group/confirmation-stage relative grid h-[var(--vds-confirmation-example-height)] min-h-[var(--vds-component-preview-height)] min-w-0 grid-rows-[minmax(0,1fr)] justify-items-center overflow-hidden rounded-[var(--vds-radius-4)] border border-[var(--vds-divider-default)] bg-[var(--vds-bg-page)] p-[var(--vds-space-4)] pb-[calc(var(--vds-control-height-sm)+var(--vds-space-4))]">
        <ScrollArea
          overlay
          className="h-full min-h-0 w-full min-w-0 max-w-4xl overflow-hidden"
          viewportClassName="h-full max-h-full min-h-0 overscroll-contain"
          viewportProps={{
            'data-testid': 'confirmation-example-scroll',
            'aria-label': t('shell.preview'),
          }}
        >
          <div className="grid min-h-full content-center justify-items-center [&>div]:w-full [&>div]:max-w-[var(--vds-conversation-content-width)]">
            {mode === 'code' && <ExampleCode code={code} />}
            {mode === 'preview' && open && variant === 'selection' && (
              <LiteratureAuthorizationCard
                selectable
                papers={papers}
                selectedPaperIds={selected}
                expanded={expanded}
                onExpandedChange={setExpanded}
                onSelectionChange={setSelected}
                onAllow={() => setOpen(false)}
                onDeny={() => setOpen(false)}
              />
            )}
            {mode === 'preview' && variant !== 'selection' && (
              <ConfirmationCard
                {...cardProps}
                open={open}
                onAllow={() => setOpen(false)}
                onDeny={() => setOpen(false)}
              />
            )}
            {mode === 'preview' && !open && (
              <p
                role="status"
                className="m-0 text-[length:var(--vds-font-body-lv1)] text-[var(--vds-text-tertiary)]"
              >
                {t('confirmation.finished')}
              </p>
            )}
          </div>
        </ScrollArea>
        <div className="pointer-events-none absolute bottom-[var(--vds-space-2)] right-[var(--vds-space-2)] z-[var(--vds-z-local-control)] flex items-center gap-[var(--vds-space-2)] opacity-0 group-hover/confirmation-stage:pointer-events-auto group-hover/confirmation-stage:opacity-[var(--vds-opacity-full)] group-focus-within/confirmation-stage:pointer-events-auto group-focus-within/confirmation-stage:opacity-[var(--vds-opacity-full)]">
          {reference?.(
            () => [t(CONFIRMATION_VARIANTS.find(({ value }) => value === variant)!.labelKey)],
            code
          )}
          <IconButton
            size="sm"
            variant="outline"
            label={t('authorization.reset')}
            icon={<RotateCcw />}
            onClick={reset}
          />
        </div>
      </div>
    </div>
  )
}
