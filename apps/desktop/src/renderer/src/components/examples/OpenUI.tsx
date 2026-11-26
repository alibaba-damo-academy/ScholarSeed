import { useState, type JSX } from 'react'
import { useTranslation } from 'react-i18next'
import {
  upstreamCollection,
  upstreamEntries,
} from '../../../../../../../packages/ui/preview/upstream'
import { Preview } from '../../../../../../../packages/ui/preview/page'
import { LABEL_KEYS } from './labels'
import { componentDirectoryLabel } from './navigation'
import { bilingualTitle, ExampleGrid } from './Example'
import { instanceCode, type SceneReference } from './Scene'
import {
  Alert,
  AlertDescription,
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '../ui'

const PREFIX = 'openui-'
export const openUIEntries = upstreamEntries.map((entry) => ({
  ...entry,
  id: `${PREFIX}${entry.name}`,
}))

export function openUITitle(
  name: string,
  translate: ReturnType<typeof useTranslation<'official'>>['t']
): string {
  const key = LABEL_KEYS[name as keyof typeof LABEL_KEYS]
  return bilingualTitle(key ? translate(key) : name, name)
}

export function OpenUISample({ name }: { name: string }): JSX.Element {
  const entry = upstreamEntries.find((entry) => entry.name === name)
  const [action, setAction] = useState('')
  const Render = upstreamCollection.render
  if (!entry || !('initial' in entry)) throw new Error(`OpenUI sample missing: ${name}`)
  return (
    <div className="grid min-w-0 gap-[var(--space-3)]">
      <Render name={name} data={entry.initial} onAction={setAction} surface="conversation" />
      {action && (
        <output className="break-words text-[length:var(--font-caption)] text-[var(--text-secondary)]">
          {action}
        </output>
      )}
    </div>
  )
}

export function OpenUIScenes({
  name,
  reference,
}: {
  name: string
  reference?: SceneReference
}): JSX.Element {
  const { t } = useTranslation('examples')
  const { t: officialText } = useTranslation('official')
  const title = openUITitle(name, officialText)
  const code = instanceCode('OpenUIPreview', './OpenUI', { name })
  return (
    <ExampleGrid
      examples={[
        {
          id: name,
          title,
          description: t('detail.upstreamUsage'),
          wide: true,
          code,
          reference: reference?.(() => [title], code),
          preview: <OpenUIPreview name={name} />,
        },
      ]}
    />
  )
}

export function OpenUIDirectory({
  activeId,
  onSelect,
  label,
  number,
  testId = 'openui-directory',
}: {
  activeId: string
  onSelect: (id: string) => void
  label?: string
  number?: string
  testId?: string
}): JSX.Element {
  const { t } = useTranslation('official')
  return (
    <Collapsible defaultOpen={activeId.startsWith(PREFIX)} data-testid={testId}>
      <CollapsibleTrigger asChild>
        <Button
          variant="ghost"
          size={number ? 'content' : undefined}
          className={
            number
              ? 'w-full min-w-0 items-start justify-start gap-[var(--space-2)] !whitespace-normal px-[var(--space-2)] py-[var(--space-2)] text-left'
              : 'w-full justify-start !text-[length:var(--font-body-lv1)] font-[var(--fw-regular)] text-[var(--text-secondary)]'
          }
          data-scene-number={number}
        >
          {number && (
            <span
              aria-hidden
              className="shrink-0 font-[var(--font-code)] text-[length:var(--font-caption)] text-[var(--text-tertiary)]"
            >
              {number}
            </span>
          )}
          <span className={number ? 'min-w-0 flex-1 break-words' : undefined}>
            {componentDirectoryLabel(label ?? t('upstream.title'))}
          </span>
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent className="grid gap-[var(--space-1)]">
        {openUIEntries.map((entry) => (
          <Button
            key={entry.id}
            variant="ghost"
            size="content"
            aria-current={activeId === entry.id ? 'page' : undefined}
            data-upstream-export={entry.name}
            onClick={() => onSelect(entry.id)}
            className="w-full justify-start px-[var(--space-3)] py-[var(--space-2)] text-left !text-[length:var(--font-body-lv1)] font-[var(--fw-regular)] text-[var(--text-secondary)]"
          >
            {componentDirectoryLabel(
              LABEL_KEYS[entry.name as keyof typeof LABEL_KEYS]
                ? t(LABEL_KEYS[entry.name as keyof typeof LABEL_KEYS])
                : (entry.label ?? entry.name)
            )}
          </Button>
        ))}
      </CollapsibleContent>
    </Collapsible>
  )
}

export function OpenUIPreview({ name }: { name: string }): JSX.Element {
  const { t } = useTranslation('official')
  return (
    <>
      <Alert tone="neutral">
        <AlertDescription>{t('upstream.notice')}</AlertDescription>
      </Alert>
      <Preview sample={name} collection={upstreamCollection} />
    </>
  )
}
