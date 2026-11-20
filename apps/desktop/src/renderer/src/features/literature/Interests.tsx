import React, { useId, useLayoutEffect, useRef, useState } from 'react'
import { ChevronDown, ChevronUp, Plus } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button, IconButton, Tag, Tooltip } from '../../components/ui'
import { visibleInterestCount, type DiscoveryInterest } from './feed'

const MORE_STYLE =
  'shrink-0 !h-auto !gap-[var(--vds-space-1)] !rounded-[var(--vds-radius-4)] !border-0 !bg-[var(--vds-bg-gray-default-transparent)] enabled:hover:![background-image:linear-gradient(var(--vds-other-overlay-2),var(--vds-other-overlay-2))] !px-[var(--vds-space-2)] !py-[calc(var(--vds-space-5)/4)] !text-[length:var(--vds-font-body-lv1)] !leading-[var(--vds-lh-body-lv1)] !font-[var(--vds-fw-regular)] !text-[var(--vds-text-secondary)]'

const TAG_STYLE =
  'relative !inline-grid !h-[var(--vds-control-height-sm)] max-w-full shrink-0 grid-cols-[minmax(0,1fr)] !border-0 !rounded-[var(--vds-radius-4)] !bg-[var(--vds-bg-gray-default-transparent)] hover:![background-image:linear-gradient(var(--vds-other-overlay-2),var(--vds-other-overlay-2))] focus-within:![background-image:linear-gradient(var(--vds-other-overlay-2),var(--vds-other-overlay-2))] [--vds-tag-color:var(--vds-text-secondary)] [&>span]:w-full [&:hover>span]:!text-clip [&:focus-within>span]:!text-clip [&:hover>span]:[mask-image:linear-gradient(to_right,var(--vds-text-primary)_calc(100%_-_var(--vds-icon-7)_-_var(--vds-space-1)),transparent_calc(100%_-_var(--vds-icon-7)))] [&:focus-within>span]:[mask-image:linear-gradient(to_right,var(--vds-text-primary)_calc(100%_-_var(--vds-icon-7)_-_var(--vds-space-1)),transparent_calc(100%_-_var(--vds-icon-7)))] [&_button]:!absolute [&_button]:right-[var(--vds-space-2)] [&_button]:top-1/2 [&_button]:-translate-y-1/2 [&_button]:!m-0 [&_button]:!text-[var(--vds-tag-color)] [&_button]:!opacity-0 [&:hover_button]:!opacity-[var(--vds-opacity-full)] [&_button:focus-visible]:!opacity-[var(--vds-opacity-full)]'

const SHORT_TAG_STYLE =
  'data-[short=true]:hover:grid-cols-[minmax(0,1fr)_auto] data-[short=true]:focus-within:grid-cols-[minmax(0,1fr)_auto] [&[data-short=true]>span]:![mask-image:none] [&[data-short=true]:hover_button]:!static [&[data-short=true]:focus-within_button]:!static [&[data-short=true]:hover_button]:!translate-y-0 [&[data-short=true]:focus-within_button]:!translate-y-0'
const SHORT_TAG_WIDTH = 40

export function Interests({
  items,
  language,
  onRemove,
  onAdd,
}: {
  items: readonly DiscoveryInterest[]
  language: 'zh' | 'en'
  onRemove: (id: string) => void
  onAdd: () => void
}): React.JSX.Element {
  const { t } = useTranslation('literature')
  const [expanded, setExpanded] = useState(false)
  const [count, setCount] = useState(items.length)
  const [shortIds, setShortIds] = useState<string[]>([])
  const measureRef = useRef<HTMLDivElement>(null)
  const id = useId()
  useLayoutEffect(() => {
    const row = measureRef.current
    if (!row) return
    const measure = (): void => {
      const tags = Array.from(row.querySelectorAll<HTMLElement>('[data-interest]'))
      const add = row.querySelector<HTMLElement>('[data-add]')!
      const more = row.querySelector<HTMLElement>('[data-more]')!
      const gap = Number.parseFloat(getComputedStyle(row).columnGap) || 0
      const short = tags
        .filter((tag) => {
          const label = tag.querySelector('span')!
          const range = document.createRange()
          range.selectNodeContents(label)
          const style = getComputedStyle(tag)
          const naturalWidth =
            range.getBoundingClientRect().width +
            Number.parseFloat(style.paddingLeft) +
            Number.parseFloat(style.paddingRight)
          return naturalWidth < SHORT_TAG_WIDTH
        })
        .map((tag) => tag.dataset.interest!)
      setShortIds((current) =>
        current.length === short.length && current.every((id, index) => id === short[index])
          ? current
          : short
      )
      setCount(
        visibleInterestCount(
          tags.map((tag) => {
            const extra = short.includes(tag.dataset.interest!)
              ? tag.querySelector('button')!.getBoundingClientRect().width +
                (Number.parseFloat(getComputedStyle(tag).columnGap) || 0)
              : 0
            return tag.getBoundingClientRect().width + extra
          }),
          row.clientWidth,
          gap,
          add.getBoundingClientRect().width,
          more.getBoundingClientRect().width
        )
      )
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(row)
    for (const child of row.children) observer.observe(child)
    return () => observer.disconnect()
  }, [items, language, t])
  const overflow = count < items.length
  return (
    <section className="relative min-w-0" aria-label={t('discovery.feed.interests')}>
      <div
        ref={measureRef}
        aria-hidden="true"
        inert
        className="pointer-events-none invisible absolute inset-x-0 top-0 flex gap-[var(--vds-space-2)] overflow-hidden whitespace-nowrap"
      >
        {items.map((item) => (
          <Tag
            key={item.id}
            data-interest={item.id}
            data-short={shortIds.includes(item.id)}
            className={`${TAG_STYLE} ${SHORT_TAG_STYLE}`}
            onClose={() => onRemove(item.id)}
          >
            {item.label[language]}
          </Tag>
        ))}
        <IconButton
          data-add
          variant="ghost"
          size="sm"
          label={t('discovery.feed.addKeywordTitle')}
          icon={<Plus />}
          className="shrink-0"
        />
        <Button data-more variant="ghost" size="sm" className={MORE_STYLE}>
          {t('discovery.feed.moreKeywords')}
          <ChevronDown className="size-[var(--vds-icon-6)]" />
        </Button>
      </div>
      <div className="flex items-start gap-[var(--vds-space-2)]">
        <div
          id={id}
          role="group"
          aria-label={t('discovery.feed.interests')}
          className="flex min-w-0 flex-1 flex-wrap items-center gap-[var(--vds-space-2)]"
        >
          {(expanded ? items : items.slice(0, count)).map((item) => (
            <Tag
              key={item.id}
              data-short={shortIds.includes(item.id)}
              className={`${TAG_STYLE} ${SHORT_TAG_STYLE}`}
              closeLabel={t('discovery.feed.removeInterest', { topic: item.label[language] })}
              onClose={() => onRemove(item.id)}
            >
              {item.label[language]}
            </Tag>
          ))}
          <Tooltip content={t('discovery.feed.addKeywordTitle')} portalled side="top">
            <IconButton
              variant="ghost"
              size="sm"
              label={t('discovery.feed.addKeywordTitle')}
              title={undefined}
              icon={<Plus />}
              className="!bg-[var(--vds-bg-gray-default-transparent)] enabled:hover:![background-image:linear-gradient(var(--vds-other-overlay-2),var(--vds-other-overlay-2))]"
              onClick={onAdd}
            />
          </Tooltip>
        </div>
        {overflow && (
          <Button
            variant="ghost"
            size="sm"
            className={MORE_STYLE}
            aria-expanded={expanded}
            aria-controls={id}
            onClick={() => setExpanded((current) => !current)}
          >
            {t(expanded ? 'discovery.feed.collapseKeywords' : 'discovery.feed.moreKeywords')}
            {expanded ? (
              <ChevronUp className="size-[var(--vds-icon-6)]" />
            ) : (
              <ChevronDown className="size-[var(--vds-icon-6)]" />
            )}
          </Button>
        )}
      </div>
    </section>
  )
}
