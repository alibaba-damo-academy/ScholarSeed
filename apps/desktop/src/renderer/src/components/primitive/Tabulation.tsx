import type { ReactNode } from 'react'
import { Check, Copy, Info } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { CopyButton, ScrollArea, cx } from '../ui'

export interface TabulationProps {
  framed?: boolean
  pending?: boolean
  children?: ReactNode
  invalidSource?: string
  copyText?: string
  caption?: string
  notes?: string
  onCopy?: (source: string) => Promise<void>
}

export function Tabulation({
  framed = true,
  pending = false,
  children,
  copyText: tableText,
  invalidSource,
  caption,
  notes,
  onCopy,
}: TabulationProps): React.JSX.Element {
  const { t } = useTranslation('ui')
  const copyText = invalidSource ?? tableText
  return (
    <>
      <div
        data-testid="conversation-table"
        className={cx(
          'group/conversation-table relative isolate min-w-0 max-w-full overflow-hidden',
          framed &&
            'my-[var(--space-3)] rounded-[var(--radius-6)] border border-solid border-[var(--divider-default)]'
        )}
      >
        <div className="relative">
          <ScrollArea
            orientation="both"
            overlay
            overlayVerticalInsetSelector="thead"
            className={cx(
              'max-w-full [--scroll-area-track-inset:var(--space-3)]',
              framed
                ? 'max-h-[calc(var(--conversation-block-max-height)-2*var(--border-width-1))]'
                : 'max-h-[var(--conversation-block-max-height)]'
            )}
            viewportProps={{
              'data-testid': 'table-scroll',
              tabIndex: 0,
              'aria-label': caption ?? t('markdown.table'),
            }}
            viewportClassName={cx(
              '[&_table]:w-full [&_table]:border-collapse [&_table]:font-[family-name:var(--font-sans)] [&_table]:text-[length:var(--font-body-lv2)] [&_table]:leading-[var(--lh-body-lv2)] [&_table]:text-[var(--text-primary)]',
              '[&_th]:min-w-[var(--conversation-table-cell-min-width)] [&_td]:min-w-[var(--conversation-table-cell-min-width)] [&_th]:max-w-[var(--conversation-table-cell-max-width)] [&_td]:max-w-[var(--conversation-table-cell-max-width)] [&_tr>*]:px-[var(--space-3)] [&_tr>*]:py-[var(--space-2)] [&_tbody_td]:[font-weight:var(--fw-regular)] [&_tr>*]:text-[var(--text-primary)] [&_td]:whitespace-normal [&_th]:whitespace-normal [&_td]:[overflow-wrap:anywhere] [&_th]:[overflow-wrap:anywhere]',
              '[&_tr]:border-0 [&_tr:not(:last-child)>*]:border-b-[length:var(--conversation-table-divider-width)] [&_thead_tr>*]:border-b-[length:var(--conversation-table-divider-width)] [&_tr>*:not(:last-child)]:border-r-[length:var(--conversation-table-divider-width)] [&_tr>*]:border-solid [&_tr>*]:border-[var(--divider-default)]',
              '[&_tbody_td]:bg-[var(--bg-gray-default)] [&_tr>*:first-child]:sticky [&_tr>*:first-child]:left-0 [&_tr>*:first-child]:z-[var(--z-content)] [&_tbody_tr>*:first-child]:bg-[var(--bg-gray-default)] [&_thead_th]:sticky [&_thead_th]:top-0 [&_thead_th]:z-[var(--z-content)] [&_thead_th]:bg-[var(--bg-gray-hover)] [&_thead_tr>*:first-child]:z-[var(--z-local-control)]'
            )}
          >
            {invalidSource === undefined ? (
              children
            ) : (
              <pre className="m-0 whitespace-pre px-[var(--space-3)] py-[var(--space-2)]">
                {invalidSource}
              </pre>
            )}
          </ScrollArea>
          {onCopy && copyText !== undefined ? (
            <div
              data-testid="table-copy-control"
              className="pointer-events-none absolute bottom-[var(--space-2)] right-[var(--space-2)] z-[var(--z-local-control)] opacity-0 group-hover/conversation-table:pointer-events-auto group-hover/conversation-table:opacity-[var(--opacity-full)] group-focus-within/conversation-table:pointer-events-auto group-focus-within/conversation-table:opacity-[var(--opacity-full)] [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-[var(--opacity-full)]"
            >
              <CopyButton
                key={copyText}
                value={copyText}
                writeText={onCopy}
                iconOnly
                icon={<Copy />}
                copiedIcon={<Check />}
                tooltip
                size="md"
                variant="icon"
              />
            </div>
          ) : null}
        </div>
        {notes ? (
          <p
            role="note"
            className="m-0 whitespace-pre-wrap px-[var(--space-3)] py-[var(--space-2)] text-[length:var(--font-body-lv3)] leading-[var(--lh-body-lv3)] text-[var(--text-secondary)] [overflow-wrap:anywhere]"
          >
            {notes}
          </p>
        ) : null}
      </div>
      {invalidSource !== undefined && !pending ? (
        <p
          role="status"
          className="flex items-start gap-[var(--space-2)] text-[length:var(--font-body-lv3)] text-[var(--text-tertiary)]"
        >
          <Info aria-hidden="true" className="shrink-0" size="1em" />
          <span>{t('markdown.tableIncomplete')}</span>
        </p>
      ) : null}
    </>
  )
}
