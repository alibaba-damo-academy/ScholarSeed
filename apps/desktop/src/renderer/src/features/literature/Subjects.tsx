import React, { useState } from 'react'
import { Check, ChevronDown, ChevronLeft, ChevronRight, Filter } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import {
  Button,
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '../../components/ui'
import { DISCIPLINES, DISCIPLINE_GROUPS, disciplineGroup, groupedDisciplines } from './disciplines'

export function Subjects({
  value,
  onChange,
}: {
  value: string
  onChange: (value: string) => void
}): React.JSX.Element {
  const { t } = useTranslation('literature')
  const [open, setOpen] = useState(false)
  const [primary, setPrimary] = useState('')
  const selected = DISCIPLINES.find((item) => item.code === value)
  const selectedGroup = DISCIPLINE_GROUPS.find((item) => item.id === value)
  const parent = DISCIPLINE_GROUPS.find((item) => item.id === primary)
  const choose = (code: string): void => {
    onChange(code)
    setOpen(false)
  }
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) setPrimary(disciplineGroup(value)?.id ?? '')
        setOpen(next)
      }}
    >
      <PopoverTrigger asChild>
        <Button
          variant={selected || selectedGroup ? 'secondary' : 'ghost'}
          size="sm"
          aria-label={t('discovery.subjects.choose')}
        >
          <Filter className="size-[var(--vds-icon-6)]" />
          {t('discovery.subjects.choose')}
          {selected && <span>{selected.name}</span>}
          {selectedGroup && <span>{t(selectedGroup.labelKey)}</span>}
          <ChevronDown className="size-[var(--vds-icon-6)]" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        className="w-[var(--vds-popover-width-md)] max-w-full"
        aria-label={t('discovery.subjects.choose')}
      >
        <Command key={primary} defaultValue={value}>
          <CommandInput
            autoFocus
            aria-label={t('discovery.subjects.search')}
            placeholder={t('discovery.subjects.search')}
          />
          {parent && (
            <div className="border-b border-[var(--vds-border-default)] p-[var(--vds-space-2)]">
              <Button
                variant="ghost"
                size="sm"
                aria-label={t('discovery.subjects.back')}
                onClick={() => setPrimary('')}
              >
                <ChevronLeft className="size-[var(--vds-icon-6)]" />
                {t(parent.labelKey)}
              </Button>
            </div>
          )}
          <CommandList aria-label={parent ? t(parent.labelKey) : t('discovery.subjects.title')}>
            <CommandEmpty>{t('discovery.subjects.noMatches')}</CommandEmpty>
            {parent ? (
              <>
                <CommandItem value={parent.id} onSelect={choose}>
                  <span>{t('discovery.subjects.allIn', { topic: t(parent.labelKey) })}</span>
                  {value === parent.id && <Check className="ml-auto" />}
                </CommandItem>
                {groupedDisciplines(primary).map((item) => (
                  <CommandItem
                    key={item.code}
                    value={item.code}
                    keywords={[item.code]}
                    onSelect={choose}
                  >
                    <span>{item.name}</span>
                    {value === item.code && <Check className="ml-auto" />}
                  </CommandItem>
                ))}
              </>
            ) : (
              DISCIPLINE_GROUPS.map((item) => (
                <CommandItem
                  key={item.id}
                  value={item.id}
                  keywords={[
                    ...item.codes,
                    ...groupedDisciplines(item.id).map((child) => child.name),
                  ]}
                  onSelect={setPrimary}
                >
                  <span>{t(item.labelKey)}</span>
                  <ChevronRight className="ml-auto" />
                </CommandItem>
              ))
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
