import React from 'react'
import { useTranslation } from 'react-i18next'
import { EllipsisVertical } from 'lucide-react'

import {
  appsForFile,
  downloadSessionFile,
  getSessionFiles,
  openPathWith,
  revealSystemPath,
  type OpenWithApp,
} from '../../api'
import { absoluteSessionFilePath } from '../../components/markdown/links'
import { describeChatFileLink, type ChatFileLinkKind } from './api'
import { writeClipboard } from '../../components/primitive/clipboard'
import { PRODUCT_MENU_CONTENT_CLASS } from '../../components/primitive/menu'
import { FileFormatIcon } from '../../components/primitive/FileIcon'
import {
  CITATION_MARKER_CLASS,
  CitationMarker,
  CitationMarkerTitle,
} from '../../components/primitive/Citation'
import {
  Button,
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
  IconButton,
  Tooltip,
  useToast,
} from '../../components/ui'

export function ProjectSourceLink({
  name,
  onOpen,
}: {
  name: string
  onOpen: () => void
}): React.JSX.Element {
  return (
    <Tooltip content={name} className="max-w-full">
      <CitationMarker
        className={CITATION_MARKER_CLASS}
        label={name}
        aria-label={name}
        data-testid="project-source-link"
        onClick={onOpen}
      >
        <FileFormatIcon name={name} data-citation-icon />
        <CitationMarkerTitle title={name} file />
      </CitationMarker>
    </Tooltip>
  )
}

const MENU_CLASS_NAME = `${PRODUCT_MENU_CONTENT_CLASS} text-[length:var(--font-body-lv2)]`
const SUBMENU_CLASS_NAME = `${PRODUCT_MENU_CONTENT_CLASS} max-w-[var(--model-menu-max-width)] overflow-y-auto text-[length:var(--font-body-lv2)]`
const MENU_HINT_CLASS_NAME =
  'px-[var(--space-2)] py-[var(--space-2)] text-[length:var(--font-body-lv1)] text-[var(--text-tertiary)]'

export function SessionFileLink({
  className,
  children,
  actions,
  onOpen,
  path,
  sessionId,
  mode = 'link',
}: {
  className?: string
  children?: React.ReactNode
  actions?: React.ReactNode
  onOpen: () => void
  path: string
  sessionId: string
  mode?: 'link' | 'actions'
}): React.JSX.Element {
  const { t } = useTranslation('assistant')
  const { toast } = useToast()
  const [apps, setApps] = React.useState<OpenWithApp[] | null>(null)
  const [appsLoading, setAppsLoading] = React.useState(false)
  const [saving, setSaving] = React.useState(false)
  const [targetKind, setTargetKind] = React.useState<ChatFileLinkKind | 'unknown'>('unknown')
  const segments = path.split('/')
  const name = segments.at(-1) ?? path
  const Menu = mode === 'actions' ? DropdownMenu : ContextMenu
  const Content = mode === 'actions' ? DropdownMenuContent : ContextMenuContent
  const Item = mode === 'actions' ? DropdownMenuItem : ContextMenuItem
  const Separator = mode === 'actions' ? DropdownMenuSeparator : ContextMenuSeparator
  const Sub = mode === 'actions' ? DropdownMenuSub : ContextMenuSub
  const SubContent = mode === 'actions' ? DropdownMenuSubContent : ContextMenuSubContent
  const SubTrigger = mode === 'actions' ? DropdownMenuSubTrigger : ContextMenuSubTrigger

  const resolveEntry = async (): Promise<{
    kind: 'file' | 'directory'
    path: string
    absolute: string
  } | null> => {
    const described = await describeChatFileLink(sessionId, path)
    const resolvedPath = described.path || path
    if ((described.kind === 'file' || described.kind === 'directory') && described.root) {
      setTargetKind(described.kind)
      return {
        kind: described.kind,
        path: resolvedPath,
        absolute: absoluteSessionFilePath(described.root, resolvedPath),
      }
    }
    if (described.kind === 'missing') {
      setTargetKind('missing')
      return null
    }
    const resolvedSegments = resolvedPath.split('/')
    const resolvedName = resolvedSegments.at(-1) ?? resolvedPath
    const resolvedParent = resolvedSegments.slice(0, -1).join('/')
    const directory = await getSessionFiles(sessionId, resolvedParent)
    const entry = directory?.root
      ? directory.items.find((item) => item.name === resolvedName)
      : undefined
    if (!directory?.root || !entry) {
      setTargetKind('missing')
      return null
    }
    const kind = entry.dir ? 'directory' : 'file'
    setTargetKind(kind)
    return {
      kind,
      path: resolvedPath,
      absolute: absoluteSessionFilePath(directory.root, resolvedPath),
    }
  }

  const resolvePath = async (): Promise<string | null> => {
    const entry = await resolveEntry()
    return entry?.absolute ?? null
  }

  const withPath = async (action: (absolute: string) => Promise<void>): Promise<void> => {
    const absolute = await resolvePath()
    if (!absolute) {
      toast({ title: t('artifactEntry.notFound'), tone: 'error' })
      return
    }
    await action(absolute)
  }

  const loadApps = (): void => {
    if (appsLoading || apps !== null) return
    setAppsLoading(true)
    void withPath(async (absolute) => {
      setApps(await appsForFile(absolute))
    }).finally(() => setAppsLoading(false))
  }

  const saveAs = async (): Promise<void> => {
    if (saving) return
    setSaving(true)
    try {
      const described = await describeChatFileLink(sessionId, path)
      if (described.kind === 'directory') {
        toast({ title: t('artifactEntry.readFailed'), tone: 'error' })
        return
      }
      const resolvedPath = described.path || path
      const suggestedName = resolvedPath.split('/').at(-1) ?? name
      const file = await downloadSessionFile(sessionId, resolvedPath)
      if (!file) {
        toast({ title: t('artifactEntry.readFailed'), tone: 'error' })
        return
      }
      const result = await window.scholarseed?.saveFileCopy({
        suggestedName,
        bytes: file.bytes,
      })
      if (!result?.ok && !result?.canceled)
        toast({ title: t('artifactEntry.copyFailed'), tone: 'error' })
    } catch {
      toast({ title: t('artifactEntry.copyFailed'), tone: 'error' })
    } finally {
      setSaving(false)
    }
  }

  return (
    <Menu
      onOpenChange={(open) => {
        if (open) void resolveEntry()
        else setApps(null)
      }}
    >
      {mode === 'actions' ? (
        <DropdownMenuTrigger asChild>
          <IconButton
            data-testid="session-file-actions"
            label={t('artifactEntry.moreActions', { name })}
            icon={<EllipsisVertical />}
            size="sm"
            variant="ghostIcon"
          />
        </DropdownMenuTrigger>
      ) : (
        <ContextMenuTrigger asChild>
          <Button
            unstyled
            className={`inline cursor-pointer border-0 bg-transparent p-0 [font:inherit] text-[var(--link)] underline hover:text-[var(--link-hover)] focus-visible:[box-shadow:var(--focus-brand)] ${className ?? ''}`}
            data-testid="session-file-link"
            onClick={onOpen}
          >
            {children}
          </Button>
        </ContextMenuTrigger>
      )}
      <Content className={MENU_CLASS_NAME} data-testid="session-file-link-menu">
        <Item data-testid="session-file-link-open" onSelect={onOpen}>
          {t('artifactEntry.open')}
        </Item>
        {actions}
        {targetKind !== 'directory' && (
          <>
            <Sub>
              <SubTrigger
                openOnHover
                data-testid="session-file-link-open-with"
                onClick={loadApps}
                onMouseEnter={loadApps}
                onFocus={loadApps}
              >
                {t('artifactEntry.openWith')}
              </SubTrigger>
              <SubContent className={SUBMENU_CLASS_NAME}>
                {appsLoading && (
                  <div className={MENU_HINT_CLASS_NAME}>{t('artifactEntry.loadingApps')}</div>
                )}
                {!appsLoading && apps?.length === 0 && (
                  <div className={MENU_HINT_CLASS_NAME}>{t('artifactEntry.noApps')}</div>
                )}
                {apps?.map((app) => (
                  <Item
                    key={app.path}
                    onSelect={() =>
                      void withPath(async (absolute) => {
                        const result = await openPathWith(absolute, app.path)
                        if (!result.ok)
                          toast({
                            title: t('artifactEntry.openWithFailed', { app: app.name }),
                            description: result.error,
                            tone: 'error',
                          })
                      })
                    }
                  >
                    <span className="min-w-0 flex-1 truncate">{app.name}</span>
                    {app.isDefault && (
                      <span className="ml-auto text-[length:var(--font-body-lv1)] text-[var(--text-tertiary)]">
                        {t('artifactEntry.defaultApp')}
                      </span>
                    )}
                  </Item>
                ))}
              </SubContent>
            </Sub>
            <Separator />
            <Item
              data-testid="session-file-link-save-as"
              disabled={saving}
              onSelect={() => void saveAs()}
            >
              {t('artifactEntry.saveAs')}
            </Item>
          </>
        )}
        {targetKind === 'directory' && <Separator />}
        <Item
          data-testid="session-file-link-copy-path"
          onSelect={() =>
            void withPath(async (absolute) => {
              try {
                await writeClipboard(absolute)
                toast({ title: t('artifactEntry.pathCopied'), tone: 'success' })
              } catch {
                toast({ title: t('artifactEntry.copyPathFailed'), tone: 'error' })
              }
            })
          }
        >
          {t('artifactEntry.copyPath')}
        </Item>
        <Item
          data-testid="session-file-link-reveal"
          onSelect={() =>
            void withPath(async (absolute) => {
              const result = await revealSystemPath(absolute)
              if (!result.ok)
                toast({
                  title: t('artifactEntry.revealFailed'),
                  description: result.error,
                  tone: 'error',
                })
            })
          }
        >
          {t(
            window.scholarseed?.platform === 'darwin'
              ? 'artifactEntry.revealInFinder'
              : 'artifactEntry.revealInFileManager'
          )}
        </Item>
      </Content>
    </Menu>
  )
}
