import { useState, type JSX, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { ConfirmationCard } from '../primitive/Confirmation'
import { LiteratureAuthorizationCard } from '../../features/literature/Scope'
import { ExampleCard, ExampleControls } from './Example'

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

function ConfirmationVariantExample({
  variant,
  reference,
}: {
  variant: ConfirmationVariant
  reference?: (selected: () => string[], code: string) => ReactNode
}): JSX.Element {
  const { t } = useTranslation('examples')
  const [open, setOpen] = useState(true)
  const [expanded, setExpanded] = useState(false)
  const [selected, setSelected] = useState<string[]>([...SAMPLE_PAPERS])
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
  const definition = CONFIRMATION_VARIANTS.find((item) => item.value === variant)!
  const title = `${t(definition.labelKey)}/${t(definition.labelKey, { lng: 'en' })}`
  return (
    <ExampleCard
      example={{
        id: variant,
        title,
        description: t(definition.descriptionKey),
        code,
        reference: reference?.(() => [title], code),
        preview: (
          <div className="min-w-0" data-testid="confirmation-example-scroll">
            {open && variant === 'selection' ? (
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
            ) : variant !== 'selection' ? (
              <ConfirmationCard
                {...cardProps}
                open={open}
                onAllow={() => setOpen(false)}
                onDeny={() => setOpen(false)}
              />
            ) : null}
            {!open && (
              <p
                role="status"
                className="m-0 text-[length:var(--vds-font-body-lv1)] text-[var(--vds-text-tertiary)]"
              >
                {t('confirmation.finished')}
              </p>
            )}
          </div>
        ),
      }}
    />
  )
}

export function ConfirmationExample({
  reference,
}: {
  reference?: (selected: () => string[], code: string) => ReactNode
}): JSX.Element {
  const [revision, setRevision] = useState(0)
  return (
    <div className="grid min-w-0 gap-[var(--vds-space-4)]">
      <ExampleControls onReset={() => setRevision((value) => value + 1)} />
      <div className="grid min-w-0 gap-[var(--vds-space-4)]">
        {CONFIRMATION_VARIANTS.map((item) => (
          <ConfirmationVariantExample
            key={`${item.value}-${revision}`}
            variant={item.value}
            reference={reference}
          />
        ))}
      </div>
    </div>
  )
}
