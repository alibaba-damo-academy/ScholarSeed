import { perception } from '../../contracts/perception'
import '@milkdown/crepe/theme/common/style.css'
import '@milkdown/crepe/theme/frame.css'
import { createPortal } from 'react-dom'

import { EditorView as CodeEditorView } from '@codemirror/view'
import { Crepe, CrepeFeature } from '@milkdown/crepe'
import { toggleLinkCommand as openLinkEditorCommand } from '@milkdown/kit/component/link-tooltip'
import { commandsCtx, editorViewCtx, parserCtx, remarkCtx, schemaCtx } from '@milkdown/kit/core'
import type { Ctx } from '@milkdown/kit/ctx'
import { Slice, type Node as ProseNode } from '@milkdown/kit/prose/model'
import { selectAll } from '@milkdown/kit/prose/commands'
import {
  blockquoteSchema,
  bulletListSchema,
  orderedListSchema,
  clearTextInCurrentBlockCommand,
  emphasisSchema,
  headingSchema,
  inlineCodeSchema,
  isMarkSelectedCommand,
  isNodeSelectedCommand,
  linkSchema,
  paragraphSchema,
  setBlockTypeCommand,
  strongSchema,
} from '@milkdown/kit/preset/commonmark'
import { strikethroughSchema } from '@milkdown/kit/preset/gfm'
import { uploadConfig } from '@milkdown/kit/plugin/upload'
import { redoCommand, undoCommand } from '@milkdown/kit/plugin/history'
import { $prose, replaceAll } from '@milkdown/kit/utils'
import { TextSelection } from '@milkdown/kit/prose/state'
import type { EditorView } from '@milkdown/kit/prose/view'
import React, {
  type ReactNode,
  type RefCallback,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { useTranslation } from 'react-i18next'
import {
  Bold,
  Code2,
  Image,
  Italic,
  Link2,
  List,
  ListOrdered,
  Quote,
  Sigma,
  Strikethrough,
  Table2,
  Undo2,
} from 'lucide-react'

import {
  Alert,
  Button,
  Dialog,
  DialogPortal,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  IconButton,
  SearchBox,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Tooltip,
  TooltipContent,
  useToast,
} from '../../components/ui'
import { IconFont } from '../../components/primitive'
import { writeClipboard } from '../../components/primitive/clipboard'
import { useApp } from '../../store'
import { useSelectionActionContribution, type SelectionReplacement } from './actions'
import type { CitationResolution } from '../../contracts/citations'
import { WebNavigationContext } from '../../contracts/navigation'
import { configureCitationLinks, editDocumentLink, numericCitationPlugin } from './citations'
import { BibliographyCard } from './ReferencePreview'
import { bibliographyPreview } from './bibliography'
import {
  DOCUMENT_LINK_ATTRIBUTE,
  DOCUMENT_LINK_SELECTOR,
  documentLinkTarget,
  citationFailureMessage,
  navigateDocumentLink,
  type DocumentLinkTarget,
} from './links'
import {
  anchorCompatibilityPlugin,
  anchorHtmlSchema,
  markdownFragmentTarget,
  matchesMarkdownTarget,
} from './anchors'
import { preserveMarkdownReadingPosition } from './reading'
import { useImageFailureText } from './failure'
import { formatTextOnSave } from './format'
import { encodeTextForSave } from './text'
import {
  createMarkdownImageResolver,
  persistMarkdownImage,
  resolveSavedCitation,
  resolveArtifactCitation,
  resolveDocumentReference,
} from './api'
import {
  resolveMarkdownShortcut,
  suppressMarkdownDefaultShortcut,
  type ShortcutCommandId,
} from '../../shortcuts'
import {
  codeLanguageLabel,
  configureMathClipboard,
  installMathBlockInteraction,
  INLINE_MATH_NODE,
  literalLatexSchema,
  mathCompatibilityPlugin,
} from './mathematics'
import { MonacoDocument } from './MonacoDocument'
import { documentSelectionReveal } from './workspace'
import { flashSelection } from './reveal'
import {
  markdownSourceRange,
  markdownRenderedRange,
  whitespaceSelection,
  type MarkdownSyntaxNode,
} from './mapping'
import { tableColumnInheritancePlugin } from './table'
import { createMarkdownFindPlugin, markdownFindKey } from './highlight'
import {
  selectionFingerprint,
  selectionViewport,
  useDocumentWorkspace,
  useWorkspaceController,
  type DocumentViewKind,
} from './workspace'

const EDITOR_CONTENT_SELECTOR = '.ProseMirror'
const MARKDOWN_CITATION_MARKER_CLASS =
  'cursor-pointer text-[var(--vds-brand-text-primary)]! no-underline! focus-visible:outline focus-visible:outline-[var(--vds-brand-text-primary)]'
const REFERENCE_PREVIEW_CLOSE_MS = 180
const FRAGMENT_HIGHLIGHT_DURATION_MS = 1
const MARKDOWN_PAPER_CLASS =
  '!mx-auto !my-[var(--vds-space-6)] flex min-h-[calc(100%_-_var(--vds-space-6)*2)] w-[calc(100%_-_var(--vds-space-6)*2)] max-w-none flex-col rounded-[var(--vds-radius-2)] border border-[var(--vds-border-default)] bg-[var(--vds-bg-white-default)] !px-[calc(var(--vds-space-8)*2)] !py-[calc(var(--vds-space-8)*2)] shadow-[var(--vds-shadow-1-center)] [--crepe-font-default:var(--vds-font-main)] [--crepe-font-title:var(--vds-font-main)] [@container(max-width:760px)]:!mx-[var(--vds-space-3)] [@container(max-width:760px)]:!my-[var(--vds-space-3)] [@container(max-width:760px)]:w-[calc(100%_-_var(--vds-space-3)*2)] [@container(max-width:760px)]:!px-[var(--vds-space-8)] [@container(max-width:760px)]:!py-[var(--vds-space-8)] [&>.ProseMirror]:!m-0 [&>.ProseMirror]:!w-full [&>.ProseMirror]:!min-h-0 [&>.ProseMirror]:!flex-1 [&>.ProseMirror]:!border-0 [&>.ProseMirror]:!p-0 [&>.ProseMirror]:!outline-none [&>.ProseMirror]:!shadow-none [&>.ProseMirror]:!bg-transparent [&>.ProseMirror]:text-[var(--vds-text-primary)] [&>.ProseMirror]:text-[length:var(--vds-font-body-lv2)] [&>.ProseMirror]:leading-[var(--vds-lh-body-lv2)] [&>.ProseMirror]:![font-family:var(--vds-font-main)] [&>.ProseMirror]:![font-weight:var(--vds-fw-regular)] [&>.ProseMirror_:is(h1,h2,h3,h4,h5,h6)]:![font-weight:var(--vds-fw-semibold)] [&>.ProseMirror>:nth-child(1_of_:not(.ProseMirror-widget,.prosemirror-virtual-cursor))]:!mt-0'

const SOURCE_MAP_VERSION = 'milkdown-source-map-v3'
const CODE_EDITOR_SELECTOR = '.cm-editor'
const CODE_CONTENT_SELECTOR = '.cm-content'
const CODE_COPY_BUTTON_SELECTOR = '.milkdown-code-block .copy-button'
const CODE_BLOCK_SELECTOR = '.milkdown-code-block'
const ATOM_VALUE_ATTRIBUTE = 'value'
const RENDERED_BLOCK_SEPARATOR = ''
const SELECTION_TEXT_SEPARATOR = '\n'
const EMPTY_ICON = '<span aria-hidden="true"></span>'
const MARKDOWN_READONLY_ERROR = 'markdown_readonly'
const TOOLBAR_ICONS: Record<string, ReactNode> = {
  bold: <Bold size={16} />,
  italic: <Italic size={16} />,
  strikethrough: <Strikethrough size={16} />,
  h1: <IconFont type="icon-h1" />,
  h2: <IconFont type="icon-h2" />,
  h3: <IconFont type="icon-h3" />,
  'bullet-list': <List size={16} />,
  'ordered-list': <ListOrdered size={16} />,
  link: <Link2 size={16} />,
  code: <Code2 size={16} />,
  math: <Sigma size={16} />,
  quote: <Quote size={16} />,
  table: <Table2 size={16} />,
  image: <Image size={16} />,
}
const TOOLBAR_ITEMS = [
  { key: 'bold', labelKey: 'markdown.bold' },
  { key: 'italic', labelKey: 'markdown.italic' },
  { key: 'strikethrough', labelKey: 'markdown.strike' },
  { key: 'h1', labelKey: 'markdown.h1' },
  { key: 'h2', labelKey: 'markdown.h2' },
  { key: 'h3', labelKey: 'markdown.h3' },
  { key: 'bullet-list', labelKey: 'markdown.bullet' },
  { key: 'ordered-list', labelKey: 'markdown.numbered' },
  { key: 'link', labelKey: 'markdown.link' },
  { key: 'code', labelKey: 'markdown.inlineCode' },
  { key: 'math', labelKey: 'markdown.inlineMath' },
  { key: 'quote', labelKey: 'markdown.quote' },
  { key: 'table', labelKey: 'markdown.table' },
  { key: 'image', labelKey: 'markdown.image' },
] as const
interface MarkdownToolbarAction {
  key: string
  run: (ctx: Ctx) => void
  active: (ctx: Ctx) => boolean
}
const SLASH_MENU_SELECTOR = '.milkdown-slash-menu'
const MARKDOWN_SLASH_MENU_CLASS =
  '[&_.milkdown-slash-menu]:!z-[var(--vds-z-markdown-slash-menu)] [&_.milkdown-slash-menu]:!w-[var(--vds-markdown-slash-menu-width)] [&_.milkdown-slash-menu]:!max-h-[var(--vds-markdown-slash-menu-max-height)] [&_.milkdown-slash-menu]:!overflow-y-auto [&_.milkdown-slash-menu]:!border [&_.milkdown-slash-menu]:!border-[var(--vds-divider-default)] [&_.milkdown-slash-menu]:!rounded-[var(--vds-radius-5)] [&_.milkdown-slash-menu]:!bg-[var(--vds-bg-page)] [&_.milkdown-slash-menu]:!px-[calc(var(--vds-space-1)+var(--vds-space-half))] [&_.milkdown-slash-menu]:!py-[var(--vds-space-2)] [&_.milkdown-slash-menu]:!text-[var(--vds-text-primary)] [&_.milkdown-slash-menu]:!shadow-[var(--vds-markdown-slash-menu-shadow)] [&_.milkdown-slash-menu]:[scrollbar-width:thin] [&_.milkdown-slash-menu]:[scrollbar-color:var(--vds-markdown-slash-menu-scrollbar-color)_transparent] [&_.milkdown-slash-menu_.tab-group]:!hidden [&_.milkdown-slash-menu_.menu-groups]:!p-0 [&_.milkdown-slash-menu_.menu-group+.menu-group]:!mt-[var(--vds-markdown-slash-menu-group-gap)] [&_.milkdown-slash-menu_.menu-group+.menu-group]:!border-t [&_.milkdown-slash-menu_.menu-group+.menu-group]:!border-[var(--vds-divider-default)] [&_.milkdown-slash-menu_.menu-group+.menu-group]:!pt-[var(--vds-markdown-slash-menu-group-gap)] [&_.milkdown-slash-menu_.menu-groups_.menu-group_h6]:!block [&_.milkdown-slash-menu_.menu-groups_.menu-group_h6]:!px-[calc(var(--vds-space-2)+var(--vds-space-half))] [&_.milkdown-slash-menu_.menu-groups_.menu-group_h6]:!pb-[var(--vds-space-1)] [&_.milkdown-slash-menu_.menu-groups_.menu-group_h6]:!pt-[calc(var(--vds-space-1)+var(--vds-space-half))] [&_.milkdown-slash-menu_.menu-groups_.menu-group_h6]:!text-[var(--vds-text-tertiary)] [&_.milkdown-slash-menu_.menu-groups_.menu-group_h6]:!text-[length:var(--vds-markdown-slash-menu-heading-font-size)] [&_.milkdown-slash-menu_.menu-groups_.menu-group_h6]:!font-[var(--vds-fw-semibold)] [&_.milkdown-slash-menu_.menu-groups_.menu-group_h6]:!leading-[var(--vds-space-5)] [&_.milkdown-slash-menu_.menu-groups_.menu-group_h6]:!normal-case [&_.milkdown-slash-menu_li]:!relative [&_.milkdown-slash-menu_li]:!flex [&_.milkdown-slash-menu_li]:!h-[var(--vds-markdown-slash-menu-item-height)] [&_.milkdown-slash-menu_li]:!box-border [&_.milkdown-slash-menu_li]:!items-center [&_.milkdown-slash-menu_li]:!rounded-[var(--vds-radius-3)] [&_.milkdown-slash-menu_li]:!px-[calc(var(--vds-space-2)+var(--vds-space-half))] [&_.milkdown-slash-menu_li]:!text-[length:var(--vds-font-body-lv1)] [&_.milkdown-slash-menu_li:is(:hover,.hover)]:!bg-[var(--vds-bg-white-default)]'
const EDITOR_ACTION_SELECTOR = 'button,[role="button"],[role="menuitem"]'
const TOGGLE_INLINE_MATH_COMMAND = 'ToggleLatex'
const MARKDOWN_DELETION_KEYS = new Set(['Backspace', 'Delete'])
const MARKDOWN_FORMAT_SHORTCUTS: Partial<Record<ShortcutCommandId, string>> = {
  'markdown.bold': 'bold',
  'markdown.inlineCode': 'code',
  'markdown.italic': 'italic',
  'markdown.link': 'link',
  'markdown.strikethrough': 'strikethrough',
}
const MARKDOWN_HEADING_SHORTCUTS: Partial<Record<ShortcutCommandId, number | null>> = {
  'markdown.paragraph': null,
  'markdown.heading1': 1,
  'markdown.heading2': 2,
  'markdown.heading3': 3,
  'markdown.heading4': 4,
  'markdown.heading5': 5,
  'markdown.heading6': 6,
}

interface MarkdownFormatState {
  bold: boolean
  code: boolean
  italic: boolean
  latex: boolean
  link: boolean
  strike: boolean
}

interface MarkdownFindResult {
  current: number
  total: number
}

const FORMAT_ACTIONS = [
  { key: 'bold', labelKey: 'markdown.bold', stateKey: 'bold' },
  { key: 'italic', labelKey: 'markdown.italic', stateKey: 'italic' },
  { key: 'strikethrough', labelKey: 'markdown.strike', stateKey: 'strike' },
  { key: 'link', labelKey: 'markdown.link', stateKey: 'link' },
  { key: 'code', labelKey: 'markdown.inlineCode', stateKey: 'code' },
  { key: 'math', labelKey: 'markdown.inlineMath', stateKey: 'latex' },
] as const

const EMPTY_FORMAT_STATE: MarkdownFormatState = {
  bold: false,
  code: false,
  italic: false,
  latex: false,
  link: false,
  strike: false,
}

function markdownTextMatches(
  documentNode: ProseNode,
  query: string
): Array<{ from: number; to: number }> {
  const normalizedQuery = query.toLocaleLowerCase()
  if (!normalizedQuery) return []
  const matches: Array<{ from: number; to: number }> = []
  documentNode.descendants((node, position) => {
    if (!node.isTextblock) return true
    let text = ''
    const positions: number[] = []
    node.forEach((child, offset) => {
      if (!child.isText) return
      const childText = child.text ?? ''
      for (let index = 0; index < childText.length; index++)
        positions.push(position + 1 + offset + index)
      text += childText
    })
    const normalizedText = text.toLocaleLowerCase()
    let offset = 0
    while (offset <= normalizedText.length - normalizedQuery.length) {
      const found = normalizedText.indexOf(normalizedQuery, offset)
      if (found < 0) break
      const from = positions[found]
      const last = positions[found + normalizedQuery.length - 1]
      if (from !== undefined && last !== undefined) matches.push({ from, to: last + 1 })
      offset = found + Math.max(1, normalizedQuery.length)
    }
    return false
  })
  return matches
}

function occurrenceStarts(source: string, selected: string): number[] {
  const starts: number[] = []
  let offset = 0
  while (offset <= source.length - selected.length) {
    const found = source.indexOf(selected, offset)
    if (found < 0) break
    starts.push(found)
    offset = found + Math.max(1, selected.length)
  }
  return starts
}

function occurrenceCount(source: string, selected: string): number {
  return occurrenceStarts(source, selected).length
}

/** Text a document node contributes to the rendered stream, including atom Markdown values. */
function renderedLeafText(node: ProseNode): string {
  const text = node.type.spec.leafText?.(node)
  if (text !== undefined) return text
  const value: unknown = node.attrs[ATOM_VALUE_ATTRIBUTE]
  return typeof value === 'string' ? value : ''
}

function codeBlockStart(view: EditorView, code: CodeEditorView, position: number): number | null {
  const resolved = view.state.doc.resolve(position)
  const candidates = [
    resolved.depth > 0 ? resolved.before() : null,
    position,
    resolved.nodeBefore ? position - resolved.nodeBefore.nodeSize : null,
  ]
  for (const candidate of candidates) {
    if (candidate === null) continue
    const block = view.state.doc.nodeAt(candidate)
    if (
      block?.isTextblock &&
      block.content.size === code.state.doc.length &&
      view.nodeDOM(candidate)?.contains(code.dom)
    )
      return candidate
  }
  return null
}

function copyButtonFromTarget(target: EventTarget | null): HTMLElement | null {
  return target instanceof Element ? target.closest<HTMLElement>(CODE_COPY_BUTTON_SELECTOR) : null
}

function codeBlockCopyText(copyButton: HTMLElement): string | null {
  const editorHost = copyButton
    .closest<HTMLElement>(CODE_BLOCK_SELECTOR)
    ?.querySelector<HTMLElement>(CODE_EDITOR_SELECTOR)
  if (!editorHost) return null
  try {
    return CodeEditorView.findFromDOM(editorHost)?.state.doc.toString() ?? null
  } catch {
    return null
  }
}

/** Resolve a DOM point, using an embedded code editor's own coordinates inside code blocks. */
function editorPositionAtDOM(view: EditorView, node: Node, offset: number): number {
  const position = view.posAtDOM(node, offset)
  const element = node instanceof Element ? node : node.parentElement
  const content = element?.closest<HTMLElement>(CODE_CONTENT_SELECTOR)
  const host = content?.closest<HTMLElement>(CODE_EDITOR_SELECTOR)
  const code = host && view.dom.contains(host) ? CodeEditorView.findFromDOM(host) : null
  if (!code) return position
  // A node view without contentDOM reports a point before, inside or after its block.
  const start = codeBlockStart(view, code, position)
  if (start !== null) return start + 1 + code.posAtDOM(node, offset)
  return position
}

function editorPositionAtPoint(
  view: EditorView,
  host: HTMLElement | null,
  point: { x: number; y: number } | null
): number | null {
  if (!point) return null
  if (!host) return view.posAtCoords({ left: point.x, top: point.y })?.pos ?? null
  if (!view.dom.contains(host)) return null
  const code = CodeEditorView.findFromDOM(host)
  if (!code) return null
  const position = view.posAtDOM(host, 0)
  const start = codeBlockStart(view, code, position)
  const codePosition = code.posAtCoords(point)
  return start === null || codePosition === null ? null : start + 1 + codePosition
}

function syncCodeEditorSelections(
  view: EditorView,
  selection: { anchor: number; focus: number } | null
): void {
  const selectionFrom = selection ? Math.min(selection.anchor, selection.focus) : null
  const selectionTo = selection ? Math.max(selection.anchor, selection.focus) : null
  const forward = selection ? selection.anchor <= selection.focus : true
  view.dom.querySelectorAll<HTMLElement>(CODE_EDITOR_SELECTOR).forEach((host) => {
    const code = CodeEditorView.findFromDOM(host)
    if (!code) return
    const start = codeBlockStart(view, code, view.posAtDOM(host, 0))
    if (start === null) return
    const blockFrom = start + 1
    const blockTo = blockFrom + code.state.doc.length
    const from = selectionFrom === null ? blockFrom : Math.max(selectionFrom, blockFrom)
    const to = selectionTo === null ? blockFrom : Math.min(selectionTo, blockTo)
    const current = code.state.selection.main
    if (from < to) {
      const localFrom = from - blockFrom
      const localTo = to - blockFrom
      const anchor = forward ? localFrom : localTo
      const head = forward ? localTo : localFrom
      if (current.anchor !== anchor || current.head !== head) {
        code.dispatch({ selection: { anchor, head } })
      }
    } else if (!current.empty) {
      code.dispatch({ selection: { anchor: current.head } })
    }
  })
}

function syncCodeEditorPointerSelection(
  view: EditorView,
  start: { host: HTMLElement | null; x: number; y: number },
  host: HTMLElement | null,
  point: { x: number; y: number }
): void {
  const anchor = editorPositionAtPoint(view, start.host, start)
  const focus = editorPositionAtPoint(view, host, point)
  if (anchor === null || focus === null || anchor === focus) return
  syncCodeEditorSelections(view, { anchor, focus })
}

const HEADING_OPTIONS = [
  { labelKey: 'markdown.body', level: null },
  { labelKey: 'markdown.h1', level: 1 },
  { labelKey: 'markdown.h2', level: 2 },
  { labelKey: 'markdown.h3', level: 3 },
  { labelKey: 'markdown.h4', level: 4 },
  { labelKey: 'markdown.h5', level: 5 },
  { labelKey: 'markdown.h6', level: 6 },
] as const

function MarkdownHeader({
  modeControlHost,
  sessionId,
  tabId,
  viewKind,
  editorActions,
  editorActionsRef,
  toolbarActions,
  visualDisabled,
}: {
  modeControlHost?: HTMLElement | null
  sessionId: string
  tabId: string
  viewKind: DocumentViewKind
  editorActions: ReactNode
  editorActionsRef: RefCallback<HTMLDivElement>
  toolbarActions?: ReactNode
  visualDisabled: boolean
}): React.JSX.Element {
  const session = useDocumentWorkspace().sessions[sessionId]
  const workspace = useWorkspaceController()
  const { t } = useTranslation('workbench')
  const switchView = (target: DocumentViewKind): void => {
    if (target === 'edit' && visualDisabled) return
    if (target === viewKind) return
    const file =
      session &&
      perception.current?.object({ ...session.source, project_id: workspace.projectId ?? '' })
    perception.current?.action({
      project_id: workspace.projectId ?? '',
      context_project_id: workspace.projectId ?? '',
      subject_type: 'document_view',
      subject_id: 'markdown.mode',
      action: 'change',
      before: { mode: viewKind },
      after: { mode: target },
      ...(file ? { file } : {}),
    })
    workspace.setTabView(tabId, target)
  }
  return (
    <div
      className="vds-markdown-header flex min-h-12 min-w-0 flex-nowrap items-center gap-[var(--vds-space-2)] border-b border-[var(--vds-divider-default)] bg-[var(--vds-bg-gray-default)] [[data-theme=dark]_&]:bg-[var(--vds-bg-page)] px-[var(--vds-space-4)] py-[var(--vds-space-1)]"
      data-save-state={session?.saveState ?? 'clean'}
    >
      {visualDisabled && (
        <span className="min-w-0 truncate text-[length:var(--vds-font-body-lv2)] text-[var(--vds-text-tertiary)]">
          {t(session?.lightweightText ? 'markdown.large' : 'markdown.readonly')}
        </span>
      )}
      <div
        className={`${viewKind === 'edit' ? 'vds-markdown-crepe ' : ''}flex min-w-0 flex-1 items-center overflow-hidden`}
      >
        <div className="flex min-w-0 flex-1 items-center overflow-hidden">
          <div
            ref={editorActionsRef}
            className="flex min-w-0 flex-1 items-center gap-[var(--vds-toolbar-icon-gap)] overflow-x-auto"
            data-testid="markdown-editor-actions"
          >
            {viewKind === 'edit' ? editorActions : null}
          </div>
        </div>
      </div>
      <div className="ml-auto flex shrink-0 items-center gap-[var(--vds-space-2)]">
        {toolbarActions}
        {(() => {
          const control = (
            <Select
              className="flex-none"
              size="md"
              value={viewKind}
              aria-label={t('markdown.view')}
              onValueChange={(target) => {
                if (target === 'preview' || target === 'edit' || target === 'source')
                  switchView(target)
              }}
            >
              <SelectTrigger
                data-testid="markdown-mode-select"
                aria-label={t('markdown.view')}
                className="[&.vds-select]:!h-[var(--vds-control-height-md)] [&.vds-select]:!w-auto [&.vds-select]:!min-w-0 [&.vds-select]:!gap-[calc(var(--vds-space-1)+var(--vds-space-half))] [&.vds-select]:!px-[calc(var(--vds-space-3)-var(--vds-border-width-1))] [&.vds-select]:!py-[calc(var(--vds-space-1)+var(--vds-space-half)-var(--vds-border-width-1))] [&.vds-select]:!leading-[var(--vds-control-label-line-height)] [&.vds-select]:!text-[var(--vds-text-tertiary)] [&.vds-select]:!border-[var(--vds-divider-default)]"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent align="end">
                <SelectItem
                  value="preview"
                  data-testid="markdown-open-preview"
                  disabled={Boolean(session?.lightweightText)}
                  title={session?.lightweightText ? t('markdown.largeHint') : undefined}
                >
                  {t('markdown.preview')}
                </SelectItem>
                <SelectItem
                  value="edit"
                  data-testid="markdown-open-editor"
                  disabled={visualDisabled}
                  title={
                    visualDisabled
                      ? t(session?.lightweightText ? 'markdown.largeHint' : 'markdown.readonly')
                      : undefined
                  }
                >
                  {t('markdown.edit')}
                </SelectItem>
                <SelectItem value="source" data-testid="markdown-open-source">
                  {t('markdown.source')}
                </SelectItem>
              </SelectContent>
            </Select>
          )
          return modeControlHost ? createPortal(control, modeControlHost) : control
        })()}
      </div>
    </div>
  )
}

function MarkdownVisualEditor({
  formatOnSave,
  readOnly,
  sessionId,
  tabId,
  onToolbarChange,
}: {
  formatOnSave: boolean
  readOnly: boolean
  sessionId: string
  tabId: string
  onToolbarChange: (toolbar: ReactNode) => void
}): React.JSX.Element {
  const state = useDocumentWorkspace()
  const selectionReveal = documentSelectionReveal(state.tabs[tabId])
  const handledSelectionReveal = useRef<typeof selectionReveal>(undefined)
  const [selectionRevealReady, setSelectionRevealReady] = useState(false)
  const workspace = useWorkspaceController()
  const openWebSource = React.useContext(WebNavigationContext)
  const session = state.sessions[sessionId]
  const readingSource = session?.source
  const [uploadError, setUploadError] = useState<{ cause: unknown } | null>(null)
  const { toast } = useToast()
  const imageFailureText = useImageFailureText()
  const { t, i18n } = useTranslation('workbench')
  const requestedLanguage = i18n.resolvedLanguage === 'en' ? 'en' : 'zh'
  const [editorLanguage] = useState(requestedLanguage)
  const { t: citationText } = useTranslation('components')
  const [citation, setCitation] = useState<CitationResolution | null>(null)
  const [citationError, setCitationError] = useState(false)
  const [hoveredLink, setHoveredLink] = useState<DocumentLinkTarget | null>(null)
  const linkAnchorRef = useRef<HTMLElement | null>(null)
  const linkCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const linkOpeningRef = useRef(false)
  const [fragmentReturnAvailable, setFragmentReturnAvailable] = useState(false)
  const [findOpen, setFindOpen] = useState(false)
  const [findQuery, setFindQuery] = useState('')
  const [findResult, setFindResult] = useState<MarkdownFindResult | null>(null)
  const findInputRef = useRef<HTMLInputElement>(null)
  const hostRef = useRef<HTMLDivElement>(null)
  const fragmentReturnRef = useRef<{ top: number; left: number } | null>(null)
  const fragmentHighlightRef = useRef<Animation | null>(null)
  const crepeRef = useRef<Crepe | null>(null)
  const crepeReadyRef = useRef(false)
  const applyingExternalRef = useRef(false)
  const externallyAppliedMarkdownRef = useRef<string | null>(null)
  const projectedMarkdownRef = useRef('')
  const userEditPendingRef = useRef(false)
  const syntaxTreeRef = useRef<{ source: string; tree: MarkdownSyntaxNode } | null>(null)
  const nativeSelectionRef = useRef<{
    changeVersion: number
    fingerprint: string
    from: number
    text: string
    to: number
  } | null>(null)
  const pointerStartRef = useRef<{ host: HTMLElement | null; x: number; y: number } | null>(null)

  const [formatActions, setFormatActions] = useState<
    {
      key: string
      labelKey: (typeof FORMAT_ACTIONS)[number]['labelKey']
      stateKey: keyof MarkdownFormatState
      icon: string
      onRun: (ctx: Ctx) => void
    }[]
  >([])

  const [formatState, setFormatState] = useState(EMPTY_FORMAT_STATE)
  const [toolbarItems, setToolbarItems] = useState<MarkdownToolbarAction[]>([])
  const [toolbarPressed, setToolbarPressed] = useState<Record<string, boolean>>({})
  const toolbarItemsRef = useRef<MarkdownToolbarAction[]>([])
  const latestTextRef = useRef(session?.text ?? '')
  latestTextRef.current = session?.text ?? ''

  const clearFragmentTarget = useCallback((): void => {
    fragmentHighlightRef.current?.cancel()
    fragmentHighlightRef.current = null
  }, [])

  const navigateFragment = useCallback(
    (href: string): boolean => {
      const target = markdownFragmentTarget(latestTextRef.current, href)
      const host = hostRef.current
      const content = host?.querySelector<HTMLElement>(EDITOR_CONTENT_SELECTOR)
      const scroller = host?.querySelector<HTMLElement>(':scope > .milkdown')
      if (!target || !content || !scroller) return false
      const findTarget = (): HTMLElement | undefined =>
        Array.from(content.children).find((child) =>
          matchesMarkdownTarget(child.textContent ?? '', target.text)
        ) as HTMLElement | undefined
      const element = findTarget()
      if (!element) return false
      clearFragmentTarget()
      fragmentReturnRef.current = { top: scroller.scrollTop, left: scroller.scrollLeft }
      setFragmentReturnAvailable(true)
      window.requestAnimationFrame(() => {
        const currentElement = findTarget()
        if (!currentElement) return
        fragmentHighlightRef.current = currentElement.animate(
          {
            backgroundColor: 'var(--vds-pdf-citation-highlight)',
            borderRadius: 'var(--vds-radius-2)',
            boxShadow: '0 0 0 2px var(--vds-notice-border-default)',
          },
          { duration: FRAGMENT_HIGHLIGHT_DURATION_MS, fill: 'forwards' }
        )
        currentElement.scrollIntoView({ block: 'center', inline: 'nearest' })
      })
      return true
    },
    [clearFragmentTarget]
  )

  const resolveDocumentCitation = useCallback(
    async (handle: string): Promise<CitationResolution> => {
      if (session.source.kind === 'session-artifact')
        return resolveArtifactCitation(session.source, session.revision, handle)
      if (session.source.kind !== 'project') throw new Error('saved_citation_unavailable')
      return resolveSavedCitation(session.source, handle)
    },
    [session.source, session.revision]
  )
  const resolveRelativeReference = useCallback(
    async (href: string) => {
      const result = await resolveDocumentReference(session.source, session.revision, href)
      const preview = bibliographyPreview(result.text, result.fragment)
      if (!preview) throw new Error('document_reference_unavailable')
      return preview
    },
    [session.source, session.revision]
  )

  const openDocumentLink = useCallback(
    (target: DocumentLinkTarget): void => {
      if (linkOpeningRef.current) return
      linkOpeningRef.current = true
      setHoveredLink(null)
      setCitationError(false)
      void navigateDocumentLink(target, {
        openExternal: async (href) => openWebSource(href),
        navigateFragment,
        resolveCitation: resolveDocumentCitation,
        revealCitation: async (resolved) => {
          await workspace.revealCitation(resolved, resolved.matches[0])
        },
        previewCitation: setCitation,
      })
        .catch((error: unknown) => {
          const message = citationFailureMessage(error)
          toast({
            title: message ? t(message) : t('markdown.linkFailed', { url: target.href }),
            tone: 'error',
          })
        })
        .finally(() => {
          linkOpeningRef.current = false
        })
    },
    [navigateFragment, openWebSource, resolveDocumentCitation, t, toast, workspace]
  )

  const retainDocumentLink = useCallback((): void => {
    if (linkCloseTimerRef.current !== null) clearTimeout(linkCloseTimerRef.current)
    linkCloseTimerRef.current = null
  }, [])
  const leaveDocumentLink = useCallback((): void => {
    retainDocumentLink()
    linkCloseTimerRef.current = setTimeout(() => {
      linkAnchorRef.current = null
      setHoveredLink(null)
    }, REFERENCE_PREVIEW_CLOSE_MS)
  }, [retainDocumentLink])
  useEffect(() => retainDocumentLink, [retainDocumentLink])
  const referencePreview = useMemo(
    () =>
      hoveredLink?.kind === 'fragment'
        ? bibliographyPreview(session.text ?? '', hoveredLink.href)
        : null,
    [session.text, hoveredLink]
  )

  const showDocumentLink = useCallback(
    (target: EventTarget | null): void => {
      const anchor =
        target instanceof Element ? target.closest<HTMLElement>(DOCUMENT_LINK_SELECTOR) : null
      if (!anchor) {
        leaveDocumentLink()
        return
      }
      retainDocumentLink()
      if (anchor === linkAnchorRef.current) return
      linkAnchorRef.current = anchor
      setHoveredLink(
        anchor ? documentLinkTarget(anchor.getAttribute(DOCUMENT_LINK_ATTRIBUTE) ?? '') : null
      )
    },
    [leaveDocumentLink, retainDocumentLink]
  )

  const returnToFragmentSource = useCallback((): void => {
    const scroller = hostRef.current?.querySelector<HTMLElement>(':scope > .milkdown')
    const position = fragmentReturnRef.current
    if (!scroller || !position) return
    scroller.scrollTo({ top: position.top, left: position.left })
    fragmentReturnRef.current = null
    setFragmentReturnAvailable(false)
    clearFragmentTarget()
  }, [clearFragmentTarget])

  const replaceExternalText = useCallback((crepe: Crepe, text: string): void => {
    let anchor = 1
    let head = 1
    let focused = false
    const scrollTop = hostRef.current?.scrollTop ?? 0
    crepe.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx)
      anchor = view.state.selection.anchor
      head = view.state.selection.head
      focused = view.hasFocus()
    })
    applyingExternalRef.current = true
    try {
      crepe.editor.action(replaceAll(text))
      crepe.editor.action((ctx) => {
        const view = ctx.get(editorViewCtx)
        const lastPosition = Math.max(1, view.state.doc.content.size)
        view.dispatch(
          view.state.tr.setSelection(
            TextSelection.between(
              view.state.doc.resolve(Math.min(anchor, lastPosition)),
              view.state.doc.resolve(Math.min(head, lastPosition))
            )
          )
        )
        if (focused) view.focus()
      })
      const markdown = crepe.getMarkdown()
      externallyAppliedMarkdownRef.current = markdown
      projectedMarkdownRef.current = markdown
      userEditPendingRef.current = false
    } finally {
      applyingExternalRef.current = false
    }
    if (hostRef.current) hostRef.current.scrollTop = scrollTop
  }, [])

  const markUserEdit = useCallback((): void => {
    if (readOnly) return
    userEditPendingRef.current = true
  }, [readOnly])

  const commitVisualEdit = useCallback(
    (markdown: string): void => {
      if (readOnly || !userEditPendingRef.current) return
      userEditPendingRef.current = false
      if (markdown === projectedMarkdownRef.current) return
      projectedMarkdownRef.current = markdown
      externallyAppliedMarkdownRef.current = null
      workspace.updateText(sessionId, markdown)
    },
    [readOnly, sessionId, workspace]
  )

  const markKeyboardDeletion = useCallback(
    (key: string): void => {
      if (!MARKDOWN_DELETION_KEYS.has(key)) return
      markUserEdit()
      window.requestAnimationFrame(() => {
        if (!userEditPendingRef.current) return
        const crepe = crepeRef.current
        if (!crepe || !crepeReadyRef.current) {
          userEditPendingRef.current = false
          return
        }
        const markdown = crepe.getMarkdown()
        if (markdown === projectedMarkdownRef.current) {
          userEditPendingRef.current = false
          return
        }
        commitVisualEdit(markdown)
      })
    },
    [commitVisualEdit, markUserEdit]
  )

  const refreshFormatState = useCallback((): void => {
    const crepe = crepeRef.current
    if (!crepe || !crepeReadyRef.current) return
    crepe.editor.action((ctx) => {
      const commands = ctx.get(commandsCtx)
      const mathInline = ctx.get(schemaCtx).nodes[INLINE_MATH_NODE]
      setFormatState({
        bold: commands.call(isMarkSelectedCommand.key, strongSchema.type(ctx)),
        code: commands.call(isMarkSelectedCommand.key, inlineCodeSchema.type(ctx)),
        italic: commands.call(isMarkSelectedCommand.key, emphasisSchema.type(ctx)),
        latex: Boolean(mathInline && commands.call(isNodeSelectedCommand.key, mathInline)),
        link: commands.call(isMarkSelectedCommand.key, linkSchema.type(ctx)),
        strike: commands.call(isMarkSelectedCommand.key, strikethroughSchema.type(ctx)),
      })
      setToolbarPressed(
        Object.fromEntries(toolbarItemsRef.current.map((item) => [item.key, item.active(ctx)]))
      )
    })
  }, [])

  const runFormat = useCallback(
    (run: (ctx: Ctx) => void): void => {
      if (readOnly) return
      const crepe = crepeRef.current
      if (!crepe || !crepeReadyRef.current) return
      markUserEdit()
      crepe.editor.action((ctx) => {
        run(ctx)
        ctx.get(editorViewCtx).focus()
      })
      refreshFormatState()
    },
    [markUserEdit, readOnly, refreshFormatState]
  )

  useEffect(() => {
    onToolbarChange(
      !readOnly && toolbarItems.length ? (
        <>
          {TOOLBAR_ITEMS.map(({ key, labelKey }) => {
            const action = toolbarItems.find((item) => item.key === key)
            if (!action) return null
            return (
              <IconButton
                key={key}
                label={t(labelKey)}
                icon={TOOLBAR_ICONS[key]}
                size="sm"
                variant="ghostIcon"
                aria-pressed={toolbarPressed[key] ?? false}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => runFormat(action.run)}
              />
            )
          })}
        </>
      ) : null
    )
    return () => onToolbarChange(null)
  }, [onToolbarChange, readOnly, runFormat, t, toolbarItems, toolbarPressed])

  useEffect(() => {
    const crepe = crepeRef.current
    const locator = selectionReveal?.locator
    if (
      !crepe ||
      !selectionRevealReady ||
      !selectionReveal ||
      locator?.kind !== 'markdown' ||
      !session?.text ||
      state.focusedTabId !== tabId
    )
      return
    if (handledSelectionReveal.current === selectionReveal) return
    handledSelectionReveal.current = selectionReveal
    let cancelFlash: (() => void) | undefined
    let frame = 0
    crepe.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx)
      const doc = view.state.doc
      const tree = ctx.get(remarkCtx).parse(session.text!) as MarkdownSyntaxNode
      const rendered = doc.textBetween(
        0,
        doc.content.size,
        RENDERED_BLOCK_SEPARATOR,
        renderedLeafText
      )
      const mapped = markdownRenderedRange(
        session.text!,
        tree,
        rendered,
        locator.start,
        locator.end
      )
      let match: { from: number; to: number } | undefined
      if (mapped) {
        let from: number | undefined
        let to: number | undefined
        doc.descendants((node, position) => {
          if (!node.isText) return true
          const offset = doc.textBetween(
            0,
            position,
            RENDERED_BLOCK_SEPARATOR,
            renderedLeafText
          ).length
          if (mapped.from >= offset && mapped.from < offset + node.nodeSize)
            from = position + mapped.from - offset
          if (mapped.to > offset && mapped.to <= offset + node.nodeSize)
            to = position + mapped.to - offset
          return false
        })
        if (from !== undefined && to !== undefined) match = { from, to }
      }
      const selectedSource = locator.segments?.length
        ? locator.segments
            .map((segment) => session.text!.slice(segment.start, segment.end))
            .join('')
        : session.text!.slice(locator.start, locator.end)
      console.info('[selection-reveal]', {
        viewer: 'markdown',
        sequence: selectionReveal.sequence,
        mapped: Boolean(mapped),
        matched: Boolean(match),
        exactText: selectedSource.replace(/\s/gu, '') === selectionReveal.text.replace(/\s/gu, ''),
      })
      if (
        !match ||
        selectedSource.replace(/\s/gu, '') !== selectionReveal.text.replace(/\s/gu, '')
      ) {
        toast({ title: t('officeError.reveal_missing'), tone: 'error' })
        return
      }
      view.dispatch(
        view.state.tr.setSelection(TextSelection.create(doc, match.from, match.to)).scrollIntoView()
      )
      frame = requestAnimationFrame(() => {
        const start = view.domAtPos(match.from)
        const end = view.domAtPos(match.to)
        const range = view.dom.ownerDocument.createRange()
        range.setStart(start.node, start.offset)
        range.setEnd(end.node, end.offset)
        const element =
          range.startContainer.nodeType === Node.ELEMENT_NODE
            ? (range.startContainer as HTMLElement)
            : range.startContainer.parentElement
        element?.scrollIntoView({ block: 'center', inline: 'nearest' })
        cancelFlash = flashSelection(view.dom.ownerDocument, Array.from(range.getClientRects()))
      })
    })
    return () => {
      cancelAnimationFrame(frame)
      cancelFlash?.()
    }
  }, [selectionReveal, selectionRevealReady, session?.text, state.focusedTabId, tabId, t, toast])
  const clearFindMatch = useCallback((): void => {
    if (!crepeReadyRef.current) return
    crepeRef.current?.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx)
      view.dispatch(view.state.tr.setMeta(markdownFindKey, null))
    })
  }, [])

  const runFind = useCallback(
    (direction: 1 | -1): void => {
      const crepe = crepeRef.current
      if (!crepe || !crepeReadyRef.current || !findQuery) {
        setFindResult(null)
        return
      }
      crepe.editor.action((ctx) => {
        const view = ctx.get(editorViewCtx)
        const matches = markdownTextMatches(view.state.doc, findQuery)
        if (!matches.length) {
          view.dispatch(view.state.tr.setMeta(markdownFindKey, null))
          setFindResult({ current: 0, total: 0 })
          return
        }
        const selection = view.state.selection
        let nextIndex =
          direction > 0 ? matches.findIndex((match) => match.from >= selection.to) : -1
        if (direction < 0) {
          for (let index = matches.length - 1; index >= 0; index--) {
            if (matches[index].to <= selection.from) {
              nextIndex = index
              break
            }
          }
        }
        const index = nextIndex >= 0 ? nextIndex : direction > 0 ? 0 : matches.length - 1
        const match = matches[index]
        view.dispatch(
          view.state.tr
            .setSelection(TextSelection.create(view.state.doc, match.from, match.to))
            .setMeta(markdownFindKey, match)
            .scrollIntoView()
        )
        const scroller = hostRef.current?.querySelector<HTMLElement>(':scope > .milkdown')
        if (scroller) {
          const viewport = scroller.getBoundingClientRect()
          const target = view.coordsAtPos(match.from)
          scroller.scrollTop += target.top - viewport.top - (target.bottom - target.top)
        }
        setFindResult({ current: index + 1, total: matches.length })
      })
    },
    [findQuery]
  )

  const closeFind = useCallback((): void => {
    clearFindMatch()
    setFindResult(null)
    setFindOpen(false)
    requestAnimationFrame(() => {
      crepeRef.current?.editor.action((ctx) => ctx.get(editorViewCtx).focus())
    })
  }, [clearFindMatch])

  const runMarkdownShortcut = useCallback(
    (id: ShortcutCommandId): void => {
      if (readOnly && id !== 'markdown.find' && id !== 'markdown.selectAll') return
      if (id === 'markdown.save') {
        void workspace.save(sessionId)
        return
      }
      if (id === 'markdown.find') {
        setFindOpen(true)
        requestAnimationFrame(() => findInputRef.current?.focus())
        return
      }
      const crepe = crepeRef.current
      if (!crepe || !crepeReadyRef.current) return
      if (id === 'markdown.selectAll') {
        crepe.editor.action((ctx) => {
          const view = ctx.get(editorViewCtx)
          selectAll(view.state, view.dispatch)
          view.focus()
        })
        return
      }
      if (id === 'markdown.undo' || id === 'markdown.redo') {
        runFormat((ctx) => {
          ctx.get(commandsCtx).call(id === 'markdown.undo' ? undoCommand.key : redoCommand.key)
        })
        return
      }
      const formatKey = MARKDOWN_FORMAT_SHORTCUTS[id]
      if (formatKey) {
        const action = formatActions.find((candidate) => candidate.key === formatKey)
        if (action) runFormat(action.onRun)
        return
      }
      if (Object.prototype.hasOwnProperty.call(MARKDOWN_HEADING_SHORTCUTS, id)) {
        const level = MARKDOWN_HEADING_SHORTCUTS[id]
        runFormat((ctx) => {
          ctx.get(commandsCtx).call(setBlockTypeCommand.key, {
            nodeType: level === null ? paragraphSchema.type(ctx) : headingSchema.type(ctx),
            attrs: level === null ? undefined : { level },
          })
        })
      }
    },
    [formatActions, readOnly, runFormat, sessionId, workspace]
  )

  const replaceSelection = useCallback<SelectionReplacement>(
    async (request) => {
      const crepe = crepeRef.current
      const captured = nativeSelectionRef.current
      const current = workspace.getSnapshot().sessions[sessionId]
      if (
        readOnly ||
        !crepe ||
        !crepeReadyRef.current ||
        !captured ||
        !current ||
        current.changeVersion !== request.expectedChangeVersion ||
        captured.changeVersion !== request.expectedChangeVersion ||
        captured.fingerprint !== request.expectedFingerprint ||
        selectionFingerprint(request.selection) !== request.expectedFingerprint
      )
        return { ok: false, error: 'selection_changed' }
      let replaced = false
      crepe.editor.action((ctx) => {
        const view = ctx.get(editorViewCtx)
        const selected = view.state.doc.textBetween(captured.from, captured.to, '\n')
        if (selected !== captured.text) return
        markUserEdit()
        const parsed = ctx.get(parserCtx)(request.replacement)
        const replacement = Slice.maxOpen(parsed.content)
        view.dispatch(
          view.state.tr.replaceRange(captured.from, captured.to, replacement).scrollIntoView()
        )
        replaced = true
      })
      return replaced ? { ok: true } : { ok: false, error: 'selection_changed' }
    },
    [markUserEdit, readOnly, sessionId, workspace]
  )

  const selectionActions = useMemo(
    () => ({
      actions: readOnly ? null : (
        <>
          {formatActions.map((action) => (
            <Button
              key={action.key}
              aria-label={t(action.labelKey)}
              aria-pressed={formatState[action.stateKey]}
              variant="ghost"
              className="!h-9 !min-h-9 !w-9 !min-w-9 !shrink-0 !rounded-[6px] !border-0 !p-[6px] !text-base !font-medium !text-[var(--vds-text-primary)] !shadow-none hover:!bg-[var(--vds-bg-white-default)] aria-pressed:!bg-[var(--vds-bg-white-default)]"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => runFormat(action.onRun)}
            >
              <span
                className="inline-flex items-center justify-center [&_svg]:h-6 [&_svg]:w-6 [&_svg]:fill-current"
                aria-hidden="true"
                dangerouslySetInnerHTML={{ __html: action.icon }}
              />
            </Button>
          ))}
        </>
      ),
      expanded: false,
      id: 'markdown-format',
      order: 200,
      replaceSelection: readOnly ? undefined : replaceSelection,
    }),
    [formatActions, formatState, readOnly, replaceSelection, runFormat, t]
  )
  useSelectionActionContribution(tabId, selectionActions)

  useEffect(() => {
    const session = workspace.getSnapshot().sessions[sessionId]
    if (!hostRef.current || !session || session.text === null || session.loadState !== 'ready')
      return

    const initialText = session.text
    const t = i18n.getFixedT(editorLanguage, 'workbench')
    const imageResolver = createMarkdownImageResolver(session.source)
    const crepe = new Crepe({
      root: hostRef.current,
      defaultValue: session.text,
      features: {
        [CrepeFeature.TopBar]: true,
        [CrepeFeature.Toolbar]: false,
        [CrepeFeature.AI]: false,
      },
      featureConfigs: {
        [CrepeFeature.ImageBlock]: {
          inlineUploadButton: t('markdown.uploadImage'),
          inlineUploadPlaceholderText: t('markdown.pasteImageLink'),
          blockUploadButton: t('markdown.uploadImageFile'),
          blockConfirmButton: t('markdown.confirmImage'),
          blockCaptionPlaceholderText: t('markdown.imageCaptionPlaceholder'),
          blockUploadPlaceholderText: t('markdown.pasteImageLink'),
          onUpload: async (file) => {
            if (readOnly) throw new Error(MARKDOWN_READONLY_ERROR)
            setUploadError(null)
            try {
              const path = await persistMarkdownImage(session.source, file)
              markUserEdit()
              return path
            } catch (error) {
              setUploadError({ cause: error })
              throw error
            }
          },
          proxyDomURL: (url) => imageResolver.resolve(url),
        },
        [CrepeFeature.CodeMirror]: {
          previewOnlyByDefault: true,
          renderLanguage: (language) => codeLanguageLabel(language, t('markdown.literalLatex')),
          searchPlaceholder: t('markdown.searchLanguage'),
          copyText: t('markdown.codeCopy'),
          noResultText: t('markdown.codeNoResults'),
          previewToggleText: (previewOnlyMode) =>
            previewOnlyMode ? t('markdown.edit') : t('markdown.codeHide'),
          previewLabel: t('markdown.codePreview'),
          previewLoading: t('markdown.codeLoading'),
        },
        [CrepeFeature.LinkTooltip]: { inputPlaceholder: t('markdown.pasteLink') },
        [CrepeFeature.Placeholder]: { text: t('markdown.placeholder') },
        [CrepeFeature.TopBar]: {
          buildTopBar: (builder) => {
            // Reuse native icons, commands and link/image interactions.
            const native = new Map(
              builder.build().flatMap((group) => group.items.map((item) => [item.key, item]))
            )
            const link = native.get('link')
            if (link) native.set('link', { ...link, onRun: editDocumentLink })
            const math = native.get('math')
            if (!math) throw new Error('Missing editor toolbar action: math')
            native.set('math', {
              ...math,
              active: (ctx) => {
                const node = ctx.get(schemaCtx).nodes[INLINE_MATH_NODE]
                return Boolean(node && ctx.get(commandsCtx).call(isNodeSelectedCommand.key, node))
              },
              onRun: (ctx) => {
                ctx.get(commandsCtx).call(TOGGLE_INLINE_MATH_COMMAND)
              },
            })
            setFormatActions(
              FORMAT_ACTIONS.map((action) => {
                const item = native.get(action.key)
                if (!item?.onRun) throw new Error(`Missing editor toolbar action: ${action.key}`)
                return { ...action, icon: item.icon, onRun: item.onRun }
              })
            )
            builder.clear()
            const formats = builder.addGroup('formatting', t('markdown.format'))
            const addNative = (key: string, label: string, group = formats) => {
              const item = native.get(key)
              if (!item) throw new Error(`Missing editor toolbar action: ${key}`)
              group.addItem(key, {
                ...item,
                icon: `<span title="${label}" aria-label="${label}">${item.icon}</span>`,
                onRun: item.onRun
                  ? (ctx) => {
                      markUserEdit()
                      item.onRun?.(ctx)
                    }
                  : undefined,
                active: (ctx) => {
                  const nodeType =
                    key === 'bullet-list'
                      ? bulletListSchema.type(ctx)
                      : key === 'ordered-list'
                        ? orderedListSchema.type(ctx)
                        : key === 'quote'
                          ? blockquoteSchema.type(ctx)
                          : null
                  if (!nodeType) return item.active(ctx)
                  const { $from } = ctx.get(editorViewCtx).state.selection
                  for (let depth = $from.depth; depth > 0; depth--) {
                    if ($from.node(depth).type === nodeType) return true
                  }
                  return false
                },
              })
            }
            addNative('bold', t('markdown.bold'))
            addNative('italic', t('markdown.italic'))
            addNative('strikethrough', t('markdown.strike'))
            HEADING_OPTIONS.filter((option) => option.level !== null && option.level <= 3).forEach(
              (option) => {
                formats.addItem(`h${option.level}`, {
                  icon: `<span title="${t(option.labelKey)}" aria-label="${t(option.labelKey)}">H${option.level}</span>`,
                  active: (ctx) => {
                    const node = ctx.get(editorViewCtx).state.selection.$from.parent
                    return (
                      node.type === headingSchema.type(ctx) && node.attrs.level === option.level
                    )
                  },
                  onRun: (ctx) => {
                    markUserEdit()
                    const node = ctx.get(editorViewCtx).state.selection.$from.parent
                    const active =
                      node.type === headingSchema.type(ctx) && node.attrs.level === option.level
                    ctx.get(commandsCtx).call(setBlockTypeCommand.key, {
                      nodeType: active ? paragraphSchema.type(ctx) : headingSchema.type(ctx),
                      attrs: active ? undefined : { level: option.level },
                    })
                  },
                })
              }
            )
            addNative('bullet-list', t('markdown.bullet'))
            addNative('ordered-list', t('markdown.numbered'))
            addNative('link', t('markdown.link'))
            addNative('code', t('markdown.inlineCode'))
            addNative('math', t('markdown.inlineMath'))
            addNative('quote', t('markdown.quote'))
            addNative('table', t('markdown.table'))
            addNative('image', t('markdown.image'), builder.addGroup('media', t('markdown.media')))
            const items = builder
              .build()
              .flatMap((group) => group.items)
              .filter((item) => item.onRun && TOOLBAR_ICONS[item.key])
              .map((item) => ({ key: item.key, run: item.onRun!, active: item.active }))
            toolbarItemsRef.current = items
            setToolbarItems(items)
          },
        },
        [CrepeFeature.BlockEdit]: {
          buildMenu: (builder) => {
            const native = new Map(
              builder.build().flatMap((group) => group.items.map((item) => [item.key, item]))
            )
            builder.clear()
            const insert = builder.addGroup('insert', t('markdown.insert'))
            const addNative = (group: typeof insert, key: string, label: string) => {
              const item = native.get(key)
              if (!item) throw new Error(`Missing editor slash action: ${key}`)
              group.addItem(key, {
                ...item,
                label,
                onRun: item.onRun
                  ? (ctx) => {
                      markUserEdit()
                      item.onRun?.(ctx)
                    }
                  : undefined,
              })
            }
            for (const [key, label] of [
              ['image', t('markdown.image')],
              ['math', t('markdown.math')],
              ['table', t('markdown.table')],
              ['code', t('markdown.codeBlock')],
              ['quote', t('markdown.quote')],
            ]) {
              addNative(insert, key, label)
            }
            const structure = builder.addGroup('structure', t('markdown.structure'))
            for (const [key, label] of [
              ['bullet-list', t('markdown.unordered')],
              ['ordered-list', t('markdown.ordered')],
              ['divider', t('markdown.divider')],
            ]) {
              addNative(structure, key, label)
            }
            structure.addItem('link', {
              label: t('markdown.link'),
              icon: EMPTY_ICON,
              onRun: (ctx) => {
                markUserEdit()
                ctx.get(commandsCtx).call(clearTextInCurrentBlockCommand.key)
                ctx.get(commandsCtx).call(openLinkEditorCommand.key)
              },
            })
            const headings = builder.addGroup('heading', t('markdown.heading'))
            HEADING_OPTIONS.slice(1).forEach((option) => {
              addNative(headings, `h${option.level}`, `H${option.level}`)
            })
          },
        },
      },
    })
    crepe.setReadonly(readOnly)
    crepe.editor
      .use(numericCitationPlugin)
      .use(anchorCompatibilityPlugin)
      .use(anchorHtmlSchema)
      .use(mathCompatibilityPlugin)
      .use(literalLatexSchema)
      .use(tableColumnInheritancePlugin)
      .use($prose(createMarkdownFindPlugin))
    crepe.editor.config((ctx) => {
      configureCitationLinks(ctx, MARKDOWN_CITATION_MARKER_CLASS)
      configureMathClipboard(ctx)
      ctx.update(uploadConfig.key, (config) => ({
        ...config,
        uploader: async (...args) => {
          try {
            return await config.uploader(...args)
          } catch {
            // onUpload has reported the failure. Resolve without nodes so Milkdown
            // removes its upload placeholder instead of leaving a permanent spinner.
            return []
          }
        },
      }))
    })
    crepe.on((listener) => {
      listener.markdownUpdated((_ctx, markdown) => {
        if (!crepeReadyRef.current) return
        if (applyingExternalRef.current || markdown === externallyAppliedMarkdownRef.current) {
          if (markdown === externallyAppliedMarkdownRef.current) {
            externallyAppliedMarkdownRef.current = null
            projectedMarkdownRef.current = markdown
            userEditPendingRef.current = false
          }
          return
        }
        if (!userEditPendingRef.current) {
          projectedMarkdownRef.current = markdown
          return
        }
        commitVisualEdit(markdown)
      })
    })
    crepeRef.current = crepe
    crepeReadyRef.current = false
    const unregisterSave = workspace.registerSaveDelegate(sessionId, {
      prepare: () => {
        if (readOnly || !crepeReadyRef.current || crepeRef.current !== crepe) return
        commitVisualEdit(crepe.getMarkdown())
      },
      beforeSave: async () => {
        if (readOnly || !formatOnSave) return
        const current = workspace.getSnapshot().sessions[sessionId]
        if (!current || current.text === null) return
        const source = current.text
        const sourceChangeVersion = current.changeVersion
        const result = await formatTextOnSave({
          path: current.source.path,
          text: source,
          savedBytes: current.savedBytes,
        })
        if (result.status === 'failed') {
          toast({ title: t('formatOnSaveFailed'), tone: 'warning' })
          return
        }
        const latest = workspace.getSnapshot().sessions[sessionId]
        if (
          result.status !== 'formatted' ||
          latest?.text !== source ||
          latest.changeVersion !== sourceChangeVersion ||
          userEditPendingRef.current
        )
          return
        replaceExternalText(crepe, result.text)
        workspace.updateText(sessionId, result.text)
      },
      serialize: async () => {
        const current = workspace.getSnapshot().sessions[sessionId]
        return current?.text !== null && current?.text !== undefined
          ? encodeTextForSave(current.text, current.savedBytes)
          : null
      },
    })
    let disposeMathInteraction: (() => void) | undefined
    let disposeReadingPosition: (() => void) | undefined
    let paper: HTMLElement | null = null
    const ready = crepe.create().then(() => {
      if (crepeRef.current !== crepe) return
      crepe.editor.action((ctx) => {
        const view = ctx.get(editorViewCtx)
        const root = view.dom.parentElement
        if (!root) throw new Error('Markdown editor root is unavailable')
        paper = document.createElement('div')
        paper.className = MARKDOWN_PAPER_CLASS
        paper.dataset.testid = 'markdown-paper'
        root.insertBefore(paper, view.dom)
        paper.append(view.dom)
        if (!readOnly && hostRef.current)
          disposeMathInteraction = installMathBlockInteraction(hostRef.current, view)
      })
      const latestText = latestTextRef.current
      if (latestText !== initialText && crepe.getMarkdown() !== latestText) {
        replaceExternalText(crepe, latestText)
      }
      const markdown = crepe.getMarkdown()
      externallyAppliedMarkdownRef.current = markdown
      projectedMarkdownRef.current = markdown
      userEditPendingRef.current = false
      crepeReadyRef.current = true
      setSelectionRevealReady(true)
      crepe.editor.action((ctx) => {
        const scroller = hostRef.current?.querySelector<HTMLElement>(':scope > .milkdown')
        if (scroller)
          disposeReadingPosition = preserveMarkdownReadingPosition(
            scroller,
            ctx.get(editorViewCtx),
            readingSource
              ? perception.current?.reader({
                  ...readingSource,
                  project_id: workspace.projectId ?? '',
                })
              : undefined
          )
      })
    })

    return () => {
      unregisterSave()
      disposeMathInteraction?.()
      disposeReadingPosition?.()
      imageResolver.dispose()
      crepeRef.current = null
      crepeReadyRef.current = false
      setSelectionRevealReady(false)
      userEditPendingRef.current = false
      projectedMarkdownRef.current = ''
      fragmentReturnRef.current = null
      clearFragmentTarget()
      toolbarItemsRef.current = []
      void ready.then(() => crepe.destroy()).finally(() => paper?.remove())
    }
  }, [
    clearFragmentTarget,
    commitVisualEdit,
    editorLanguage,
    formatOnSave,
    i18n,
    markUserEdit,
    readOnly,
    readingSource,
    replaceExternalText,
    sessionId,
    session?.loadState,
    t,
    toast,
    workspace,
  ])

  useEffect(() => {
    const crepe = crepeRef.current
    if (
      !crepe ||
      !crepeReadyRef.current ||
      session?.text === null ||
      session?.text === undefined ||
      crepe.getMarkdown() === session.text
    )
      return
    replaceExternalText(crepe, session.text)
  }, [replaceExternalText, session?.revision, session?.text])

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const resetSlashMenu = (event: KeyboardEvent): void => {
      if (event.key !== '/') return
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          host.querySelector<HTMLElement>(SLASH_MENU_SELECTOR)?.scrollTo({ top: 0 })
        })
      })
    }
    host.addEventListener('keydown', resetSlashMenu)
    return () => host.removeEventListener('keydown', resetSlashMenu)
  }, [])

  const captureSelection = (
    event?: React.MouseEvent<HTMLDivElement> | React.KeyboardEvent<HTMLDivElement>
  ): void => {
    const selection = window.getSelection()
    const pointerStart = pointerStartRef.current
    pointerStartRef.current = null
    const text = selection?.toString() ?? ''
    const host = hostRef.current
    const content = host?.querySelector(EDITOR_CONTENT_SELECTOR)
    const crepe = crepeRef.current
    const clearSelection = (): void => {
      if (crepe && crepeReadyRef.current) {
        crepe.editor.action((ctx) => syncCodeEditorSelections(ctx.get(editorViewCtx), null))
      }
      workspace.setSelection(tabId, null)
    }
    const eventPoint = event && 'clientX' in event ? { x: event.clientX, y: event.clientY } : null
    const target = eventPoint
      ? (document
          .elementFromPoint(eventPoint.x, eventPoint.y)
          ?.closest<HTMLElement>(CODE_EDITOR_SELECTOR) ?? null)
      : null
    const pointerSelection = pointerStart && eventPoint
    const nativeSelection =
      selection &&
      !selection.isCollapsed &&
      Boolean(text.trim()) &&
      selection.rangeCount > 0 &&
      content?.contains(selection.anchorNode) &&
      content.contains(selection.focusNode)
    if (!selection || !host || !content || (!pointerSelection && !nativeSelection)) {
      clearSelection()
      return
    }
    const range = nativeSelection ? selection.getRangeAt(0) : null
    const rects = Array.from(range?.getClientRects() ?? []).filter(
      (rect) => rect.width > 0 && rect.height > 0
    )
    const last = rects.at(-1)
    if (!last && !pointerSelection) {
      clearSelection()
      return
    }
    const bounds =
      range && last
        ? range.getBoundingClientRect()
        : {
            left: Math.min(pointerStart?.x ?? 0, eventPoint?.x ?? 0),
            top: Math.min(pointerStart?.y ?? 0, eventPoint?.y ?? 0),
            right: Math.max(pointerStart?.x ?? 0, eventPoint?.x ?? 0),
            bottom: Math.max(pointerStart?.y ?? 0, eventPoint?.y ?? 0),
            width: Math.abs((eventPoint?.x ?? 0) - (pointerStart?.x ?? 0)),
            height: Math.abs((eventPoint?.y ?? 0) - (pointerStart?.y ?? 0)),
          }
    const source = session.text ?? ''
    const editorSelection =
      crepe && crepeReadyRef.current
        ? crepe.editor.action((ctx) => {
            const view = ctx.get(editorViewCtx)
            if (
              range &&
              (!view.dom.contains(range.startContainer) || !view.dom.contains(range.endContainer))
            )
              return null
            const rangeFrom = range
              ? editorPositionAtDOM(view, range.startContainer, range.startOffset)
              : null
            const rangeTo = range
              ? editorPositionAtDOM(view, range.endContainer, range.endOffset)
              : null
            const useNativeEndpoints = nativeSelection && !pointerStart?.host && !target
            const anchor =
              (useNativeEndpoints && selection.anchorNode
                ? editorPositionAtDOM(view, selection.anchorNode, selection.anchorOffset)
                : editorPositionAtPoint(view, pointerStart?.host ?? null, pointerStart)) ??
              (selection.anchorNode && rangeFrom !== null
                ? editorPositionAtDOM(view, selection.anchorNode, selection.anchorOffset)
                : rangeFrom)
            const focus =
              (useNativeEndpoints && selection.focusNode
                ? editorPositionAtDOM(view, selection.focusNode, selection.focusOffset)
                : editorPositionAtPoint(view, target, eventPoint)) ??
              (selection.focusNode && rangeTo !== null
                ? editorPositionAtDOM(view, selection.focusNode, selection.focusOffset)
                : rangeTo)
            if (anchor === null || focus === null) return null
            const hybridFrom = Math.min(anchor, focus)
            const hybridTo = Math.max(anchor, focus)
            if (hybridFrom >= hybridTo) return null
            syncCodeEditorSelections(view, { anchor, focus })
            const doc = view.state.doc
            if (syntaxTreeRef.current?.source !== source) {
              syntaxTreeRef.current = {
                source,
                tree: ctx.get(remarkCtx).parse(source) as MarkdownSyntaxNode,
              }
            }
            const rendered = doc.textBetween(
              0,
              hybridTo,
              RENDERED_BLOCK_SEPARATOR,
              renderedLeafText
            )
            const renderedFrom = doc.textBetween(
              0,
              hybridFrom,
              RENDERED_BLOCK_SEPARATOR,
              renderedLeafText
            ).length
            return {
              from: hybridFrom,
              to: hybridTo,
              text: doc.textBetween(hybridFrom, hybridTo, SELECTION_TEXT_SEPARATOR),
              source: markdownSourceRange(
                source,
                syntaxTreeRef.current.tree,
                rendered,
                renderedFrom,
                rendered.length
              ),
            }
          })
        : null
    if (!editorSelection && !nativeSelection) {
      clearSelection()
      return
    }
    let start = editorSelection?.source?.start ?? -1
    let end = editorSelection?.source?.end ?? -1
    if (!editorSelection?.source) {
      // Without an exact document mapping, keep only an unambiguous rendered-text match.
      if (range) {
        const prefix = range.cloneRange()
        prefix.selectNodeContents(host)
        prefix.setEnd(range.startContainer, range.startOffset)
        const occurrence = occurrenceCount(prefix.toString(), text)
        const starts = occurrenceStarts(source, text)
        const mapped = starts.length ? null : whitespaceSelection(source, text)
        start = starts[occurrence] ?? mapped?.start ?? -1
        end = mapped?.end ?? start + text.length
      }
    }
    const exact = start >= 0
    const sourceText = editorSelection?.source?.text ?? (exact ? source.slice(start, end) : text)
    refreshFormatState()
    const anchor = {
      document_id: session.documentId,
      document_session_id: session.id,
      revision: session.revision,
      status: exact ? 'exact' : 'stale',
      text: sourceText,
      locator: {
        kind: 'markdown',
        start: exact ? start : -1,
        end: exact ? end : -1,
        ...(editorSelection?.source?.segments ? { segments: editorSelection.source.segments } : {}),
        source_map_version: SOURCE_MAP_VERSION,
      },
    } as const
    const replaceable =
      editorSelection &&
      (editorSelection.source ||
        editorSelection.text.replace(/\s/gu, '') === text.replace(/\s/gu, ''))
    nativeSelectionRef.current =
      exact && replaceable
        ? {
            changeVersion: session.changeVersion,
            fingerprint: selectionFingerprint(anchor),
            from: editorSelection.from,
            to: editorSelection.to,
            text: editorSelection.text,
          }
        : null
    workspace.setSelection(
      tabId,
      anchor,
      selectionViewport(
        bounds,
        eventPoint ?? { x: last?.right ?? bounds.right, y: last?.bottom ?? bounds.bottom }
      )
    )
  }

  return (
    <>
      {uploadError && (
        <Alert
          tone="error"
          title={t('markdown.imageFailed')}
          description={imageFailureText(uploadError.cause)}
        />
      )}
      {citationError && <Alert tone="error" title={citationText('savedCitation.error')} />}
      {findOpen && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) closeFind()
          }}
        >
          <DialogPortal>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>{t('markdown.findTitle')}</DialogTitle>
              </DialogHeader>
              <SearchBox
                ref={findInputRef}
                autoFocus
                aria-label={t('markdown.findTitle')}
                data-testid="markdown-find-input"
                placeholder={t('markdown.findPlaceholder')}
                value={findQuery}
                onChange={(event) => {
                  clearFindMatch()
                  setFindQuery(event.target.value)
                  setFindResult(null)
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {
                    event.preventDefault()
                    closeFind()
                  } else if (event.key === 'Enter') {
                    event.preventDefault()
                    runFind(event.shiftKey ? -1 : 1)
                  }
                }}
              />
              {findResult && (
                <p
                  aria-live="polite"
                  className="m-0 text-[length:var(--vds-font-body-lv2)] text-[var(--vds-text-secondary)]"
                >
                  {findResult.total
                    ? t('markdown.findResult', {
                        current: findResult.current,
                        total: findResult.total,
                      })
                    : t('markdown.findNoResults')}
                </p>
              )}
              <DialogFooter>
                <Button disabled={!findQuery} variant="secondary" onClick={() => runFind(-1)}>
                  {t('markdown.findPrevious')}
                </Button>
                <Button disabled={!findQuery} onClick={() => runFind(1)}>
                  {t('markdown.findNext')}
                </Button>
              </DialogFooter>
            </DialogContent>
          </DialogPortal>
        </Dialog>
      )}
      {citation && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setCitation(null)
          }}
        >
          <DialogPortal>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>{citation.title}</DialogTitle>
              </DialogHeader>
              <p>
                {citationText('savedCitation.pages', {
                  pages: citation.pages.map((page) => page.page).join(', '),
                })}
              </p>
              <blockquote className="m-0 max-h-64 overflow-auto whitespace-pre-wrap text-[length:var(--vds-font-body-lv2)]">
                {citation.quote}
              </blockquote>
              {citation.state !== 'exact' && (
                <p role="status">{citationText('savedCitation.unavailable')}</p>
              )}
              {citation.can_open_pdf && (
                <Button
                  onClick={() =>
                    void workspace
                      .revealCitation(citation, citation.matches[0])
                      .then(() => setCitation(null))
                      .catch(() => setCitationError(true))
                  }
                >
                  {citationText('savedCitation.open')}
                </Button>
              )}
            </DialogContent>
          </DialogPortal>
        </Dialog>
      )}

      {fragmentReturnAvailable ? (
        <IconButton
          className="absolute right-[var(--vds-space-5)] top-[var(--vds-space-5)] z-[var(--vds-z-local-control)]"
          data-testid="markdown-return-to-source"
          icon={<Undo2 />}
          label={t('markdown.returnToSource')}
          onClick={returnToFragmentSource}
          size="sm"
          variant="outline"
        />
      ) : null}

      <div
        ref={hostRef}
        className={`vds-markdown-crepe h-full min-h-0 w-full [&>.milkdown]:block [&>.milkdown]:h-full [&>.milkdown]:min-h-0 [&>.milkdown]:w-full [&>.milkdown]:overflow-auto [&>.milkdown]:[scrollbar-gutter:stable] [&>.milkdown]:bg-[var(--vds-bg-gray-default)] [[data-theme=dark]_&]:[&>.milkdown]:bg-[var(--vds-bg-page)] [&>.milkdown::-webkit-scrollbar]:w-[var(--vds-space-3)] [&>.milkdown::-webkit-scrollbar]:h-[var(--vds-space-3)] [&>.milkdown::-webkit-scrollbar-thumb]:min-h-[var(--vds-space-8)] [&>.milkdown::-webkit-scrollbar-thumb]:border-[length:var(--vds-border-width-3)] [&>.milkdown::-webkit-scrollbar-thumb]:border-solid [&>.milkdown::-webkit-scrollbar-thumb]:border-transparent [&>.milkdown::-webkit-scrollbar-thumb]:rounded-[var(--vds-radius-4)] [&>.milkdown::-webkit-scrollbar-thumb]:bg-[var(--vds-scrollbar-thumb)] [&>.milkdown::-webkit-scrollbar-thumb]:bg-clip-padding [&_.milkdown-top-bar]:!hidden [&_.milkdown-link-preview]:!hidden [&_.ProseMirror_a:not([data-citation-marker])]:!text-[var(--vds-link)] [&_.ProseMirror_a:not([data-citation-marker]):hover]:!text-[var(--vds-link-hover)] [&_.ProseMirror_a:not([data-citation-marker]):active]:!text-[var(--vds-link-active)] [&_.ProseMirror_a:not([data-citation-marker])]:cursor-pointer [&_.ProseMirror_a:not([data-citation-marker]):focus-visible]:outline [&_.ProseMirror_a:not([data-citation-marker]):focus-visible]:outline-[var(--vds-link)] [&_.ProseMirror_code:not(pre_code)]:!inline [&_.ProseMirror_code:not(pre_code)]:[overflow-wrap:anywhere] [&_.ProseMirror]:select-text ${MARKDOWN_SLASH_MENU_CLASS}`}
        data-shortcut-scope="markdown"
        data-testid={readOnly ? 'markdown-preview' : 'markdown-visual-editor'}
        onBeforeInputCapture={markUserEdit}
        onCutCapture={markUserEdit}
        onDropCapture={markUserEdit}
        onPasteCapture={markUserEdit}
        onClickCapture={(event) => {
          const copyButton = copyButtonFromTarget(event.target)
          if (copyButton) {
            event.preventDefault()
            event.stopPropagation()
            const code = codeBlockCopyText(copyButton)
            if (code === null) {
              toast({ title: t('markdown.codeCopyFailed'), tone: 'error' })
              return
            }
            void writeClipboard(code)
              .then(() => toast({ title: t('markdown.codeCopied'), tone: 'success' }))
              .catch(() => toast({ title: t('markdown.codeCopyFailed'), tone: 'error' }))
            return
          }
          const link =
            event.target instanceof Element
              ? event.target.closest<HTMLElement>(DOCUMENT_LINK_SELECTOR)
              : null
          if (!link) return
          event.preventDefault()
          event.stopPropagation()
          openDocumentLink(documentLinkTarget(link.getAttribute(DOCUMENT_LINK_ATTRIBUTE) ?? ''))
        }}
        onMouseOverCapture={(event) => showDocumentLink(event.target)}
        onMouseLeave={leaveDocumentLink}
        onFocusCapture={(event) => showDocumentLink(event.target)}
        onBlurCapture={leaveDocumentLink}
        onPointerDownCapture={(event) => {
          if (copyButtonFromTarget(event.target)) return
          if (event.target instanceof Element && event.target.closest(EDITOR_ACTION_SELECTOR))
            markUserEdit()
        }}
        onMouseDownCapture={(event) => {
          const content = hostRef.current?.querySelector(EDITOR_CONTENT_SELECTOR)
          if (!(event.target instanceof Node) || !content?.contains(event.target)) {
            pointerStartRef.current = null
            return
          }
          const host =
            event.target instanceof Element
              ? event.target.closest<HTMLElement>(CODE_EDITOR_SELECTOR)
              : null
          pointerStartRef.current = { host, x: event.clientX, y: event.clientY }
        }}
        onMouseMoveCapture={(event) => {
          const pointerStart = pointerStartRef.current
          const crepe = crepeRef.current
          if (!pointerStart || event.buttons !== 1 || !crepe || !crepeReadyRef.current) return
          const host =
            event.target instanceof Element
              ? event.target.closest<HTMLElement>(CODE_EDITOR_SELECTOR)
              : null
          const point = { x: event.clientX, y: event.clientY }
          crepe.editor.action((ctx) => {
            syncCodeEditorPointerSelection(ctx.get(editorViewCtx), pointerStart, host, point)
          })
        }}
        onMouseUp={captureSelection}
        onKeyUp={captureSelection}
        onKeyDownCapture={(event) => {
          if (event.key === 'Escape' && hoveredLink) {
            event.preventDefault()
            event.stopPropagation()
            setHoveredLink(null)
            return
          }
          if (
            event.key === 'Enter' &&
            event.target instanceof Element &&
            event.target.matches(DOCUMENT_LINK_SELECTOR)
          ) {
            event.preventDefault()
            event.stopPropagation()
            openDocumentLink(
              documentLinkTarget(event.target.getAttribute(DOCUMENT_LINK_ATTRIBUTE) ?? '')
            )
            return
          }
          markKeyboardDeletion(event.key)
          const shortcut = resolveMarkdownShortcut(event.nativeEvent)
          if (!shortcut && !suppressMarkdownDefaultShortcut(event.nativeEvent)) return
          event.preventDefault()
          event.stopPropagation()
          if (shortcut) runMarkdownShortcut(shortcut.id)
        }}
      />
      {hoveredLink &&
      (referencePreview || hoveredLink.kind === 'citation' || hoveredLink.kind === 'reference') ? (
        <BibliographyCard
          key={`${session.id}:${hoveredLink.href}`}
          anchorRef={linkAnchorRef}
          preview={referencePreview}
          handle={hoveredLink.kind === 'citation' ? hoveredLink.handle : undefined}
          referenceHref={hoveredLink.kind === 'reference' ? hoveredLink.href : undefined}
          resolveReference={resolveRelativeReference}
          resolve={resolveDocumentCitation}
          onClose={() => {
            retainDocumentLink()
            linkAnchorRef.current = null
            setHoveredLink(null)
          }}
          onEnter={retainDocumentLink}
          onLeave={leaveDocumentLink}
          onOpen={(href) => openDocumentLink({ kind: 'external', href })}
        />
      ) : (
        hoveredLink && (
          <Tooltip
            open
            portalled
            anchorRef={linkAnchorRef}
            side="bottom"
            onOpenChange={(open) => {
              if (!open) setHoveredLink(null)
            }}
          >
            <TooltipContent data-testid="markdown-link-tooltip">
              {t(
                hoveredLink.kind === 'external'
                  ? 'markdown.linkOpenExternal'
                  : hoveredLink.kind === 'unavailable'
                    ? 'markdown.linkUnavailable'
                    : 'markdown.linkOpenInternal',
                { url: hoveredLink.href }
              )}
            </TooltipContent>
          </Tooltip>
        )
      )}
    </>
  )
}

export function MarkdownDocument({
  modeControlHost,
  formatOnSave = false,
  sessionId,
  tabId,
  toolbarActions,
  viewKind,
}: {
  modeControlHost?: HTMLElement | null
  formatOnSave?: boolean
  sessionId: string
  tabId: string
  toolbarActions?: ReactNode
  viewKind: DocumentViewKind
}): React.JSX.Element {
  const { t } = useTranslation('workbench')
  const editorRuntimeRevision = useApp().state.editorRuntimeRevision
  const session = useDocumentWorkspace().sessions[sessionId]
  const workspace = useWorkspaceController()
  const [editorToolbarHost, setEditorToolbarHost] = useState<HTMLDivElement | null>(null)
  const [editorToolbarActions, setEditorToolbarActions] = useState<ReactNode>(null)
  const visualDisabled = Boolean(session?.lightweightText || !session?.capabilities.can_edit)
  const sourceActive = viewKind === 'source' || Boolean(session?.lightweightText)
  const [sourceSessionId, setSourceSessionId] = useState<string | null>(null)

  useEffect(() => {
    if (sourceActive) setSourceSessionId(sessionId)
    else if (sourceSessionId !== sessionId) setSourceSessionId(null)
  }, [sessionId, sourceActive, sourceSessionId])

  useEffect(() => {
    if (session?.lightweightText && viewKind !== 'source') workspace.setTabView(tabId, 'source')
    else if (visualDisabled && viewKind === 'edit') workspace.setTabView(tabId, 'preview')
  }, [session?.lightweightText, tabId, viewKind, visualDisabled, workspace])

  if (!session || session.loadState === 'loading') {
    return <div className="vds-viewer-empty">{t('markdown.opening')}</div>
  }
  if (session.loadState === 'error' || session.text === null) {
    return <div className="vds-viewer-empty">{t('markdown.unreadable')}</div>
  }

  return (
    <section className="vds-markdown-workbench grid size-full min-h-0 min-w-0 grid-rows-[auto_minmax(0,1fr)] overflow-hidden bg-[var(--vds-bg-gray-default)] [[data-theme=dark]_&]:bg-[var(--vds-bg-page)]">
      <MarkdownHeader
        modeControlHost={modeControlHost}
        sessionId={sessionId}
        tabId={tabId}
        viewKind={viewKind}
        editorActions={editorToolbarActions}
        editorActionsRef={setEditorToolbarHost}
        toolbarActions={toolbarActions}
        visualDisabled={visualDisabled}
      />
      {(sourceActive || sourceSessionId === sessionId) && (
        <div
          key="source"
          className="vds-markdown-source min-h-0 min-w-0 overflow-hidden"
          data-testid="markdown-source-editor"
          hidden={!sourceActive}
        >
          <MonacoDocument
            key={`${tabId}:${editorRuntimeRevision}`}
            active={sourceActive}
            formatOnSave={formatOnSave}
            sessionId={sessionId}
            tabId={tabId}
            viewKind="source"
            toolbarHost={editorToolbarHost}
          />
        </div>
      )}
      {!sourceActive && (
        <div className="vds-markdown-visual">
          <MarkdownVisualEditor
            key={viewKind}
            formatOnSave={formatOnSave}
            readOnly={viewKind === 'preview' || !session.capabilities.can_edit}
            sessionId={sessionId}
            tabId={tabId}
            onToolbarChange={setEditorToolbarActions}
          />
        </div>
      )}
    </section>
  )
}
