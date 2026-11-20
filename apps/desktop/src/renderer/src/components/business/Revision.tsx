import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import { FileText, Plus } from 'lucide-react'
import type { MessageReference } from '../../model'
import { createComposerDraftStore } from '../../draft'
import type { SessionDeparture } from '../../departure'
import { ComposerEditor } from './Editor'
import { ReferenceAttachment } from '../primitive'
import {
  Alert,
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPortal,
  AlertDialogTitle,
  Button,
  IconButton,
  Input,
} from '../ui'

const REVISION_EDITOR_MAX_HEIGHT = 320
const REVISION_EDITOR_MAX_ROWS = 5
const COMPOSITION_KEY_CODE = 229

export function MessageRevisionEditor({
  text,
  references,
  departure,
  onCancel,
  onSubmit,
}: {
  text: string
  references?: MessageReference[]
  departure?: { guard: SessionDeparture; owner: string }
  onCancel: () => void
  onSubmit: (
    text: string,
    references: MessageReference[],
    requestId: string,
    releaseNavigation: () => void
  ) => Promise<void>
}): React.JSX.Element {
  const { t } = useTranslation('conversation')
  const { t: componentText } = useTranslation('components')
  const allowAttachments = references !== undefined
  const [draft] = useState(() => createComposerDraftStore(text))
  const value = useSyncExternalStore(draft.subscribe, draft.getSnapshot, draft.getSnapshot)
  const [attachments, setAttachments] = useState(() => [...(references ?? [])])
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState(false)
  const [pendingNavigation, setPendingNavigation] = useState<(() => void) | null>(null)
  const departureGuard = departure?.guard
  const departureOwner = departure?.owner
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const submitting = useRef(false)
  const receipt = useRef({ signature: '', id: '' })
  const releaseDeparture = useRef<(() => void) | null>(null)

  useEffect(() => {
    if (!departureGuard || !departureOwner) return
    const release = departureGuard.register((proceed) => setPendingNavigation(() => proceed))
    releaseDeparture.current = release
    return () => {
      release()
      if (releaseDeparture.current === release) releaseDeparture.current = null
    }
  }, [departureGuard, departureOwner])

  useEffect(() => {
    inputRef.current?.focus()
    inputRef.current?.setSelectionRange(text.length, text.length)
  }, [text])

  const submit = async (): Promise<void> => {
    if (submitting.current || !draft.getSnapshot().trim()) return
    const release = releaseDeparture.current
    submitting.current = true
    setPending(true)
    setFailed(false)
    const signature = JSON.stringify([draft.getSnapshot(), attachments])
    if (receipt.current.signature !== signature)
      receipt.current = { signature, id: crypto.randomUUID() }
    try {
      await onSubmit(draft.getSnapshot(), attachments, receipt.current.id, () => release?.())
      release?.()
    } catch {
      setFailed(true)
    } finally {
      submitting.current = false
      setPending(false)
    }
  }

  return (
    <div
      className="mb-[var(--vds-space-6)] rounded-[var(--vds-radius-4)] bg-[var(--vds-other-overlay-1)] p-[var(--vds-message-revision-spacing)]"
      data-testid="message-revision-editor"
      onKeyDown={(event) => {
        if (pendingNavigation) return
        if (event.key === 'Escape' && !event.nativeEvent.isComposing && !submitting.current) {
          event.preventDefault()
          event.stopPropagation()
          onCancel()
        }
      }}
    >
      <AlertDialog
        open={pendingNavigation !== null}
        onOpenChange={(open) => {
          if (!open) {
            setPendingNavigation(null)
            requestAnimationFrame(() => inputRef.current?.focus())
          }
        }}
      >
        <AlertDialogPortal>
          <AlertDialogContent data-testid="message-edit-discard-confirm">
            <AlertDialogHeader>
              <AlertDialogTitle>{componentText('stream.editDiscardTitle')}</AlertDialogTitle>
              <AlertDialogDescription>
                {componentText('stream.editDiscardDescription')}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{componentText('stream.editDiscardCancel')}</AlertDialogCancel>
              <AlertDialogAction
                disabled={pending}
                onClick={() => {
                  pendingNavigation?.()
                  onCancel()
                }}
              >
                {componentText('stream.editDiscardConfirm')}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialogPortal>
      </AlertDialog>
      <ComposerEditor
        draft={draft}
        inputRef={inputRef}
        maxHeight={REVISION_EDITOR_MAX_HEIGHT}
        maxRows={REVISION_EDITOR_MAX_ROWS}
        unstyled
        className="block w-full resize-none border-0 bg-transparent p-0 text-[length:var(--vds-font-body-lv2)] leading-[var(--vds-lh-body-lv2)] font-[var(--vds-fw-regular)] text-[var(--vds-text-primary)] outline-none"
        disabled={pending}
        aria-label={allowAttachments ? t('revision.input') : componentText('stream.editMessage')}
        references={attachments.map((reference, index) => ({
          key: `${reference.type}:${reference.id}:${index}`,
          content: (
            <ReferenceAttachment
              icon={<FileText size={16} />}
              label={reference.title}
              onClose={
                pending
                  ? undefined
                  : () =>
                      setAttachments((current) =>
                        current.filter((_, position) => position !== index)
                      )
              }
            />
          ),
          onRemove: pending
            ? undefined
            : () =>
                setAttachments((current) => current.filter((_, position) => position !== index)),
        }))}
        onChange={() => setFailed(false)}
        onKeyDown={(event) => {
          if (
            event.key === 'Enter' &&
            !event.shiftKey &&
            !event.nativeEvent.isComposing &&
            event.keyCode !== COMPOSITION_KEY_CODE
          ) {
            event.preventDefault()
            event.stopPropagation()
            void submit()
          }
        }}
      />
      {failed && (
        <Alert className="mt-[var(--vds-space-3)]">
          {allowAttachments ? t('revision.failed') : componentText('stream.forkFailed')}
        </Alert>
      )}
      {allowAttachments && (
        <Input
          ref={fileRef}
          type="file"
          multiple
          className="hidden"
          disabled={pending}
          aria-label={t('revision.attach')}
          onChange={(event) => {
            const files = Array.from(event.target.files ?? [])
            setAttachments((current) => [
              ...current,
              ...files
                .map((file) => {
                  const path = window.scholarseed.pathForFile?.(file) || file.name
                  return {
                    type: 'file',
                    id: path,
                    title: file.name,
                    path,
                    size: file.size,
                    mediaType: file.type,
                  }
                })
                .filter(
                  (file) =>
                    !current.some(
                      (reference) => reference.type === file.type && reference.id === file.id
                    )
                ),
            ])
            event.target.value = ''
          }}
        />
      )}
      <div className="mt-[var(--vds-message-revision-spacing)] flex flex-wrap items-center gap-[var(--vds-space-2)]">
        {allowAttachments && (
          <IconButton
            label={t('revision.attach')}
            icon={<Plus size={20} />}
            variant="ghost"
            disabled={pending}
            onClick={() => fileRef.current?.click()}
          />
        )}
        <div className="ml-auto flex flex-wrap gap-[var(--vds-space-2)]">
          <Button variant="outline" size="sm" disabled={pending} onClick={onCancel}>
            {t('revision.cancel')}
          </Button>
          <Button
            variant="primary"
            size="sm"
            disabled={pending || !value.trim()}
            onClick={() => void submit()}
          >
            {pending
              ? t('revision.submitting')
              : allowAttachments
                ? t('revision.submit')
                : componentText('stream.editBranchSend')}
          </Button>
        </div>
      </div>
    </div>
  )
}
