import { useState, type JSX, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { ConfirmationCard } from '../primitive/Confirmation'
import { Message } from '../primitive/Message'
import { LiteratureAuthorizationCard } from '../../features/literature/Scope'
import { Checkbox } from '../ui'
import {
  ExampleCard,
  ExampleCategories,
  ExampleChoice,
  ExampleCompositions,
  ExampleControls,
  ExampleGrid,
} from './Example'
import { instanceCode } from './Scene'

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
  state = 'pending',
  content = 'details',
  bare = false,
}: {
  variant: ConfirmationVariant
  reference?: (selected: () => string[], code: string) => ReactNode
  state?: 'pending' | 'confirmed' | 'expired'
  content?: 'details' | 'selection'
  bare?: boolean
}): JSX.Element {
  const { t } = useTranslation('examples')
  const [open, setOpen] = useState(true)
  const [expanded, setExpanded] = useState(false)
  const [selected, setSelected] = useState<string[]>([...SAMPLE_PAPERS])
  const papers = SAMPLE_PAPERS.map((id, index) => ({
    id,
    label: t(
      index === 0
        ? 'conversationTemplate.paperStructure'
        : index === 1
          ? 'conversationTemplate.paperForecast'
          : 'conversationTemplate.paperDepth'
    ),
  }))
  const cardProps = {
    readOnly: state !== 'pending',
    disabled: state === 'expired',
    compact: variant === 'custom',
    title: t(variant === 'custom' ? 'confirmation.fileTitle' : 'authorization.title'),
    description:
      variant === 'custom'
        ? t('confirmation.fileDescription')
        : t('authorization.command', {
            command:
              variant === 'high'
                ? 'python rebuild_dataset.py --replace ./results/protein-benchmark'
                : 'python analyze_structure.py --input ./structures/target-complex.cif',
          }),
    risk: variant === 'high' ? ('high' as const) : ('normal' as const),
    allowLabel: t(variant === 'custom' ? 'confirmation.fileAllow' : 'authorization.allow'),
    denyLabel: t('authorization.deny'),
    ...(variant === 'custom' || variant === 'details' || content === 'details'
      ? {
          details: [
            {
              id: 'path',
              label: t('confirmation.path'),
              value:
                variant === 'custom'
                  ? SAMPLE_PATH
                  : variant === 'high'
                    ? './results/protein-benchmark'
                    : './structures/target-complex.cif',
              highlighted: true,
            },
            {
              id: 'operation',
              label: t('confirmation.operation'),
              value: t(
                variant === 'custom'
                  ? 'confirmation.write'
                  : variant === 'high'
                    ? 'conversationTemplate.replaceResults'
                    : 'conversationTemplate.readStructure'
              ),
            },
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
  const preview = (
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
          allowDisabled={content === 'selection' && selected.length === 0}
          onAllow={() => setOpen(false)}
          onDeny={() => setOpen(false)}
        >
          {content === 'selection' &&
            papers.map((paper) => (
              <Checkbox
                key={paper.id}
                label={paper.label}
                checked={selected.includes(paper.id)}
                disabled={state !== 'pending'}
                onCheckedChange={(checked) =>
                  setSelected((current) =>
                    checked ? [...current, paper.id] : current.filter((id) => id !== paper.id)
                  )
                }
              />
            ))}
        </ConfirmationCard>
      ) : null}
      {(!open || state !== 'pending') && (
        <p
          role="status"
          className="m-0 text-[length:var(--vds-font-body-lv1)] text-[var(--vds-text-tertiary)]"
        >
          {t(
            state === 'expired'
              ? 'conversationTemplate.expired'
              : state === 'confirmed'
                ? 'conversationTemplate.afterConfirm'
                : 'confirmation.finished'
          )}
        </p>
      )}
    </div>
  )
  if (bare) return preview
  return (
    <ExampleCard
      example={{
        id: variant,
        title,
        description: t(definition.descriptionKey),
        code,
        reference: reference?.(() => [title], code),
        preview,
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
  const { t } = useTranslation('examples')
  const [category, setCategory] = useState('permissions')
  const [content, setContent] = useState<'details' | 'selection'>('details')
  return (
    <div className="grid min-w-0 gap-[var(--vds-space-4)]">
      <ExampleCategories
        label={t('contextExamples.categories')}
        value={category}
        onChange={setCategory}
        options={[
          { value: 'permissions', label: t('conversationTemplate.permissionTypes') },
          { value: 'states', label: t('contextExamples.states') },
        ]}
      >
        <ExampleControls
          onReset={() => {
            setContent('details')
            setRevision((value) => value + 1)
          }}
        >
          {category === 'permissions' && (
            <ExampleChoice
              label={t('conversationTemplate.displayContent')}
              value={content}
              onChange={(value) => setContent(value === 'selection' ? 'selection' : 'details')}
              options={[
                { value: 'details', label: t('confirmation.details') },
                { value: 'selection', label: t('confirmation.selection') },
              ]}
            />
          )}
        </ExampleControls>
        <ExampleGrid
          examples={
            category === 'permissions'
              ? (['normal', 'high'] as const).map((variant) => ({
                  id: variant,
                  title: t(variant === 'normal' ? 'confirmation.normal' : 'confirmation.high'),
                  description: t(
                    variant === 'normal' ? 'confirmation.usage.normal' : 'confirmation.usage.high'
                  ),
                  code: instanceCode('ConfirmationSample', './Confirmation', { variant, content }),
                  preview: (
                    <ConfirmationSample
                      key={`${variant}-${content}-${revision}`}
                      variant={variant}
                      content={content}
                    />
                  ),
                }))
              : (['pending', 'confirmed', 'expired'] as const).map((state) => ({
                  id: state,
                  title: t(
                    state === 'pending'
                      ? 'conversationTemplate.beforeConfirm'
                      : state === 'confirmed'
                        ? 'conversationTemplate.afterConfirm'
                        : 'conversationTemplate.expired'
                  ),
                  description: t('authorization.description'),
                  code: instanceCode('ConfirmationSample', './Confirmation', { state }),
                  preview: <ConfirmationSample key={`${state}-${revision}`} state={state} />,
                }))
          }
        />
      </ExampleCategories>
      <ExampleCompositions
        examples={[
          {
            id: 'selection',
            title: t('conversationTemplate.authorizationFlow'),
            description: t('confirmation.usage.selection'),
            fullWidth: true,
            code: instanceCode('LiteratureAuthorizationFlow', './Confirmation', {}),
            preview: <LiteratureAuthorizationFlow key={`flow-${revision}`} />,
          },
          {
            id: 'custom',
            title: t('confirmation.custom'),
            description: t('confirmation.usage.custom'),
            fullWidth: true,
            code: instanceCode('ConfirmationSample', './Confirmation', { variant: 'custom' }),
            preview: (
              <ConfirmationVariantExample
                key={`custom-${revision}`}
                variant="custom"
                reference={reference}
                bare
              />
            ),
          },
        ]}
      />
    </div>
  )
}

export function ConfirmationSample({
  variant = 'normal',
  state = 'pending',
  content = 'details',
}: {
  variant?: ConfirmationVariant
  state?: 'pending' | 'confirmed' | 'expired'
  content?: 'details' | 'selection'
}): JSX.Element {
  return <ConfirmationVariantExample variant={variant} state={state} content={content} bare />
}

export function LiteratureAuthorizationFlow(): JSX.Element {
  const { t } = useTranslation('examples')
  const [step, setStep] = useState<'pending' | 'allowed' | 'denied'>('pending')
  const [expanded, setExpanded] = useState(true)
  const [selected, setSelected] = useState<string[]>([...SAMPLE_PAPERS])
  return (
    <div
      className="grid min-w-0 gap-[var(--vds-conversation-block-gap)]"
      data-testid="literature-authorization-flow"
    >
      <Message text={t('conversationTemplate.authorizationRequest')} />
      {step === 'pending' ? (
        <LiteratureAuthorizationCard
          selectable
          papers={SAMPLE_PAPERS.map((id, index) => ({
            id,
            label: t(
              index === 0
                ? 'conversationTemplate.paperStructure'
                : index === 1
                  ? 'conversationTemplate.paperForecast'
                  : 'conversationTemplate.paperDepth'
            ),
          }))}
          selectedPaperIds={selected}
          expanded={expanded}
          onExpandedChange={setExpanded}
          onSelectionChange={setSelected}
          onAllow={() => setStep('allowed')}
          onDeny={() => setStep('denied')}
        />
      ) : (
        <p role="status" className="m-0">
          {t(
            step === 'allowed'
              ? 'conversationTemplate.authorizationAllowed'
              : 'conversationTemplate.authorizationDenied',
            { count: selected.length }
          )}
        </p>
      )}
    </div>
  )
}
