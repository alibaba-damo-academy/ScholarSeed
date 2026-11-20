import React, { useState } from 'react'
import { Check, ChevronLeft, Tags, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
  IconButton,
  SearchBox,
  ScrollArea,
} from '../../components/ui'
import { DISCIPLINES, DISCIPLINE_GROUPS, groupedDisciplines } from './disciplines'

export function Subjects({
  value,
  onChange,
}: {
  value: string
  onChange: (value: string) => void
}): React.JSX.Element {
  const { t } = useTranslation('literature')
  const { t: tc } = useTranslation('components')
  const [open, setOpen] = useState(false)
  const [primary, setPrimary] = useState('')
  const [query, setQuery] = useState('')
  const [secondaryQuery, setSecondaryQuery] = useState('')
  const selected = DISCIPLINES.find((item) => item.code === value)
  const selectedGroup = DISCIPLINE_GROUPS.find((item) => item.id === value)
  const search = query.trim().toLocaleLowerCase()
  const groups = DISCIPLINE_GROUPS.filter((item) =>
    [
      t(item.labelKey),
      ...item.codes,
      ...groupedDisciplines(item.id).map((child) => child.name),
    ].some((label) => label.toLocaleLowerCase().includes(search))
  )
  const showAll = t('discovery.prototype.allTopics').toLocaleLowerCase().includes(search)
  const choose = (code: string): void => {
    onChange(code)
    setOpen(false)
  }
  return (
    <DropdownMenu
      open={open}
      onOpenChange={(next) => {
        if (next) {
          setPrimary('')
          setQuery('')
        }
        setOpen(next)
      }}
    >
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="md"
          className={
            selected || selectedGroup
              ? '!gap-[calc(var(--vds-space-3)/2)] !px-[var(--vds-space-2)] !font-[var(--vds-fw-regular)] !text-[length:var(--vds-font-body-lv2)] !text-[var(--vds-brand-text-primary)]'
              : '!gap-[calc(var(--vds-space-3)/2)] !px-[var(--vds-space-2)] !font-[var(--vds-fw-regular)] !text-[length:var(--vds-font-body-lv2)] !text-[var(--vds-text-tertiary)]'
          }
          aria-label={t('discovery.subjects.choose')}
        >
          <Tags className="!size-[var(--vds-icon-7)] shrink-0" aria-hidden />
          {selected?.name ??
            (selectedGroup ? t(selectedGroup.labelKey) : t('discovery.subjects.allDisciplines'))}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        autoFocus={false}
        className="w-[var(--vds-popover-width-md)]"
        aria-label={t('discovery.subjects.choose')}
      >
        <div className="border-b border-[var(--vds-divider-default)] p-[var(--vds-space-2)]">
          <SearchBox
            autoFocus
            size="sm"
            aria-label={t('discovery.subjects.search')}
            placeholder={t('discovery.subjects.search')}
            value={query}
            trailing={
              query && (
                <IconButton
                  variant="ghost"
                  size="xs"
                  label={tc('composer.clearSearch')}
                  icon={<X />}
                  className="!text-[var(--vds-text-tertiary)]"
                  onClick={() => {
                    setQuery('')
                    setPrimary('')
                  }}
                />
              )
            }
            onChange={(event) => {
              setQuery(event.target.value)
              setPrimary('')
            }}
          />
        </div>
        <ScrollArea
          overlay
          className="max-h-[var(--vds-command-list-max-height)] [&>[role=scrollbar]]:opacity-0 hover:[&>[role=scrollbar]]:opacity-[var(--vds-opacity-full)]"
          aria-label={t('discovery.subjects.title')}
        >
          {showAll && (
            <DropdownMenuItem onSelect={() => choose('all')}>
              <span>{t('discovery.prototype.allTopics')}</span>
            </DropdownMenuItem>
          )}
          {!groups.length && !showAll && (
            <p className="m-0 p-[var(--vds-space-3)] text-[var(--vds-text-tertiary)]">
              {t('discovery.subjects.noMatches')}
            </p>
          )}
          {groups.map((item) => (
            <DropdownMenuSub
              key={item.id}
              open={primary === item.id}
              onOpenChange={(next) => {
                if (next && primary !== item.id) setSecondaryQuery('')
                setPrimary((current) => (next ? item.id : current === item.id ? '' : current))
              }}
            >
              <DropdownMenuSubTrigger openOnHover showArrow={false}>
                <ChevronLeft className="size-[var(--vds-icon-6)]" />
                <span>{t(item.labelKey)}</span>
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent
                side="left"
                align="start"
                autoFocus={false}
                className="w-[var(--vds-popover-width-md)]"
                aria-label={t(item.labelKey)}
              >
                <div className="border-b border-[var(--vds-divider-default)] p-[var(--vds-space-2)]">
                  <SearchBox
                    size="sm"
                    aria-label={t('discovery.subjects.search')}
                    placeholder={t('discovery.subjects.search')}
                    value={secondaryQuery}
                    trailing={
                      secondaryQuery && (
                        <IconButton
                          variant="ghost"
                          size="xs"
                          label={tc('composer.clearSearch')}
                          icon={<X />}
                          className="!text-[var(--vds-text-tertiary)]"
                          onClick={() => setSecondaryQuery('')}
                        />
                      )
                    }
                    onChange={(event) => setSecondaryQuery(event.target.value)}
                  />
                </div>
                <ScrollArea
                  overlay
                  className="max-h-[var(--vds-command-list-max-height)] [&>[role=scrollbar]]:opacity-0 hover:[&>[role=scrollbar]]:opacity-[var(--vds-opacity-full)]"
                  aria-label={t(item.labelKey)}
                >
                  {!groupedDisciplines(item.id).some((child) =>
                    [child.name, child.code].some((label) =>
                      label.toLocaleLowerCase().includes(secondaryQuery.trim().toLocaleLowerCase())
                    )
                  ) && (
                    <p className="m-0 p-[var(--vds-space-3)] text-[var(--vds-text-tertiary)]">
                      {t('discovery.subjects.noMatches')}
                    </p>
                  )}
                  {groupedDisciplines(item.id)
                    .filter((child) =>
                      [child.name, child.code].some((label) =>
                        label
                          .toLocaleLowerCase()
                          .includes(secondaryQuery.trim().toLocaleLowerCase())
                      )
                    )
                    .map((child) => (
                      <DropdownMenuItem key={child.code} onSelect={() => choose(child.code)}>
                        <span>{child.name}</span>
                        {value === child.code && (
                          <Check className="ml-auto size-[var(--vds-font-body-lv2)] text-[var(--vds-brand-text-primary)]" />
                        )}
                      </DropdownMenuItem>
                    ))}
                </ScrollArea>
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          ))}
        </ScrollArea>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
