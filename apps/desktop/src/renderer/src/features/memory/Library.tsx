import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPortal,
  AlertDialogTitle,
  Button,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogPortal,
  DialogTitle,
  ScrollArea,
} from '../../components/ui'
import {
  clearMemoryLibrary,
  getMemoryOverview,
  memoryErrorKey,
  type MemoryLibraryTarget,
  type MemoryScope,
  type MemoryOverview,
} from './memories.ts'

interface MemoryLibraryActionsProps {
  target: MemoryLibraryTarget | null
  clearDisabled?: boolean
  onCleared?: () => void
}

/** The server resolves this session or registered project; no namespace is chosen by the UI. */
export function MemoryLibraryActions({
  target,
  clearDisabled,
  onCleared,
}: MemoryLibraryActionsProps): React.JSX.Element {
  const { t } = useTranslation('conversation')
  const { t: uiText } = useTranslation('ui')
  const [dialog, setDialog] = useState<'overview' | 'clear' | null>(null)
  const [scope, setScope] = useState<MemoryScope>(target ? 'project' : 'global')
  const [overview, setOverview] = useState<MemoryOverview | null>(null)
  const [loading, setLoading] = useState(false)
  const [clearing, setClearing] = useState(false)
  const [error, setError] = useState<ReturnType<typeof memoryErrorKey> | ''>('')
  const [cleared, setCleared] = useState<MemoryScope | null>(null)
  const [refresh, setRefresh] = useState(0)
  const active = useRef(true)
  const clearPending = useRef(false)
  const targetKey = !target
    ? ''
    : 'sessionId' in target
      ? `session:${target.sessionId}`
      : `project:${target.projectId}`

  useEffect(() => {
    active.current = true
    return () => {
      active.current = false
    }
  }, [])
  useEffect(() => {
    let current = true
    if (!dialog) return
    setLoading(true)
    setOverview(null)
    setError('')
    void getMemoryOverview(target, scope)
      .then((result) => {
        if (current) setOverview(result)
      })
      .catch((failure: unknown) => {
        if (current) setError(memoryErrorKey(failure))
      })
      .finally(() => {
        if (current) setLoading(false)
      })
    return () => {
      current = false
    }
  }, [dialog, targetKey, refresh, scope])

  const overviewDimensions = [
    ['personal_context', t('memory.dimensions.personal_context')],
    ['collaboration_process', t('memory.dimensions.collaboration_process')],
    ['research_question', t('memory.dimensions.research_question')],
    ['research_implementation', t('memory.dimensions.research_implementation')],
    ['output_requirements', t('memory.dimensions.output_requirements')],
  ] as const

  const openClear = (nextScope: MemoryScope): void => {
    setScope(nextScope)
    setOverview(null)
    setLoading(true)
    setDialog('clear')
  }
  const isGlobal = scope === 'global'
  const clearTitle = t(isGlobal ? 'memory.globalClearTitle' : 'memory.clearTitle')
  const busyKey = isGlobal ? 'memory.globalLibraryBusy' : 'memory.libraryBusy'
  const clear = async (): Promise<void> => {
    if ((!target && !isGlobal) || clearPending.current || !overview?.can_clear) return
    clearPending.current = true
    setClearing(true)
    setError('')
    try {
      await clearMemoryLibrary(target, scope)
      if (active.current) {
        setDialog(null)
        setOverview(null)
        setCleared(scope)
        onCleared?.()
      }
    } catch (failure) {
      if (active.current) setError(memoryErrorKey(failure))
    } finally {
      clearPending.current = false
      if (active.current) setClearing(false)
    }
  }

  return (
    <>
      <Button
        variant="ghost"
        size="xs"
        onClick={() => setDialog('overview')}
        data-testid="memory-view-overview"
      >
        {t('memory.viewOverview')}
      </Button>
      <Button
        variant="ghost"
        size="xs"
        disabled={!target || clearDisabled}
        title={
          !target ? t('memory.noProject') : clearDisabled ? t('memory.libraryBusy') : undefined
        }
        onClick={() => openClear('project')}
        data-testid="memory-clear-library"
      >
        {t('memory.clearLibrary')}
      </Button>
      <Button
        variant="ghost"
        size="xs"
        disabled={clearDisabled}
        title={clearDisabled ? t('memory.globalLibraryBusy') : undefined}
        onClick={() => openClear('global')}
        data-testid="memory-clear-global-library"
      >
        {t('memory.clearGlobalLibrary')}
      </Button>
      {cleared && (
        <span role="status">
          {t(cleared === 'global' ? 'memory.globalCleared' : 'memory.cleared')}
        </span>
      )}
      <Dialog
        open={dialog === 'overview'}
        onOpenChange={(open) => {
          if (!open) setDialog(null)
        }}
      >
        <DialogPortal>
          <DialogContent
            data-testid="memory-overview-dialog"
            aria-label={t('memory.overviewTitle')}
          >
            <DialogHeader>
              <DialogTitle>{t('memory.overviewTitle')}</DialogTitle>
            </DialogHeader>
            <div className="flex gap-[var(--vds-space-2)]">
              <Button
                size="xs"
                variant={scope === 'global' ? 'secondary' : 'ghost'}
                aria-pressed={scope === 'global'}
                onClick={() => setScope('global')}
              >
                {t('memory.globalOverview')}
              </Button>
              <Button
                size="xs"
                variant={scope === 'project' ? 'secondary' : 'ghost'}
                aria-pressed={scope === 'project'}
                disabled={!target}
                onClick={() => setScope('project')}
              >
                {t('memory.projectOverview')}
              </Button>
            </div>
            {loading ? (
              <p role="status">{t('memory.overviewLoading')}</p>
            ) : error ? (
              <div role="alert">
                <p>{t(error)}</p>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setRefresh((value) => value + 1)}
                >
                  {t('memory.refresh')}
                </Button>
              </div>
            ) : overview?.empty ? (
              <p>{t('memory.overviewEmpty')}</p>
            ) : (
              <ScrollArea viewportClassName="max-h-[var(--vds-dialog-list-max-height)]">
                <div
                  data-testid="memory-overview-content"
                  className="space-y-[var(--vds-space-4)] break-words text-[length:var(--vds-font-body-lv2)] leading-[var(--vds-lh-body-lv2)]"
                >
                  {overviewDimensions.map(([dimension, label]) => {
                    const groups =
                      overview?.overview_groups.filter((group) => group.dimension === dimension) ??
                      []
                    if (!groups.some((group) => group.texts.length)) return null
                    return (
                      <section key={dimension} className="space-y-[var(--vds-space-1)]">
                        <h3 className="font-[var(--vds-fw-semibold)]">{label}</h3>
                        {groups.map(({ title, texts }) => (
                          <div key={JSON.stringify(title)} className="space-y-[var(--vds-space-1)]">
                            {title && <h4 className="font-[var(--vds-fw-semibold)]">{title}</h4>}
                            <ul className="list-disc space-y-[var(--vds-space-1)] pl-[var(--vds-space-5)]">
                              {texts.map((text, index) => (
                                <li key={index} className="whitespace-pre-wrap">
                                  {text}
                                </li>
                              ))}
                            </ul>
                          </div>
                        ))}
                      </section>
                    )
                  })}
                </div>
              </ScrollArea>
            )}
          </DialogContent>
        </DialogPortal>
      </Dialog>
      <AlertDialog
        open={dialog === 'clear'}
        onOpenChange={(open) => {
          if (!open && !clearPending.current) setDialog(null)
        }}
      >
        <AlertDialogPortal>
          <AlertDialogContent data-testid="memory-clear-confirm" aria-label={clearTitle}>
            <AlertDialogHeader>
              <AlertDialogTitle>{clearTitle}</AlertDialogTitle>
              <AlertDialogDescription>
                {t(isGlobal ? 'memory.globalClearDescription' : 'memory.clearDescription')}
              </AlertDialogDescription>
            </AlertDialogHeader>
            {loading && <p role="status">{t('memory.loading')}</p>}
            {error && <p role="alert">{t(error === 'memory.libraryBusy' ? busyKey : error)}</p>}
            {!loading && overview?.busy && <p role="status">{t(busyKey)}</p>}
            {!loading && overview && !overview.has_data && <p>{t('memory.overviewEmpty')}</p>}
            <AlertDialogFooter>
              <AlertDialogCancel disabled={clearing}>{uiText('cancel')}</AlertDialogCancel>
              {(error || overview?.busy) && (
                <Button
                  variant="outline"
                  disabled={clearing || loading}
                  onClick={() => setRefresh((value) => value + 1)}
                >
                  {t('memory.refresh')}
                </Button>
              )}
              <Button
                variant="danger"
                loading={clearing}
                disabled={loading || clearing || !overview?.can_clear}
                onClick={() => void clear()}
                aria-label={t('memory.clearConfirm')}
              >
                {t('memory.clearConfirm')}
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialogPortal>
      </AlertDialog>
    </>
  )
}
