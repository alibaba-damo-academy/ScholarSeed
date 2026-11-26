import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import {
  Alert,
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogPortal,
  DialogTitle,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../components/ui'
import {
  isAttachmentAvailable,
  type LiteratureAttachmentSummary,
  type LiteratureDetail,
  type LiteratureSummary,
} from '../../contracts/literature'
import {
  activateLiteratureVersion,
  checkLiteratureVersions,
  compareLiteratureVersion,
  downloadLiteratureVersion,
  getLiterature,
  getSavedLiteratureVersionPreview,
  uploadLiteratureAttachment,
  type LiteratureVersionPreview,
} from './api'
import { PreviewPointTitle } from './Preview'

const VERSION_STACK = 'grid gap-[var(--space-2)]'
const VERSION_ACTIONS = 'flex flex-wrap items-center gap-[var(--space-2)]'
const VERSION_MUTED = 'text-[var(--text-secondary)]'
const CHECK_MESSAGES = {
  found: 'versions.checkState.found',
  unavailable: 'versions.checkState.unavailable',
  unsupported: 'versions.checkState.unsupported',
  unchanged: 'versions.checkState.unchanged',
  cached: 'versions.checkState.cached',
} as const

const SUMMARY_MESSAGES = {
  unavailable: 'versions.summary.unavailable',
  unchanged: 'versions.summary.unchanged',
} as const

const IMPACT_LABELS = {
  core: 'versions.summary.coreLabel',
  extension: 'versions.summary.extensionLabel',
  uncertain: 'versions.summary.uncertainLabel',
} as const

function availableVersions(item: LiteratureSummary): LiteratureAttachmentSummary[] {
  return item.attachments
    .filter(
      (attachment) =>
        attachment.role !== 'supplementary' &&
        (attachment.version_identifier || isAttachmentAvailable(attachment)) &&
        attachment.media_type === 'application/pdf'
    )
    .toSorted((first, second) => (second.created_at ?? '').localeCompare(first.created_at ?? ''))
}

export function hasNewLiteratureVersion(item: LiteratureSummary): boolean {
  const versions = availableVersions(item)
  return versions.length > 0 && versions[0].role === 'version'
}

export function LiteratureVersions({
  item,
  projectId,
  onChange,
  onOpenComparison,
}: {
  item: LiteratureDetail
  projectId: string | null
  onChange: () => Promise<void>
  onOpenComparison: (
    origin: LiteratureAttachmentSummary,
    destination: LiteratureAttachmentSummary,
    summary: LiteratureVersionPreview
  ) => Promise<boolean>
}): React.JSX.Element {
  const { t, i18n } = useTranslation('literature')
  const language = i18n.resolvedLanguage?.startsWith('zh') ? 'zh' : 'en'
  const [open, setOpen] = useState(false)
  const [source, setSource] = useState('')
  const [target, setTarget] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const [message, setMessage] = useState('')
  const [preview, setPreview] = useState<{ key: string; summary: LiteratureVersionPreview }>()
  const [lookupKey, setLookupKey] = useState('')
  const fileInput = useRef<HTMLInputElement>(null)
  const versions = availableVersions(item)
  const pending = hasNewLiteratureVersion(item)
  const destination = versions.find((entry) => entry.id === target)
  const origin = versions.find((entry) => entry.id === source)
  const canCompare = Boolean(origin && destination && source !== target)
  const hasTargetPdf = isAttachmentAvailable(destination)
  const hasSourcePdf = isAttachmentAvailable(origin)
  const canPreview = canCompare && hasTargetPdf && hasSourcePdf
  const previewKey = JSON.stringify([item.id, source, target, language])
  const summary = preview?.key === previewKey ? preview.summary : undefined
  const checkingSaved = open && canPreview && lookupKey !== previewKey
  const downloadableTarget =
    destination?.version_identifier && !hasTargetPdf ? destination : undefined
  const canCheck = [item.arxiv, item.doi, item.primary_attachment?.version_identifier].some(
    (identifier) => /v[1-9]\d*(?:\.pdf)?\/?$/i.test(identifier ?? '')
  )
  const changeRef = useRef(onChange)
  changeRef.current = onChange
  useEffect(() => {
    if (!canCheck) return
    let live = true
    void checkLiteratureVersions(item.id)
      .then((result) => {
        if (live && result.state === 'found') return changeRef.current()
        return undefined
      })
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [canCheck, item.id])

  useEffect(() => {
    if (!open || !canPreview) {
      setLookupKey('')
      return
    }
    let live = true
    void getSavedLiteratureVersionPreview(item.id, source, target, language)
      .then((saved) => {
        if (!live) return
        if (saved) setPreview({ key: previewKey, summary: saved })
        else
          setPreview((current) =>
            current?.key === previewKey && current.summary.saved ? undefined : current
          )
      })
      .catch(() => undefined)
      .finally(() => {
        if (live) setLookupKey(previewKey)
      })
    return () => {
      live = false
    }
  }, [canPreview, item.id, language, open, previewKey, source, target])

  function resetComparison(): void {
    setPreview(undefined)
    setError(false)
    setMessage('')
  }

  function showVersions(): void {
    if (target && destination) {
      setOpen(true)
      return
    }
    const newest = versions[0]
    const otherAvailableVersions = versions.filter(
      (entry) => entry.id !== newest?.id && isAttachmentAvailable(entry)
    )
    const sourceVersion =
      otherAvailableVersions.find((entry) => entry.role === 'primary') ?? otherAvailableVersions[0]
    setTarget(newest?.id ?? '')
    setSource(sourceVersion?.id ?? '')
    resetComparison()
    setOpen(true)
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

  async function fetchNewVersion(): Promise<void> {
    let remote = downloadableTarget
    if (!remote) {
      const result = await checkLiteratureVersions(item.id)
      if (result.state !== 'found' && result.state !== 'cached') {
        setMessage(t(CHECK_MESSAGES[result.state]))
        return
      }
      const refreshed = await getLiterature(item.id, projectId ?? undefined)
      remote = availableVersions(refreshed).find(
        (version) =>
          version.role === 'version' &&
          version.version_identifier &&
          !isAttachmentAvailable(version)
      )
      if (!remote) {
        await onChange()
        setMessage(t(CHECK_MESSAGES[result.state]))
        return
      }
    }
    await downloadLiteratureVersion(item.id, remote.id)
    setTarget(remote.id)
    if (!source || source === remote.id) setSource(item.primary_attachment?.id ?? '')
    resetComparison()
    await onChange()
  }

  const referencedNotes = (item.notes ?? []).filter((note) =>
    [
      ...(note.provenance?.unreferenced_sources ?? []),
      ...(note.provenance?.paragraphs.flatMap((paragraph) => [
        ...paragraph.sources,
        ...(paragraph.paper_sources ?? []),
      ]) ?? []),
    ].some((reference) => reference.record_target.subject_id === source)
  )
  const summaryText =
    summary &&
    (summary.state === 'changed'
      ? t('versions.summary.generationFailed')
      : t(SUMMARY_MESSAGES[summary.state]))
  const versionLabel = (version: LiteratureAttachmentSummary): string =>
    version.role === 'primary' ? t('versions.currentVersion', { name: version.name }) : version.name

  return (
    <>
      <Button
        variant="secondary"
        size="sm"
        onClick={showVersions}
        data-testid="literature-versions"
      >
        {pending ? t('versions.newVersion') : t('versions.title')}
      </Button>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!busy) setOpen(next)
        }}
      >
        <DialogPortal>
          <DialogContent
            data-testid="literature-version-dialog"
            className="max-h-[var(--library-relation-dialog-max-height)] overflow-y-auto sm:max-w-[var(--sheet-side-width)]"
          >
            <DialogHeader>
              <div className={VERSION_ACTIONS}>
                <DialogTitle>{t('versions.title')}</DialogTitle>
                {pending && (
                  <Badge size="sm" tone="success">
                    {t('versions.newVersion')}
                  </Badge>
                )}
              </div>
              <DialogDescription className="wrap-anywhere">
                {t('versions.description')}
              </DialogDescription>
            </DialogHeader>
            <div className={VERSION_STACK}>
              <div className={VERSION_ACTIONS}>
                <span>{t('versions.target')}</span>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={busy || (!canCheck && !downloadableTarget)}
                  onClick={() => void run(fetchNewVersion)}
                >
                  {t('versions.check')}
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={busy}
                  onClick={() => fileInput.current?.click()}
                >
                  {t('versions.import')}
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={busy || destination?.role !== 'version' || !hasTargetPdf}
                  onClick={() =>
                    void run(async () => {
                      await activateLiteratureVersion(item.id, target)
                      await onChange()
                      setMessage(t('versions.activated'))
                    })
                  }
                >
                  {t('versions.activate')}
                </Button>
                <Input
                  ref={fileInput}
                  className="hidden"
                  type="file"
                  accept="application/pdf,.pdf"
                  aria-label={t('versions.import')}
                  onChange={(event) => {
                    const file = event.currentTarget.files?.[0]
                    event.currentTarget.value = ''
                    if (!file) return
                    void run(async () => {
                      const uploaded = (await uploadLiteratureAttachment(
                        item.id,
                        file,
                        false,
                        true
                      )) as { id: string }
                      resetComparison()
                      setSource(item.primary_attachment?.id ?? '')
                      setTarget(uploaded.id)
                      await onChange()
                    })
                  }}
                />
              </div>
              {versions.length ? (
                <>
                  <Select
                    value={target}
                    disabled={busy}
                    onValueChange={(value) => {
                      setTarget(value)
                      if (source === value || !source)
                        setSource(
                          versions.find(
                            (version) => version.id !== value && isAttachmentAvailable(version)
                          )?.id ?? ''
                        )
                      resetComparison()
                    }}
                  >
                    <SelectTrigger aria-label={t('versions.target')}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {versions.map((version) => (
                        <SelectItem key={version.id} value={version.id}>
                          {versionLabel(version)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {downloadableTarget && (
                    <p className={VERSION_MUTED}>{t('versions.metadataOnly')}</p>
                  )}
                  {versions.length > 1 ? (
                    <label className={VERSION_STACK}>
                      {t('versions.source')}
                      <Select
                        value={source}
                        disabled={busy}
                        onValueChange={(value) => {
                          setSource(value)
                          resetComparison()
                        }}
                      >
                        <SelectTrigger aria-label={t('versions.source')}>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {versions
                            .filter((version) => version.id !== target)
                            .map((version) => (
                              <SelectItem key={version.id} value={version.id}>
                                {versionLabel(version)}
                              </SelectItem>
                            ))}
                        </SelectContent>
                      </Select>
                    </label>
                  ) : null}
                  <div className={VERSION_ACTIONS}>
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={busy || checkingSaved || !canPreview}
                      onClick={() =>
                        void run(async () => {
                          const result = await compareLiteratureVersion(
                            item.id,
                            source,
                            target,
                            language,
                            summary?.saved
                          )
                          setPreview({ key: previewKey, summary: result })
                        })
                      }
                    >
                      {summary?.saved ? t('versions.regeneratePreview') : t('versions.preview')}
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={busy || checkingSaved || !canPreview}
                      onClick={() =>
                        void run(async () => {
                          if (!origin || !destination) return
                          const comparison =
                            summary?.sections || summary?.state === 'unchanged'
                              ? summary
                              : await compareLiteratureVersion(item.id, source, target, language)
                          setPreview({ key: previewKey, summary: comparison })
                          if (await onOpenComparison(origin, destination, comparison))
                            setOpen(false)
                          else setError(true)
                        })
                      }
                    >
                      {t('versions.compareSideBySide')}
                    </Button>
                  </div>
                </>
              ) : (
                <p className={VERSION_MUTED}>{t('versions.noVersions')}</p>
              )}
              {summary ? (
                <section
                  className={
                    VERSION_STACK + ' border-t border-[var(--divider-default)] pt-[var(--space-3)]'
                  }
                  data-testid="literature-version-preview"
                >
                  <div className={VERSION_ACTIONS}>
                    <h3 className="font-[var(--fw-medium)]">{t('versions.summary.title')}</h3>
                    {summary.state === 'changed' && Boolean(summary.sections?.length) && (
                      <Badge tone={summary.impact === 'extension' ? 'brand' : 'neutral'}>
                        {t(IMPACT_LABELS[summary.impact])}
                      </Badge>
                    )}
                  </div>
                  {summary.sections?.length ? (
                    <ol
                      className="grid list-decimal gap-[var(--space-3)] pl-[var(--space-5)]"
                      data-testid="literature-version-preview-text"
                    >
                      {summary.sections.map(({ title, sentences, category }) => (
                        <li key={title} className="wrap-anywhere">
                          <h4>
                            <PreviewPointTitle title={title} category={category} />
                          </h4>
                          <p>{sentences.join(language === 'zh' ? '' : ' ')}</p>
                        </li>
                      ))}
                    </ol>
                  ) : (
                    <p
                      className="whitespace-pre-line wrap-anywhere"
                      data-testid="literature-version-preview-text"
                    >
                      {summaryText}
                    </p>
                  )}
                </section>
              ) : null}
              {origin?.has_reading ? (
                <p className={VERSION_MUTED}>{t('versions.reviewReading')}</p>
              ) : null}
              {referencedNotes.length ? (
                <p className={VERSION_MUTED}>
                  {t('versions.reviewNotes', {
                    notes: referencedNotes
                      .map((note) => note.title)
                      .join(t('versions.sectionSeparator')),
                  })}
                </p>
              ) : null}
            </div>
            <div className={VERSION_STACK}>
              {busy || checkingSaved ? (
                <p role="status" className={VERSION_MUTED}>
                  {t('versions.working')}
                </p>
              ) : null}
              {error ? <Alert tone="error" title={t('versions.error')} /> : null}
              {message ? <p role="status">{message}</p> : null}
            </div>
          </DialogContent>
        </DialogPortal>
      </Dialog>
    </>
  )
}
