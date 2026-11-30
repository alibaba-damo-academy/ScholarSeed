import { Fragment, type JSX } from 'react'
import { useTranslation } from 'react-i18next'
import { sections } from '../../../../../../../packages/ui/preview/inventory.js'
import { Preview } from '../../../../../../../packages/ui/preview/page.jsx'
import { Button, cx } from '../ui'
import { useOpenWebSource } from '../../features/assistant/Citations'
import { LABEL_KEYS } from './labels'
import { OpenUIDirectory } from './OpenUI'
import { conversationEntries } from './navigation'
import { CorePreview, coreData } from '../../../../../../../packages/ui/preview/core'

const FIRST_OFFICIAL_SCENE = conversationEntries.length
const OFFICIAL_PREFIX = 'official-'
const GROUP_KEYS = {
  content: 'groups.content',
  charts: 'groups.charts',
  conversation: 'groups.conversation',
  research: 'groups.research',
  citations: 'groups.citations',
  artifacts: 'groups.artifacts',
  foundations: 'groups.foundations',
} as const

export const officialEntries = sections
  .flatMap((section) => section.items)
  .map((entry, index) => ({
    ...entry,
    id: `${OFFICIAL_PREFIX}${entry.name}`,
    number: String(FIRST_OFFICIAL_SCENE + index).padStart(2, '0'),
  }))

export function OfficialDirectory({
  activeId,
  onSelect,
}: {
  activeId: string
  onSelect: (id: string) => void
}): JSX.Element {
  const { t } = useTranslation('official')
  return (
    <div className="grid min-w-0 gap-[var(--space-3)]" data-testid="official-directory">
      {sections.map((section) => {
        const groupKey = GROUP_KEYS[section.id as keyof typeof GROUP_KEYS]
        const group = groupKey ? t(groupKey) : t('missingGroup')
        return (
          <div role="group" aria-label={group} key={section.id} data-category={section.id}>
            <h3 className="mb-[var(--space-1)] mt-[var(--space-2)] px-[var(--space-2)] text-[length:var(--font-caption)] font-[var(--fw-medium)] text-[var(--text-tertiary)]">
              {group}
            </h3>
            {section.items.map((entry) => {
              const id = `${OFFICIAL_PREFIX}${entry.name}`
              const number = officialEntries.find((item) => item.id === id)?.number
              const labelKey = LABEL_KEYS[entry.name as keyof typeof LABEL_KEYS]
              const label = labelKey ? t(labelKey) : (entry.label ?? entry.name)
              return (
                <Fragment key={id}>
                  <Button
                    variant="ghost"
                    size="content"
                    aria-label={`${label} (${entry.name})`}
                    aria-current={id === activeId ? 'page' : undefined}
                    onClick={() => onSelect(id)}
                    data-export={entry.name}
                    data-aliases={JSON.stringify(entry.aliases)}
                    data-scene-number={number}
                    className={cx(
                      '!flex w-full min-w-0 items-start justify-start gap-[var(--space-2)] !whitespace-normal rounded-[var(--radius-3)] px-[var(--space-2)] py-[var(--space-2)] text-left text-[length:var(--font-body-lv1)]',
                      id === activeId && 'bg-[var(--surface-muted)]'
                    )}
                  >
                    <span
                      aria-hidden
                      className="shrink-0 font-[var(--font-code)] text-[length:var(--font-caption)] text-[var(--text-tertiary)]"
                    >
                      {number}
                    </span>
                    <span className="min-w-0 flex-1 break-words">{label}</span>
                  </Button>
                  {entry.name === 'Canvas' && (
                    <OpenUIDirectory activeId={activeId} onSelect={onSelect} />
                  )}
                </Fragment>
              )
            })}
          </div>
        )
      })}
    </div>
  )
}

export function OfficialPreview({
  name,
  example,
  onOpened,
}: {
  name: string
  example?: string
  onOpened?: () => void
}): JSX.Element {
  const openWebSource = useOpenWebSource(onOpened)
  return <Preview sample={name} example={example} onOpenWebSource={openWebSource} />
}

export const officialCoreData = coreData
export function OfficialCore({ name }: { name: string }): JSX.Element {
  return <CorePreview name={name} />
}
