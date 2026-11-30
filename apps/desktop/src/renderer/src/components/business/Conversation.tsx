import React, { useState } from 'react'
import { MessageCircle } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import aiThinking from '../../assets/ai-thinking.gif'
import { Icon } from '../../icons'
import {
  Alert,
  AlertDescription,
  Button,
  IconButton,
  Popover,
  PopoverContent,
  PopoverTrigger,
  ScrollArea,
  Spinner,
} from '../ui'

export interface SelectionReferenceProps {
  label: string
  items: readonly { id: string; text: string; complete?: boolean; canOpen?: boolean }[]
  onOpen?: (id: string) => void | Promise<void>
}

export function SelectionReference({
  label,
  items,
  onOpen,
}: SelectionReferenceProps): React.JSX.Element | null {
  const { t } = useTranslation('assistant')
  const [open, setOpen] = useState(false)
  const [hovered, setHovered] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  if (!items.length) return null
  const openSource = async (id: string): Promise<void> => {
    if (!onOpen || busy !== null) return
    setBusy(id)
    setFailed(null)
    try {
      await onOpen(id)
      setOpen(false)
    } catch {
      setFailed(id)
    } finally {
      setBusy(null)
    }
  }
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (!next) setHovered(false)
      }}
    >
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          size="content"
          className="inline-flex max-w-full items-center gap-[var(--space-2)] text-[length:var(--font-body-lv1)]"
          onMouseEnter={() => {
            if (!open) {
              setHovered(true)
              setOpen(true)
            }
          }}
          onClick={(event) => {
            setHovered(false)
            if (open) event.preventDefault()
          }}
        >
          <Icon name="quote" size={12} />
          <span className="max-w-[var(--conversation-reference-label-width)] truncate">
            {label}
          </span>
          <span className="shrink-0 text-[var(--text-tertiary)]">
            {t('quote.fragments', { count: items.length })}
          </span>
        </Button>
      </PopoverTrigger>
      <PopoverContent
        data-testid="sent-selection-reference"
        autoFocus={!hovered}
        align="end"
        className="w-[var(--conversation-reference-width)] max-w-[var(--popover-available-width)] gap-[var(--space-2)]"
      >
        <div className="flex min-w-0 items-center justify-between gap-[var(--space-2)]">
          <span className="min-w-0 break-words font-[var(--fw-medium)]">{label}</span>
          <IconButton
            size="sm"
            variant="ghostIcon"
            label={t('save.collapse')}
            icon={<Icon name="close" size={12} />}
            onClick={() => setOpen(false)}
          />
        </div>
        <ScrollArea
          className="max-h-[var(--conversation-reference-height)]"
          viewportClassName="max-h-[var(--conversation-reference-height)]"
        >
          <div className="grid gap-[var(--space-3)]">
            {items.map((item, index) => (
              <div
                key={item.id}
                data-testid={`selection-reference-${item.id}`}
                className="grid min-w-0 gap-[var(--space-2)] border-t border-[var(--divider-menu)] pt-[var(--space-2)]"
              >
                <Button
                  variant="link"
                  size="content"
                  disabled={!onOpen || !item.canOpen || busy !== null}
                  loading={busy === item.id}
                  onClick={() => void openSource(item.id)}
                  className="justify-start text-left"
                >
                  {t('quote.openItem', { index: index + 1 })}
                </Button>
                {failed === item.id && (
                  <Alert tone="error">
                    <AlertDescription>{t('contextErrors.sourceUnavailable')}</AlertDescription>
                  </Alert>
                )}
                <blockquote className="m-0 whitespace-pre-wrap break-words text-[length:var(--font-body-lv1)] leading-[var(--lh-body-lv1)] [overflow-wrap:anywhere]">
                  {item.text || t('quote.noText')}
                </blockquote>
                {!item.complete && (
                  <span className="text-[length:var(--font-body-lv2)] text-[var(--text-tertiary)]">
                    {t('quote.previewOnly')}
                  </span>
                )}
              </div>
            ))}
          </div>
        </ScrollArea>
      </PopoverContent>
    </Popover>
  )
}

export interface ConversationReferenceProps {
  id: string
  label: string
  title: string
  canPreview: boolean
  loaded: boolean
  loading: boolean
  changed?: boolean
  messages: { message_id: string; role: 'user' | 'assistant'; text: string }[]
  error?: React.ReactNode
  onOpen: () => void
  onMore?: () => void
  onNavigate?: () => void
}

export function ConversationReference({
  id,
  label,
  title,
  canPreview,
  loaded,
  loading,
  changed,
  messages,
  error,
  onOpen,
  onMore,
  onNavigate,
}: ConversationReferenceProps): React.JSX.Element {
  const { t } = useTranslation('assistant')
  const [open, setOpen] = useState(false)
  return (
    <Popover
      open={open}
      onOpenChange={(open) => {
        setOpen(open)
        if (open) onOpen()
      }}
    >
      <PopoverTrigger asChild>
        <Button
          unstyled
          variant="outline"
          size="content"
          disabled={!canPreview && !onNavigate}
          className={
            onNavigate
              ? 'inline-flex max-w-full items-center gap-[var(--space-1)] text-[length:var(--font-body-lv2)] font-[var(--fw-regular)] text-[var(--brand-text-primary)]'
              : 'inline-flex min-h-[var(--control-height-md)] max-w-full items-center gap-[var(--space-2)] rounded-[var(--radius-4)] border border-[var(--divider-default)] bg-[var(--surface-muted)] px-[var(--space-2)] py-[var(--space-1)] text-[length:var(--font-body-lv1)] text-[var(--text-secondary)]'
          }
          onClick={
            onNavigate
              ? (event) => {
                  event.preventDefault()
                  onNavigate()
                }
              : undefined
          }
          onMouseEnter={
            onNavigate && canPreview
              ? () => {
                  setOpen(true)
                  onOpen()
                }
              : undefined
          }
          data-testid={`sent-session-reference-${id}`}
        >
          {onNavigate ? (
            <MessageCircle size={12} strokeWidth={1.5} />
          ) : (
            <Icon name="quote" size={12} />
          )}
          <span className="max-w-[var(--conversation-reference-label-width)] overflow-hidden text-ellipsis whitespace-nowrap">
            {label}
          </span>
        </Button>
      </PopoverTrigger>
      <PopoverContent
        className="!w-[var(--conversation-reference-width)] !max-w-[var(--conversation-reference-width)] overflow-hidden !rounded-[var(--radius-6)] !border-[var(--border-default)] !bg-[var(--surface-raised)] p-0 shadow-[var(--shadow-3-center)]"
        data-testid="session-reference-preview"
      >
        <div className="border-b border-[var(--divider-menu)] px-[var(--space-4)] py-[var(--space-3)]">
          <div className="whitespace-normal [overflow-wrap:anywhere] font-[var(--fw-medium)] leading-[var(--conversation-reference-title-leading)] text-[var(--text-primary)]">
            {title}
          </div>
          <div className="mt-[var(--space-1)] text-[length:var(--font-body-lv1)] leading-[var(--lh-caption)] text-[var(--text-tertiary)]">
            {t('sessionReference.referencePreview')}
          </div>
        </div>
        {changed ? (
          <div className="border-b border-[var(--divider-default)] bg-[var(--warning-light-bg-default)] px-[var(--space-4)] py-[var(--space-2)] text-[length:var(--font-body-lv1)] leading-[var(--lh-caption)] text-[var(--warning-text-primary)]">
            {t('sessionReference.referenceUpdated')}
          </div>
        ) : null}
        <ScrollArea
          className="max-h-[var(--conversation-reference-height)]"
          viewportClassName="max-h-[var(--conversation-reference-height)]"
        >
          <div className="grid gap-[var(--space-3)] px-[var(--space-4)] py-[var(--space-3)]">
            {messages.map((message, index) => (
              <div
                key={`${message.message_id}:${index}`}
                className="grid gap-[var(--space-2)] border-b border-[var(--divider-menu)] pb-[var(--space-3)] last:border-0 last:pb-0"
              >
                <div className="text-[length:var(--font-body-lv1)] leading-[var(--lh-caption)] font-[var(--fw-medium)] text-[var(--text-tertiary)]">
                  {message.role === 'user'
                    ? t('sessionReference.user')
                    : t('sessionReference.assistant')}
                </div>
                <div className="whitespace-pre-wrap [overflow-wrap:anywhere] text-[length:var(--font-body-lv2)] leading-[var(--lh-subhead)] text-[var(--text-primary)]">
                  {message.text}
                </div>
              </div>
            ))}
            {loading ? (
              <div className="flex justify-center py-[var(--space-3)]">
                <Spinner
                  imageSrc={aiThinking}
                  aria-label={t('sessionReference.referenceLoading')}
                  size="sm"
                />
              </div>
            ) : null}
            {error ? (
              <div className="py-[var(--space-3)] text-[length:var(--font-body-lv2)] leading-[var(--conversation-reference-feedback-leading)] text-[var(--error-text-primary)]">
                {error}
              </div>
            ) : null}
            {!loading && !error && loaded && messages.length === 0 ? (
              <div className="py-[var(--space-3)] text-[length:var(--font-body-lv2)] leading-[var(--conversation-reference-feedback-leading)] text-[var(--text-tertiary)]">
                {t('sessionReference.referenceEmpty')}
              </div>
            ) : null}
          </div>
        </ScrollArea>
        {onMore ? (
          <div className="border-t border-[var(--divider-menu)] p-[var(--space-2)] text-center">
            <Button size="sm" variant="ghost" disabled={loading} onClick={onMore}>
              {t('sessionReference.referenceMore')}
            </Button>
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  )
}
