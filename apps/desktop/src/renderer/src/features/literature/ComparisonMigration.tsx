import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import {
  Alert,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogPortal,
  DialogTitle,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../components/ui'
import { useApp } from '../../store'
import { pdfWorkbenchControl } from '../workbench/pdf/operationtools'
import { useWorkspaceController } from '../workbench/workspace'
import {
  autoMigrateLiteratureAnnotations,
  migrateLiteratureAnnotations,
  previewLiteratureMigration,
  resetLiteratureMigration,
  type LiteratureMigrationEntry,
  type LiteratureMigrationModel,
  type LiteratureMigrationPreview,
  type LiteratureVersionChoice,
  type LiteratureVersionSearches,
} from './api'
import { catalogue } from './catalog'
import { LiteratureMigration } from './Migration'
import {
  MIGRATION_REVIEW_PANEL,
  setMigrationReview,
  showVersionReaderPanel,
  useMigrationReview,
  type VersionComparison,
} from './placement'

const MIGRATION_MODELS = {
  'qwen3.8-max': 'Qwen 3.8 Max',
  'qwen3.8-flash': 'Qwen 3.8 Flash',
} satisfies Record<LiteratureMigrationModel, string>

export function ComparisonMigration({ comparison }: { comparison: VersionComparison }) {
  const { t, i18n } = useTranslation('literature')
  const { act } = useApp()
  const workspace = useWorkspaceController()
  const { literatureId, origin, destination, originalTab, revisedTab } = comparison
  const source = origin.id
  const target = destination.id
  const language = i18n.resolvedLanguage?.startsWith('zh') ? 'zh' : 'en'
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const [message, setMessage] = useState('')
  const [migration, setMigration] = useState<LiteratureMigrationPreview>()
  const [migrationModel, setMigrationModel] = useState<LiteratureMigrationModel>('qwen3.8-max')
  const [choices, setChoices] = useState<Record<string, LiteratureVersionChoice>>({})
  const [searches, setSearches] = useState<LiteratureVersionSearches>({})
  const [drafts, setDrafts] = useState<Record<string, { text: string; page: string }>>({})
  const [restoredEntry, setRestoredEntry] = useState<string>()
  const review = useMigrationReview()

  useEffect(() => {
    if (review?.phase !== 'returning' || review.returnTabId !== revisedTab || review.origin.id !== source)
      return
    setMigration(review.preview)
    setMigrationModel((current) => review.preview.analysis?.model ?? current)
    setChoices(review.choices)
    setSearches(review.searches)
    setDrafts(review.drafts)
    setRestoredEntry(review.entry.id)
    setOpen(true)
    setMigrationReview()
  }, [review, revisedTab, source])

  function openPdf(attachmentId: string, page: number): void {
    const tabId = attachmentId === source ? originalTab : revisedTab
    const control = pdfWorkbenchControl(tabId)
    setOpen(false)
    if (control) {
      workspace.focusTab(tabId)
      control.navigate(page)
    } else {
      void act.openLiteratureAttachment(literatureId, attachmentId, page, { projectId: workspace.projectId })
    }
  }

  function openReviewReader(entry: LiteratureMigrationEntry, page: number): void {
    if (!migration) return
    setMigrationReview({
      literatureId,
      origin,
      destination,
      preview: migration,
      choices,
      searches,
      drafts,
      entry,
      returnTabId: revisedTab,
      phase: 'reading',
    })
    workspace.setSelection(revisedTab, null)
    if (showVersionReaderPanel(workspace, revisedTab, MIGRATION_REVIEW_PANEL, page)) {
      setOpen(false)
    } else {
      setMigrationReview()
      setError(true)
    }
  }

  async function run(operation: () => Promise<void>): Promise<void> {
    setBusy(true)
    setError(false)
    setMessage('')
    try {
      await operation()
    } catch {
      setError(true)
    } finally {
      setBusy(false)
    }
  }

  async function loadMigration(
    nextSearches: LiteratureVersionSearches,
    recommend = false,
    retainSuggestions = true
  ): Promise<void> {
    const result = await previewLiteratureMigration(
      literatureId, source, target, nextSearches,
      recommend ? { language, model: migrationModel } : undefined
    )
    const previous = retainSuggestions && !recommend && result.source_revision === migration?.source_revision
      ? migration
      : undefined
    const suggestions = new Map(previous?.entries.map((entry) => [entry.id, entry]))
    if (previous) {
      result.analysis = previous.analysis
      result.entries = result.entries.map((entry) => {
        const suggestion = suggestions.get(entry.id)
        return suggestion && suggestion.state !== 'migrated' && entry.state !== 'migrated'
          && nextSearches[entry.id] === searches[entry.id]
          ? suggestion
          : entry
      })
    }
    setMigration(result)
    setSearches(nextSearches)
    setChoices((current) =>
      Object.fromEntries(
        Object.entries(current).filter(([id]) => {
          const entry = result.entries.find((entry) => entry.id === id)
          return entry && entry.state !== 'migrated'
        })
      )
    )
  }

  const feedback = (
    <>
      {busy && <p role="status" className="text-[var(--vds-text-secondary)]">{t('versions.working')}</p>}
      {error && <Alert tone="error" title={t('versions.error')} />}
      {message && <p role="status">{message}</p>}
    </>
  )

  return (
    <section className="grid min-w-0 gap-[var(--vds-space-2)] border-t border-[var(--vds-divider-default)] pt-[var(--vds-space-3)]">
      <h3 className="font-[var(--vds-fw-medium)]">{t('versions.migration.title')}</h3>
      <div className="flex flex-wrap items-center gap-[var(--vds-space-1)]">
        <Button
          size="sm"
          variant="secondary"
          disabled={busy}
          onClick={() => void run(async () => {
            await loadMigration(searches, migration?.analysis?.model !== migrationModel)
            setOpen(true)
          })}
        >
          {t('versions.migrate')}
        </Button>
        <Button
          size="sm"
          disabled={busy}
          onClick={() => void run(async () => {
            const result = await autoMigrateLiteratureAnnotations(literatureId, source, target, language, migrationModel)
            setMigration(undefined)
            setChoices({})
            catalogue.reload()
            setMessage(t('versions.migration.autoDone', result))
          })}
        >
          {t('versions.autoMigrate')}
        </Button>
        <Select
          size="sm"
          value={migrationModel}
          disabled={busy}
          onValueChange={(model) => setMigrationModel(model as LiteratureMigrationModel)}
        >
          <SelectTrigger className="w-auto" aria-label={t('versions.migration.model')}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {Object.entries(MIGRATION_MODELS).map(([id, label]) => (
              <SelectItem key={id} value={id}>{label}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {!open && feedback}
      <Dialog open={open} onOpenChange={(next) => { if (!busy) setOpen(next) }}>
        <DialogPortal>
          <DialogContent
            data-testid="literature-migration-dialog"
            className={migration?.entries.length
              ? 'max-h-[var(--vds-library-relation-dialog-max-height)] !w-[var(--vds-library-migration-dialog-width)] overflow-y-auto'
              : 'max-h-[var(--vds-library-relation-dialog-max-height)] overflow-y-auto sm:max-w-[var(--vds-sheet-side-width)]'}
          >
            <DialogHeader>
              <DialogTitle>{t('versions.migrate')}</DialogTitle>
              <DialogDescription>
                {t('versions.migration.pair', { original: origin.name, target: destination.name })}
              </DialogDescription>
              <div>
                <Button size="sm" variant="secondary" disabled={busy} onClick={() => setOpen(false)}>
                  {t('versions.migration.back')}
                </Button>
              </div>
            </DialogHeader>
            {feedback}
            {migration && (
              <LiteratureMigration
                literatureId={literatureId}
                origin={origin}
                destination={destination}
                entries={migration.entries}
                initialEntryId={restoredEntry}
                analysis={migration.analysis}
                busy={busy}
                choices={choices}
                drafts={drafts}
                onChoose={(id, location) => {
                  setChoices((current) => {
                    const next = { ...current }
                    if (location) next[id] = location
                    else delete next[id]
                    return next
                  })
                }}
                onChooseReliable={() => {
                  setChoices((current) => {
                    const recommended = migration.entries.filter(
                      (entry) => entry.state === 'ready' && !current[entry.id]?.manual
                    )
                    const allSelected = recommended.every((entry) => current[entry.id])
                    const next = { ...current }
                    for (const entry of recommended) {
                      if (allSelected) delete next[entry.id]
                      else next[entry.id] = entry.locations[0]
                    }
                    return next
                  })
                }}
                onRetrySuggestions={() => void run(() => loadMigration(searches, true))}
                onDraft={(id, draft) => setDrafts((current) => ({ ...current, [id]: draft }))}
                onFind={(id, draft) => {
                  void run(async () => {
                    setChoices(({ [id]: _, ...rest }) => rest)
                    await loadMigration({
                      ...searches,
                      [id]: { text: draft.text.trim(), page: Number(draft.page) || undefined },
                    })
                  })
                }}
                onCommit={() => {
                  void run(async () => {
                    const result = await migrateLiteratureAnnotations(
                      literatureId,
                      source,
                      target,
                      migration,
                      searches,
                      choices
                    )
                    await loadMigration(searches)
                    catalogue.reload()
                    setMessage(t('versions.copied', { count: result.copied }))
                  })
                }}
                onReset={() => {
                  void run(async () => {
                    const result = await resetLiteratureMigration(literatureId, source, target, migration)
                    setChoices({})
                    setDrafts({})
                    await loadMigration({}, false, false)
                    catalogue.reload()
                    setMessage(t('versions.migration.resetDone', { count: result.removed }))
                  })
                }}
                onOpenPage={openPdf}
                onOpenReader={openReviewReader}
              />
            )}
          </DialogContent>
        </DialogPortal>
      </Dialog>
    </section>
  )
}
