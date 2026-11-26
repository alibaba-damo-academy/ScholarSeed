import React from 'react'
import { Trash2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import {
  EmptyState,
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
  Breadcrumb,
  BreadcrumbList,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbPage,
  BreadcrumbSeparator,
  PageSection,
  Switch,
  Tooltip,
} from '../../components/ui'
import { SettingsField, SettingsGroup, SettingsPage } from '../../components/business/Settings'
import { FileFormatIcon } from '../../components/primitive/FileIcon'
import { revealLabelKey } from '../../fileOpen'
import { Icon } from '../../icons'
import { useMemory, type MemoryGroup } from './context'
import { memoryFiles } from './files'
import { MemoryPreview } from './Preview'
import { openMemoryPath } from './memories'
import { clearFailureReason, MemoryClearError, MemoryRequestError } from './errors'

export function MemorySettings(): React.JSX.Element | null {
  const { t, i18n } = useTranslation(['memory', 'resources'])
  const memory = useMemory()
  const [clearId, setClearId] = React.useState<string | null>(null)
  const [clearReport, setClearReport] = React.useState<{
    id: string
    name: string
    scope: MemoryGroup['scope']
    accountRevision?: number
    error: unknown
  } | null>(null)
  const [directoryId, setDirectoryId] = React.useState<string | null>(null)
  const [openError, setOpenError] = React.useState<string | null>(null)
  const [opening, setOpening] = React.useState(false)
  const [selectedPath, setSelectedPath] = React.useState<string | null>(null)
  if (!memory) return null
  const results = clearReport?.error instanceof MemoryClearError ? clearReport.error.results : null
  const reportVisible = clearReport && clearReport.accountRevision === memory.accountRevision
  const clearNotice = clearReport && (reportVisible || !memory.authenticated) && (
    <Alert
      tone="error"
      layout="stacked"
      title={t('clearResultTitle', {
        name:
          clearReport.scope === 'global' || !memory.authenticated
            ? t(clearReport.scope)
            : clearReport.name,
      })}
    >
      {results ? (
        (['perception', 'conversation'] as const).map((source) => {
          const library = t(source === 'perception' ? 'perceptionLibrary' : 'conversationLibrary')
          const result = results[source]
          if (result.status === 'fulfilled')
            return <p key={source}>{t('clearSucceeded', { library })}</p>
          const reasonKey = clearFailureReason(result.reason)
          const reason =
            typeof reasonKey === 'number'
              ? t('clearHttpError', { status: reasonKey })
              : t(reasonKey)
          const confirmedFailure =
            result.reason instanceof MemoryRequestError &&
            typeof reasonKey !== 'number' &&
            reasonKey !== 'clearUnknown'
          return (
            <p key={source}>
              {t(confirmedFailure ? 'clearFailed' : 'clearUnconfirmed', { library, reason })}
            </p>
          )
        })
      ) : (
        <p>{t('clearUnknown')}</p>
      )}
    </Alert>
  )
  if (memory.authenticated === false)
    return (
      <SettingsPage title={t('title')} description={t('modelDescription')}>
        {clearNotice}
        <EmptyState
          data-testid="memory-login-required"
          title={t('loginRequired')}
          description={t('loginHint')}
        />
      </SettingsPage>
    )
  const title = (group: MemoryGroup): string =>
    group.scope === 'global' ? t('global') : group.name
  const clearGroup = memory.groups.find((group) => group.id === clearId)
  const directory = memory.groups.find((group) => group.id === directoryId)
  const files = directory ? memoryFiles(directory) : []
  const openLocationLabel = t(revealLabelKey())
  const clearDisabled = (group?: MemoryGroup): boolean =>
    !group?.entries.length || Boolean(group.unavailable || memory.busy || !memory.librariesReady)
  const hasMemory = (group: MemoryGroup): boolean =>
    Boolean(group.unavailable || memoryFiles(group).length)
  const formatDate = (value: string): string =>
    new Intl.DateTimeFormat(i18n.language, {
      dateStyle: 'short',
      timeStyle: 'short',
    }).format(new Date(value))
  const openLocal = async (path: string): Promise<void> => {
    setOpenError(null)
    setOpening(true)
    try {
      const result = await openMemoryPath(path)
      if (!result.ok)
        setOpenError(
          t(
            result.applicationFailure?.code === 'desktop_bridge_unavailable'
              ? 'openUnavailable'
              : 'openFailed'
          )
        )
    } finally {
      setOpening(false)
    }
  }
  const errorNotice = openError && (
    <p
      role="alert"
      className="m-0 text-[length:var(--vds-font-body-lv1)] text-[var(--vds-error-text-primary)]"
    >
      {openError}
    </p>
  )
  const row = (group: MemoryGroup): React.JSX.Element => {
    const documents = memoryFiles(group)
    const openDirectory = (): void => {
      setOpenError(null)
      setDirectoryId(group.id)
      setSelectedPath(null)
    }
    return (
      <div
        key={group.id}
        className="flex min-w-0 items-center gap-[var(--vds-space-3)] p-[var(--vds-space-3)]"
        data-testid={`memory-group-row-${group.id}`}
      >
        <div className="grid min-w-0 flex-1 justify-items-start gap-[var(--vds-space-1)]">
          {group.scope === 'global' ? (
            <Button
              unstyled
              className="max-w-full cursor-pointer truncate text-left text-[length:var(--vds-font-body-lv2)] text-[var(--vds-text-primary)]"
              data-testid={`memory-directory-${group.id}`}
              onClick={openDirectory}
            >
              {title(group)}
            </Button>
          ) : (
            <span className="max-w-full truncate text-[length:var(--vds-font-body-lv2)] text-[var(--vds-text-primary)]">
              {title(group)}
            </span>
          )}
          <span className="text-[length:var(--vds-font-body-lv1)] text-[var(--vds-text-tertiary)]">
            {group.unavailable
              ? t('fileUnreadable')
              : documents.length
                ? t('fileCount', { count: documents.length })
                : t('empty')}
          </span>
        </div>
        {documents.length > 0 && (
          <time
            className="shrink-0 text-right text-[length:var(--vds-font-body-lv1)] text-[var(--vds-text-tertiary)]"
            dateTime={documents[0].updatedAt}
          >
            {formatDate(documents[0].updatedAt)}
          </time>
        )}
        {(group.scope === 'global' || group.unavailable || documents.length > 0) && (
          <div className="flex shrink-0 items-center gap-[var(--vds-space-1)]">
            <Tooltip
              content={openLocationLabel}
              contentClassName="!z-[var(--vds-z-modal-nested-flyout)]"
            >
              <IconButton
                icon={<Icon name="external" />}
                size="sm"
                variant="ghostIcon"
                label={openLocationLabel}
                title={undefined}
                disabled={opening || !group.path}
                data-testid={`memory-local-directory-${group.id}`}
                onClick={() => void openLocal(group.path)}
              />
            </Tooltip>
            <Tooltip
              content={t('clearConfirm')}
              contentClassName="!z-[var(--vds-z-modal-nested-flyout)]"
            >
              <span className="inline-flex has-[:disabled]:cursor-not-allowed">
                <IconButton
                  icon={<Trash2 className="text-[var(--vds-error-text-primary)]" />}
                  size="sm"
                  variant="ghost"
                  label={t('clear', { name: title(group) })}
                  title={undefined}
                  className="disabled:pointer-events-none"
                  disabled={clearDisabled(group)}
                  data-testid={`memory-clear-${group.id}`}
                  onClick={() => {
                    setClearReport(null)
                    setClearId(group.id)
                  }}
                />
              </span>
            </Tooltip>
            {group.scope === 'project' && (
              <Button
                size="sm"
                variant="outline"
                aria-label={t('viewProjectMemory', { name: title(group) })}
                data-testid={`memory-directory-${group.id}`}
                onClick={openDirectory}
              >
                {t('view')}
              </Button>
            )}
          </div>
        )}
      </div>
    )
  }
  if (directory)
    return (
      <SettingsPage
        data-testid="memory-files"
        title={
          <Breadcrumb className="!text-[length:var(--vds-font-subhead)] !leading-[var(--vds-lh-subhead)]">
            <BreadcrumbList>
              <BreadcrumbItem>
                <BreadcrumbLink
                  href="#"
                  className="!text-[var(--vds-text-tertiary)]"
                  data-testid="memory-files-back"
                  onClick={(event) => {
                    event.preventDefault()
                    setDirectoryId(null)
                    setOpenError(null)
                  }}
                >
                  {t('title')}
                </BreadcrumbLink>
              </BreadcrumbItem>
              <BreadcrumbSeparator />
              <BreadcrumbItem>
                <BreadcrumbPage>{title(directory)}</BreadcrumbPage>
              </BreadcrumbItem>
            </BreadcrumbList>
          </Breadcrumb>
        }
        description={directory.path && <span className="break-all">{directory.path}</span>}
      >
        {errorNotice}
        <div className="min-w-0" data-testid="memory-file-list">
          {files.length ? (
            <SettingsGroup>
              {files.map((file) => (
                <div
                  key={file.path}
                  className="flex min-w-0 items-center gap-[var(--vds-space-3)] p-[var(--vds-space-3)]"
                  data-testid={`memory-file-row-${file.name}`}
                >
                  <FileFormatIcon name={file.name} size="var(--vds-icon-8)" className="shrink-0" />
                  <div className="grid min-w-0 flex-1 justify-items-start gap-[var(--vds-space-1)]">
                    <Button
                      unstyled
                      className="max-w-full cursor-pointer truncate text-left text-[length:var(--vds-font-body-lv2)] leading-[var(--vds-lh-body-lv2)] text-[var(--vds-text-primary)]"
                      data-testid={`memory-file-${file.name}`}
                      onClick={() => setSelectedPath(file.path)}
                    >
                      {file.name}
                    </Button>
                  </div>
                  <time
                    className="shrink-0 text-right text-[length:var(--vds-font-body-lv1)] text-[var(--vds-text-tertiary)]"
                    dateTime={file.updatedAt}
                  >
                    {formatDate(file.updatedAt)}
                  </time>
                  <Tooltip
                    content={openLocationLabel}
                    contentClassName="!z-[var(--vds-z-modal-nested-flyout)]"
                  >
                    <IconButton
                      icon={<Icon name="external" />}
                      size="sm"
                      variant="ghostIcon"
                      label={t('openFile', { path: file.path })}
                      title={undefined}
                      data-testid={`memory-local-file-${file.name}`}
                      disabled={opening}
                      onClick={() => void openLocal(file.path)}
                    />
                  </Tooltip>
                </div>
              ))}
            </SettingsGroup>
          ) : (
            <p className="text-[var(--vds-text-tertiary)]">
              {t(directory.unavailable ? 'fileUnreadable' : 'empty')}
            </p>
          )}
        </div>
        <MemoryPreview
          file={files.find((file) => file.path === selectedPath) ?? null}
          onClose={() => setSelectedPath(null)}
          nested
        />
      </SettingsPage>
    )
  return (
    <SettingsPage
      title={t('title')}
      description={`${t('description')} ${t('modelDescription')}`}
      data-testid="memory-settings"
    >
      {errorNotice}
      {(!clearGroup || clearGroup.id !== clearReport?.id) && clearNotice}
      <PageSection title={t('behavior')}>
        <SettingsGroup>
          {memory.setCaptureEnabled && (
            <SettingsField title={t('capture')} description={t('captureDescription')}>
              <Switch
                label={t('capture')}
                checked={memory.captureEnabled}
                disabled={memory.busy || !memory.captureReady}
                onCheckedChange={(value) => {
                  void Promise.resolve(memory.setCaptureEnabled?.(value)).catch(() =>
                    setOpenError(t('requestFailed'))
                  )
                }}
                data-testid="memory-capture-switch"
              />
            </SettingsField>
          )}
          <SettingsField title={t('global')} description={t('globalDescription')}>
            <Switch
              label={t('global')}
              checked={memory.enabled.global}
              disabled={memory.busy || !memory.librariesReady}
              onCheckedChange={(value) => {
                void Promise.resolve(memory.setEnabled('global', value)).catch(() =>
                  setOpenError(t('requestFailed'))
                )
              }}
              data-testid="memory-global-switch"
            />
          </SettingsField>
          <SettingsField title={t('project')} description={t('projectDescription')}>
            <Switch
              label={t('project')}
              checked={memory.enabled.project}
              disabled={memory.busy || !memory.librariesReady}
              onCheckedChange={(value) => {
                void Promise.resolve(memory.setEnabled('project', value)).catch(() =>
                  setOpenError(t('requestFailed'))
                )
              }}
              data-testid="memory-project-switch"
            />
          </SettingsField>
        </SettingsGroup>
      </PageSection>
      <PageSection title={t('global')}>
        {memory.groups.some((group) => group.scope === 'global' && hasMemory(group)) ? (
          <SettingsGroup>
            {memory.groups.filter((group) => group.scope === 'global').map(row)}
          </SettingsGroup>
        ) : (
          <EmptyState
            variant="compact"
            title={
              <span className="text-[length:var(--vds-font-body-lv1)] leading-[var(--vds-lh-body-lv1)]">
                {t('noGlobalMemory')}
              </span>
            }
            data-testid="memory-global-empty"
          />
        )}
      </PageSection>
      <PageSection title={t('project')}>
        {memory.groups.some((group) => group.scope === 'project' && hasMemory(group)) ? (
          <SettingsGroup>
            {memory.groups.filter((group) => group.scope === 'project').map(row)}
          </SettingsGroup>
        ) : (
          <EmptyState
            variant="compact"
            title={
              <span className="text-[length:var(--vds-font-body-lv1)] leading-[var(--vds-lh-body-lv1)]">
                {t('noProjects')}
              </span>
            }
            data-testid="memory-project-empty"
          />
        )}
      </PageSection>
      <AlertDialog
        open={Boolean(clearGroup)}
        onOpenChange={(open) => {
          if (!open) {
            setClearId(null)
            setClearReport(null)
          }
        }}
      >
        <AlertDialogPortal>
          <AlertDialogContent
            tone="danger"
            className="!z-[var(--vds-z-modal-nested)]"
            overlayClassName="!z-[var(--vds-z-modal-nested-overlay)]"
          >
            <AlertDialogHeader>
              <AlertDialogTitle>
                {t('clearTitle', { name: clearGroup ? title(clearGroup) : '' })}
              </AlertDialogTitle>
              <AlertDialogDescription>{t('clearDescription')}</AlertDialogDescription>
            </AlertDialogHeader>
            {clearGroup?.id === clearReport?.id && clearNotice}
            <AlertDialogFooter>
              <AlertDialogCancel variant="ghost">{t('cancel')}</AlertDialogCancel>
              <AlertDialogAction
                variant="danger"
                disabled={clearDisabled(clearGroup)}
                data-testid="memory-clear-confirm"
                onClick={(event) => {
                  event.preventDefault()
                  if (clearGroup) {
                    setClearReport(null)
                    void Promise.resolve(memory.clear(clearGroup.id))
                      .then(() => setClearId(null))
                      .catch((error: unknown) =>
                        setClearReport({
                          id: clearGroup.id,
                          scope: clearGroup.scope,
                          name: clearGroup.name,
                          accountRevision: memory.accountRevision,
                          error,
                        })
                      )
                  }
                }}
              >
                {t('clearConfirm')}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialogPortal>
      </AlertDialog>
    </SettingsPage>
  )
}
