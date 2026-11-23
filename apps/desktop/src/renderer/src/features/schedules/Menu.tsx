import React from 'react'
import { EllipsisVertical, History, Pencil, Play, Trash2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  IconButton,
} from '../../components/ui'

const ICON = 'size-[var(--vds-icon-8)] shrink-0'

export function ScheduleMenu({
  className,
  busy,
  running,
  onHistory,
  onRun,
  onEdit,
  onDelete,
  onOpenChange,
}: {
  className?: string
  busy: boolean
  running: boolean
  onHistory: () => void
  onRun: () => void
  onEdit: () => void
  onDelete: () => void
  onOpenChange?: (open: boolean) => void
}): React.JSX.Element {
  const { t } = useTranslation('schedules')
  return (
    <DropdownMenu onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild>
        <IconButton
          className={className}
          variant="ghostIcon"
          size="mini"
          label={t('actions')}
          icon={<EllipsisVertical />}
          disabled={busy}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={onHistory}>
          <History aria-hidden="true" className={ICON} />
          {t('viewHistory')}
        </DropdownMenuItem>
        <DropdownMenuItem disabled={busy || running} onSelect={onRun}>
          <Play aria-hidden="true" className={ICON} />
          {t('runNow')}
        </DropdownMenuItem>
        <DropdownMenuItem disabled={busy} onSelect={onEdit}>
          <Pencil aria-hidden="true" className={ICON} />
          {t('edit')}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem destructive disabled={busy || running} onSelect={onDelete}>
          <Trash2 aria-hidden="true" className={ICON} />
          {t('delete')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
