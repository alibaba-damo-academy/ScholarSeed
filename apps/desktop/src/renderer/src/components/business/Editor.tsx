import React from 'react'
import type { ComposerDraftStore } from '../../draft'
import { AttachmentContainer } from '../primitive'
import { Input, Textarea, type TextareaProps } from '../ui'
import { acceptsPrediction } from '../../prediction'

const COMPOSITION_KEY_CODE = 229
const SCROLL_EDGE_TOLERANCE_PX = 1
const SCROLL_INDICATOR_IDLE_MS = 500
// Chromium needs a text node to place the caret inside an empty inline field.
const TEMPLATE_FIELD_CARET = '\u200b'

function templateText(span: HTMLElement): string {
  if (span.childNodes.length === 1 && span.firstChild?.nodeName === 'BR') return ''
  return span.innerText.replace(TEMPLATE_FIELD_CARET, '')
}

function focusTemplateField(field: HTMLSpanElement): void {
  const selection = field.ownerDocument.getSelection()
  if (selection) {
    const range = field.ownerDocument.createRange()
    range.selectNodeContents(field)
    range.collapse(false)
    selection.removeAllRanges()
    selection.addRange(range)
  }
  field.focus()
}

function focusTemplateStart(field: HTMLSpanElement | null, offset = 0): void {
  const host = field?.parentElement
  const prefix = field?.previousElementSibling
  if (!host?.isContentEditable || !prefix) return
  host.focus()
  const node = prefix.firstChild ?? prefix
  host.ownerDocument
    .getSelection()
    ?.collapse(node, node instanceof Text ? Math.min(offset, node.length) : 0)
}

function templateRangeStart(host: HTMLElement, range: Range): number {
  const before = range.cloneRange()
  before.setStart(host, 0)
  before.setEnd(range.startContainer, range.startOffset)
  return before.toString().replace(TEMPLATE_FIELD_CARET, '').length
}

function referenceBounds(element: Element): DOMRect[] {
  return getComputedStyle(element).display === 'contents'
    ? Array.from(element.children).flatMap(referenceBounds)
    : [element.getBoundingClientRect()]
}

export interface ComposerEditorLayout {
  multiline: boolean
  above: boolean
  below: boolean
}

export interface ComposerEditorReference {
  key: string
  content: React.ReactNode
  onRemove?: () => void
  removeLabel?: string
}

interface ComposerEditorProps extends Omit<
  TextareaProps,
  'value' | 'defaultValue' | 'onChange' | 'onCompositionStart' | 'onCompositionEnd'
> {
  draft: ComposerDraftStore
  references?: ComposerEditorReference[]
  onRemoveAllReferences?: () => void | boolean | Promise<boolean>
  inputRef: React.RefObject<HTMLTextAreaElement | null>
  maxHeight: number
  maxRows?: number
  compactContainerRef?: React.RefObject<HTMLDivElement | null>
  onLayoutChange?: (layout: ComposerEditorLayout) => void
  onChange: () => void
  prediction?: string
  typographyClassName?: string
  predictionLabel?: string
  onDismissPrediction?: () => void
  onTemplateSubmit?: () => void
}

function TemplateText({
  part,
  text,
  editable,
  field,
}: {
  part: 'prefix' | 'field' | 'suffix'
  text: string
  editable: boolean
  field?: { ref: React.RefObject<HTMLSpanElement | null>; label: string; placeholder: string }
}): React.JSX.Element {
  const localRef = React.useRef<HTMLSpanElement>(null)
  const element = field?.ref ?? localRef
  const isField = Boolean(field)
  React.useLayoutEffect(() => {
    const span = element.current
    if (!span) return
    if (isField && !text) {
      if (span.textContent !== TEMPLATE_FIELD_CARET) span.textContent = TEMPLATE_FIELD_CARET
    } else if (templateText(span) !== text) {
      span.textContent = text
    }
  }, [element, isField, text])
  const placeEmptyCaret = (event: React.SyntheticEvent<HTMLSpanElement>): void => {
    if (!field || !editable || text) return
    const span = event.currentTarget
    const selection = span.ownerDocument.getSelection()
    if (selection?.isCollapsed && span.firstChild) selection.collapse(span.firstChild, 1)
  }

  return (
    <span
      ref={element}
      data-testid={`composer-template-${part}`}
      role={field ? 'textbox' : undefined}
      aria-label={field?.label}
      aria-placeholder={field?.placeholder}
      aria-multiline={field ? true : undefined}
      aria-disabled={field && !editable ? true : undefined}
      tabIndex={field && editable ? 0 : undefined}
      data-placeholder={field && !text ? field.placeholder : undefined}
      spellCheck={false}
      className={
        field
          ? 'box-decoration-clone break-all rounded-[var(--vds-radius-3)] bg-[var(--vds-brand-light-bg-default)] px-[var(--vds-space-2)] py-[var(--vds-space-half)] text-[length:var(--vds-font-body-lv2)] font-[var(--vds-fw-medium)] text-[var(--vds-text-primary)] focus:outline-none aria-disabled:bg-[var(--vds-bg-white-disable)] aria-disabled:text-[var(--vds-text-disabled)] data-[placeholder]:break-normal data-[placeholder]:after:pointer-events-none data-[placeholder]:after:text-[var(--vds-brand-text-placeholder)] data-[placeholder]:after:content-[attr(data-placeholder)] data-[placeholder]:focus:caret-transparent data-[placeholder]:focus:before:pointer-events-none data-[placeholder]:focus:before:inline-block data-[placeholder]:focus:before:h-[var(--vds-space-4)] data-[placeholder]:focus:before:w-0 data-[placeholder]:focus:before:align-text-bottom data-[placeholder]:focus:before:outline data-[placeholder]:focus:before:outline-[var(--vds-text-primary)]'
          : 'focus:outline-none'
      }
      onFocus={placeEmptyCaret}
      onClick={placeEmptyCaret}
    />
  )
}

export const ComposerEditor = React.memo(function ComposerEditor({
  draft,
  references,
  onRemoveAllReferences,
  inputRef,
  maxHeight,
  maxRows,
  compactContainerRef,
  onLayoutChange,
  onChange,
  onKeyDown,
  prediction = '',
  typographyClassName = '',
  predictionLabel,
  onDismissPrediction,
  onTemplateSubmit,
  ...props
}: ComposerEditorProps): React.JSX.Element {
  const text = React.useSyncExternalStore(draft.subscribe, draft.getSnapshot, draft.getSnapshot)
  const template = React.useSyncExternalStore(draft.subscribe, draft.getTemplate, draft.getTemplate)
  const templateInput = React.useRef<HTMLSpanElement>(null)
  const fieldEdit = React.useRef<{
    prefix: HTMLElement
    field: HTMLSpanElement
    suffix: HTMLElement
  } | null>(null)
  const plainCaret = React.useRef<number | null>(null)
  const templateActive = template !== null
  React.useLayoutEffect(() => {
    if (!templateActive) return
    const field = templateInput.current
    const host = field?.parentElement
    if (!field || !host) return
    const capture = (): void => {
      fieldEdit.current = null
      const selection = host.ownerDocument.getSelection()
      const range = selection?.rangeCount ? selection.getRangeAt(0) : null
      const prefix = field.previousElementSibling
      const suffix = field.nextElementSibling
      if (
        range &&
        field.contains(range.startContainer) &&
        field.contains(range.endContainer) &&
        prefix instanceof HTMLElement &&
        suffix instanceof HTMLElement
      ) {
        fieldEdit.current = { prefix, field, suffix }
      }
    }
    host.addEventListener('beforeinput', capture)
    return () => {
      host.removeEventListener('beforeinput', capture)
      fieldEdit.current = null
    }
  }, [templateActive, template?.generation])
  React.useLayoutEffect(() => {
    const input = inputRef.current
    if (templateActive || !input || plainCaret.current === null) return
    const caret = plainCaret.current
    plainCaret.current = null
    input.focus()
    input.setSelectionRange(caret, caret)
  }, [templateActive, inputRef])
  React.useLayoutEffect(() => {
    if (!templateActive) return
    onLayoutChange?.({ multiline: true, above: false, below: false })
  }, [templateActive, onLayoutChange])
  React.useEffect(() => {
    const field = templateInput.current
    if (!field?.isContentEditable) return
    const frame = window.requestAnimationFrame(() => focusTemplateField(field))
    return () => window.cancelAnimationFrame(frame)
  }, [template?.generation])
  const composing = React.useRef(false)
  const referencesRef = React.useRef<HTMLDivElement>(null)
  const [referenceLayout, setReferenceLayout] = React.useState({ indent: 0, top: 0 })
  const [scrolled, setScrolled] = React.useState(false)
  const [scrollIndicator, setScrollIndicator] = React.useState<{
    height: number
    top: number
  } | null>(null)
  const scrollIdle = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  React.useEffect(() => () => clearTimeout(scrollIdle.current), [])
  const [referenceOffset, setReferenceOffset] = React.useState(0)
  const [allSelected, setAllSelected] = React.useState(false)
  const boundaries = React.useRef<(HTMLInputElement | null)[]>([])
  const pendingBoundary = React.useRef<number | null>(null)
  const hasReferences = Boolean(references?.length)
  const editorRoot = React.useRef<HTMLDivElement>(null)
  const [caretPosition, setCaretPosition] = React.useState<number | 'text' | null>(null)
  const backspaceKey =
    allSelected || caretPosition === null
      ? undefined
      : caretPosition === 'text'
        ? references?.at(-1)?.key
        : references?.[caretPosition - 1]?.key
  const syncCaretPosition = React.useCallback(() => {
    const root = editorRoot.current
    const active = root?.ownerDocument.activeElement
    if (!root || !active || !root.contains(active)) {
      setCaretPosition(null)
      return
    }
    // Keep the caret's target visible when focus moves from that caret to its remove button.
    if (active.matches('[data-caret-adjacent="true"] > [data-slot="attachment-remove"]')) return
    const boundary = boundaries.current.findIndex((input) => input === active)
    const input = inputRef.current
    const host = templateInput.current?.parentElement
    const selection = host?.ownerDocument.getSelection()
    const range = selection?.rangeCount ? selection.getRangeAt(0) : null
    const atTextStart =
      input && active === input
        ? input.selectionStart === 0 && input.selectionEnd === 0
        : host &&
          host.contains(active) &&
          range?.collapsed &&
          host.contains(range.startContainer) &&
          templateRangeStart(host, range) === 0
    setCaretPosition(boundary >= 0 ? boundary : atTextStart ? 'text' : null)
  }, [inputRef])
  React.useEffect(() => {
    const document = editorRoot.current?.ownerDocument
    if (!document || !hasReferences || props.disabled || props.readOnly) return
    document.addEventListener('selectionchange', syncCaretPosition)
    return () => document.removeEventListener('selectionchange', syncCaretPosition)
  }, [hasReferences, props.disabled, props.readOnly, syncCaretPosition])
  React.useLayoutEffect(() => {
    if (pendingBoundary.current === null) return
    const boundary = boundaries.current[Math.min(pendingBoundary.current, references?.length ?? 0)]
    pendingBoundary.current = null
    if (hasReferences && boundary) boundary.focus()
    else if (templateActive) focusTemplateStart(templateInput.current)
    else inputRef.current?.focus()
  }, [references, hasReferences, inputRef, templateActive])
  React.useLayoutEffect(() => {
    const prefix = referencesRef.current
    const input = inputRef.current
    if (!hasReferences || !prefix || !input) {
      setReferenceLayout((previous) =>
        previous.indent || previous.top ? { indent: 0, top: 0 } : previous
      )
      return
    }
    const measure = (): void => {
      const style = getComputedStyle(input)
      const bounds = prefix.getBoundingClientRect()
      const gap = Number.parseFloat(style.getPropertyValue('--vds-space-2'))
      const minimum = Number.parseFloat(style.getPropertyValue('--vds-control-height-standard'))
      const lineHeight = Number.parseFloat(style.lineHeight)
      const padding = Number.parseFloat(style.paddingBottom)
      const last = Array.from(prefix.children).flatMap(referenceBounds).at(-1) ?? bounds
      setReferenceOffset(padding + Math.max(0, (lineHeight - last.height) / 2))
      const indent = last.right - bounds.left + gap
      const stacked = indent + minimum > input.clientWidth
      const next = stacked
        ? { indent: 0, top: bounds.height + gap + padding }
        : { indent, top: last.top - bounds.top + padding }
      setReferenceLayout((previous) =>
        previous.indent === next.indent && previous.top === next.top ? previous : next
      )
    }
    const observer = new ResizeObserver(measure)
    observer.observe(prefix)
    observer.observe(input)
    measure()
    return () => observer.disconnect()
  }, [references, hasReferences, inputRef])
  const compactReservedWidth = React.useRef<number | null>(null)
  const layout = React.useRef<ComposerEditorLayout>({
    multiline: false,
    above: false,
    below: false,
  })
  React.useLayoutEffect(() => {
    const input = inputRef.current
    if (!input) return
    const publish = (multiline: boolean): void => {
      const next = {
        multiline,
        above: Boolean(text) && input.scrollTop > SCROLL_EDGE_TOLERANCE_PX,
        below:
          Boolean(text) &&
          input.scrollHeight - input.clientHeight - input.scrollTop > SCROLL_EDGE_TOLERANCE_PX,
      }
      if (
        Object.keys(next).every(
          (key) =>
            next[key as keyof ComposerEditorLayout] ===
            layout.current[key as keyof ComposerEditorLayout]
        )
      )
        return
      layout.current = next
      onLayoutChange?.(next)
    }
    const resize = (): void => {
      if (!input.getBoundingClientRect().width) return
      const style = getComputedStyle(input)
      const lineHeight = Number.parseFloat(style.lineHeight)
      const padding = Number.parseFloat(style.paddingTop) + Number.parseFloat(style.paddingBottom)
      const maximumHeight = maxRows ? lineHeight * maxRows + padding : maxHeight
      const scrollTop = input.scrollTop
      const previousWidth = input.style.width
      input.style.height = '0px'
      const container = compactContainerRef?.current
      if (container) {
        const containerStyle = getComputedStyle(container)
        const containerWidth =
          container.clientWidth -
          Number.parseFloat(containerStyle.paddingLeft) -
          Number.parseFloat(containerStyle.paddingRight)
        if (!layout.current.multiline || compactReservedWidth.current === null) {
          compactReservedWidth.current = containerWidth - input.getBoundingClientRect().width
        }
        input.style.width = `${Math.max(SCROLL_EDGE_TOLERANCE_PX, containerWidth - compactReservedWidth.current)}px`
      }
      const compactHeight = text ? input.scrollHeight : lineHeight + padding
      const prefix = referencesRef.current
      const referencesMultiline = Boolean(
        prefix &&
        (prefix.getBoundingClientRect().height > lineHeight + SCROLL_EDGE_TOLERANCE_PX ||
          prefix.getBoundingClientRect().width +
            Number.parseFloat(style.getPropertyValue('--vds-space-2')) +
            Number.parseFloat(style.getPropertyValue('--vds-control-height-standard')) >
            input.getBoundingClientRect().width)
      )
      input.style.width = previousWidth
      const contentHeight = text ? input.scrollHeight : lineHeight + padding
      input.style.height = `${Math.min(contentHeight, maximumHeight)}px`
      input.style.overflowY = contentHeight > maximumHeight ? 'auto' : 'hidden'
      input.style.maxHeight = maxRows ? `${maximumHeight}px` : ''
      input.scrollTop = scrollTop
      publish(
        referencesMultiline ||
          referenceLayout.top > Number.parseFloat(style.paddingBottom) + SCROLL_EDGE_TOLERANCE_PX ||
          compactHeight > lineHeight + padding + SCROLL_EDGE_TOLERANCE_PX
      )
    }
    let previousWidth = input.getBoundingClientRect().width
    const observer = new ResizeObserver(([entry]) => {
      const width = entry.contentRect.width
      if (width === previousWidth) return
      previousWidth = width
      resize()
    })
    observer.observe(input)
    const onScroll = (): void => publish(layout.current.multiline)
    input.addEventListener('scroll', onScroll)
    resize()
    return () => {
      observer.disconnect()
      input.removeEventListener('scroll', onScroll)
    }
  }, [
    inputRef,
    maxHeight,
    maxRows,
    compactContainerRef,
    onLayoutChange,
    text,
    prediction,
    props.className,
    props.placeholder,
    referenceLayout,
    templateActive,
  ])
  const clearAll = (onCleared?: () => void): void => {
    const revision = draft.getRevision()
    const scope = draft.getScope()
    const clear = (): void => {
      if (draft.getRevision() !== revision || draft.getScope() !== scope) return
      onCleared?.()
      if (draft.getTemplate() && !draft.getSnapshot()) draft.reset()
      else draft.set('')
      onDismissPrediction?.()
      onChange()
    }
    const result = onRemoveAllReferences?.()
    if (result instanceof Promise) {
      void result.then((removed) => {
        if (removed) clear()
      })
    } else if (result !== false) clear()
  }
  const editable = !props.disabled && !props.readOnly
  const focusPlainStart = (): void => {
    inputRef.current?.focus()
    inputRef.current?.setSelectionRange(0, 0)
    syncCaretPosition()
  }
  const focusTracking = {
    ref: editorRoot,
    onFocus: syncCaretPosition,
    onBlur: (event: React.FocusEvent<HTMLDivElement>) => {
      if (!event.currentTarget.contains(event.relatedTarget)) setCaretPosition(null)
    },
  }
  const referenceContent = (reference: ComposerEditorReference): React.ReactNode => {
    if (!editable || !reference.onRemove || !reference.removeLabel) return reference.content
    return (
      <AttachmentContainer
        data-caret-adjacent={backspaceKey === reference.key}
        removeLabel={reference.removeLabel}
        removeVisibility={backspaceKey === reference.key ? 'always' : 'hover'}
        onRemove={() => {
          reference.onRemove?.()
          const field = templateInput.current
          if (field) focusTemplateField(field)
          else focusPlainStart()
        }}
      >
        {reference.content}
      </AttachmentContainer>
    )
  }
  const handleReferenceAtTextStart = (
    event: React.KeyboardEvent<HTMLTextAreaElement | HTMLSpanElement>
  ): boolean => {
    const unmodified = !event.shiftKey && !event.altKey && !event.metaKey && !event.ctrlKey
    const last = references?.at(-1)
    if (event.key === 'ArrowLeft' && unmodified && references?.length) {
      const boundary = boundaries.current[references.length - 1]
      if (boundary) {
        event.preventDefault()
        boundary.focus()
        return true
      }
    }
    if (event.key === 'Backspace' && unmodified && last?.removeLabel && last.onRemove) {
      event.preventDefault()
      last.onRemove()
      return true
    }
    return false
  }
  const referenceBoundary = (index: number, focusTextStart: () => void): React.JSX.Element => (
    <Input
      ref={(element) => {
        boundaries.current[index] = element
      }}
      data-testid="composer-reference-boundary"
      aria-label={props['aria-label']}
      tabIndex={-1}
      unstyled
      disabled={!editable}
      value=""
      className={`!h-auto !w-[var(--vds-space-2)] !min-w-0 cursor-text !rounded-none !border-0 !bg-transparent !p-0 !shadow-none !outline-none [font:inherit]${template ? ' shrink-0 focus:!bg-[var(--vds-brand-light-bg-default)]' : ''}`}
      onChange={(event) => {
        const value = event.target.value
        if (template) {
          const field = templateInput.current
          draft.editTemplateText('prefix', value + template.prefix)
          window.requestAnimationFrame(() => {
            if (field === templateInput.current) focusTemplateStart(field, value.length)
          })
        } else {
          draft.set(value + draft.getSnapshot())
          inputRef.current?.focus()
        }
        onDismissPrediction?.()
        onChange()
      }}
      onKeyDown={(event) => {
        if (event.defaultPrevented || event.nativeEvent.isComposing) return
        if (event.key === 'Backspace' || event.key === 'Delete') {
          event.preventDefault()
          const removeIndex = event.key === 'Backspace' ? index - 1 : index
          const remove = references?.[removeIndex]?.onRemove
          if (remove) {
            pendingBoundary.current = removeIndex
            remove()
          }
        } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
          if (event.shiftKey || event.altKey || event.metaKey || event.ctrlKey) return
          event.preventDefault()
          const next = index + (event.key === 'ArrowLeft' ? -1 : 1)
          if (next >= (references?.length ?? 0)) focusTextStart()
          else boundaries.current[Math.max(0, next)]?.focus()
        }
      }}
    />
  )
  if (template) {
    const notifyChange = (): void => {
      onDismissPrediction?.()
      onChange()
    }
    const onTemplateKeyDown = (event: React.KeyboardEvent<HTMLSpanElement>): void => {
      if (
        !editable ||
        event.nativeEvent.isComposing ||
        event.nativeEvent.keyCode === COMPOSITION_KEY_CODE
      )
        return
      const host = event.currentTarget
      const field = templateInput.current
      const selection = host.ownerDocument.getSelection()
      if (!field || !selection?.rangeCount) return
      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 'a') {
        event.preventDefault()
        const all = host.ownerDocument.createRange()
        all.selectNodeContents(host)
        selection.removeAllRanges()
        selection.addRange(all)
        return
      }
      if (event.key === 'Enter' && !(event.shiftKey && field.contains(selection.anchorNode))) {
        event.preventDefault()
        onTemplateSubmit?.()
        return
      }
      if (!['Backspace', 'Delete', 'ArrowLeft', 'ArrowRight'].includes(event.key)) return
      const range = selection.getRangeAt(0)
      if (!host.contains(range.startContainer) || !host.contains(range.endContainer)) return
      const start = templateRangeStart(host, range)
      if (range.collapsed && start === 0 && handleReferenceAtTextStart(event)) return
      const end = start + range.toString().replace(TEMPLATE_FIELD_CARET, '').length
      const fieldStart = template.prefix.length
      const fieldEnd =
        fieldStart + (field.textContent ?? '').replace(TEMPLATE_FIELD_CARET, '').length
      if (event.key === 'ArrowLeft') return
      if (event.key === 'ArrowRight') {
        const next = field.nextElementSibling?.firstChild
        if (
          next &&
          !event.shiftKey &&
          !event.altKey &&
          !event.metaKey &&
          !event.ctrlKey &&
          range.collapsed &&
          field.contains(range.startContainer) &&
          start === fieldEnd
        ) {
          event.preventDefault()
          selection.collapse(next, 0)
        }
        return
      }
      const length = fieldEnd + template.suffix.length
      if (!range.collapsed && start === 0 && end === length) {
        event.preventDefault()
        clearAll(() => {
          plainCaret.current = 0
        })
        return
      }
      const adjacent =
        range.collapsed &&
        !field.contains(range.startContainer) &&
        (event.key === 'Backspace' ? start === fieldEnd : start === fieldStart)
      const crossesField =
        !range.collapsed &&
        start < fieldEnd &&
        end > fieldStart &&
        (start < fieldStart || end > fieldEnd)
      if (!adjacent && !crossesField) return
      event.preventDefault()
      const prefix = template.prefix.slice(0, Math.min(start, fieldStart))
      const next = prefix + template.suffix.slice(Math.max(0, end - fieldEnd))
      plainCaret.current = prefix.length
      if (next === text) draft.reset(next)
      else draft.set(next)
      notifyChange()
    }
    return (
      <div
        {...focusTracking}
        data-testid="composer-template"
        className={`w-full min-w-0 ${typographyClassName}`}
      >
        <div
          className="whitespace-pre-wrap pr-[var(--vds-space-2)] [overflow-wrap:anywhere] leading-[var(--vds-composer-template-field-height)]"
          onClick={(event) => {
            if (!editable || event.target !== event.currentTarget) return
            const host = templateInput.current?.parentElement
            const selection = event.currentTarget.ownerDocument.getSelection()
            if (!host || !selection?.isCollapsed) return
            host.focus()
            const end = host.ownerDocument.createRange()
            end.selectNodeContents(host.lastElementChild ?? host)
            end.collapse(false)
            selection.removeAllRanges()
            selection.addRange(end)
          }}
        >
          {references?.map((reference, index) => (
            <div
              key={reference.key}
              className="mr-[var(--vds-space-2)] inline-flex max-w-full items-center align-baseline"
            >
              {editable &&
                referenceBoundary(index, () => focusTemplateStart(templateInput.current))}
              {referenceContent(reference)}
            </div>
          ))}
          <span
            key={template.generation}
            contentEditable={editable ? 'plaintext-only' : false}
            suppressContentEditableWarning
            className="focus:outline-none"
            spellCheck={false}
            onKeyDown={onTemplateKeyDown}
            onClick={(event) => {
              const field = templateInput.current
              const suffix = field?.nextElementSibling
              const selection = event.currentTarget.ownerDocument.getSelection()
              if (
                suffix?.contains(event.target as Node) &&
                suffix.firstChild &&
                selection?.isCollapsed &&
                field?.contains(selection.anchorNode)
              ) {
                selection.collapse(suffix.firstChild, 0)
              }
            }}
            onInput={(event) => {
              const host = event.currentTarget
              const field = templateInput.current
              const edit = fieldEdit.current
              fieldEdit.current = null
              const prefix = field?.previousElementSibling
              const suffix = field?.nextElementSibling
              if (
                !(prefix instanceof HTMLElement) ||
                !(suffix instanceof HTMLElement) ||
                !field ||
                !host.contains(field)
              ) {
                const next = templateText(host)
                const selection = host.ownerDocument.getSelection()
                let caret: number | null = null
                if (selection?.focusNode && host.contains(selection.focusNode)) {
                  const before = host.ownerDocument.createRange()
                  before.selectNodeContents(host)
                  before.setEnd(selection.focusNode, selection.focusOffset)
                  caret = before.toString().replace(TEMPLATE_FIELD_CARET, '').length
                }
                if (
                  edit &&
                  edit.field === field &&
                  next.length >= template.prefix.length + template.suffix.length &&
                  next.startsWith(template.prefix) &&
                  next.endsWith(template.suffix)
                ) {
                  // Chromium can remove an emptied inline field during a field-only edit.
                  const value = next.slice(
                    template.prefix.length,
                    next.length - template.suffix.length
                  )
                  edit.prefix.textContent = template.prefix
                  edit.field.textContent = value || TEMPLATE_FIELD_CARET
                  edit.suffix.textContent = template.suffix
                  host.replaceChildren(edit.prefix, edit.field, edit.suffix)
                  if (caret !== null) {
                    selection?.collapse(
                      edit.field.firstChild,
                      value
                        ? Math.max(0, Math.min(value.length, caret - template.prefix.length))
                        : 1
                    )
                  }
                  draft.fillTemplate(value)
                } else {
                  plainCaret.current = caret
                  if (next === text) draft.reset(next)
                  else draft.set(next)
                }
              } else {
                const value = templateText(field)
                const first = field.firstChild
                if (value && first instanceof Text) {
                  const caretMarker = first.data.indexOf(TEMPLATE_FIELD_CARET)
                  if (caretMarker !== -1) first.deleteData(caretMarker, TEMPLATE_FIELD_CARET.length)
                }
                draft.editTemplateText('prefix', templateText(prefix))
                draft.fillTemplate(value)
                draft.editTemplateText('suffix', templateText(suffix))
              }
              notifyChange()
            }}
          >
            <TemplateText part="prefix" text={template.prefix} editable={editable} />
            <TemplateText
              part="field"
              field={{
                ref: templateInput,
                label: template.label,
                placeholder: template.placeholder,
              }}
              text={template.value}
              editable={editable}
            />
            <TemplateText part="suffix" text={template.suffix} editable={editable} />
          </span>
        </div>
      </div>
    )
  }
  const editor = (
    <Textarea
      {...props}
      className={`${props.className ?? ''} ![scrollbar-width:none] [&::-webkit-scrollbar]:!hidden${hasReferences ? ' w-full min-w-0' : ''}`}
      style={
        hasReferences
          ? {
              ...props.style,
              textIndent: referenceLayout.indent,
              paddingTop: referenceLayout.top || undefined,
            }
          : props.style
      }
      onScroll={(event) => {
        const input = event.currentTarget
        setScrolled(input.scrollTop > 0)
        clearTimeout(scrollIdle.current)
        const { clientHeight, scrollHeight, scrollTop } = input
        const range = scrollHeight - clientHeight
        if (range > 0 && clientHeight > 0) {
          const minimum = Number.parseFloat(
            getComputedStyle(input).getPropertyValue('--vds-scrollbar-thumb-min-size')
          )
          const height = Math.min(clientHeight, Math.max(minimum, clientHeight ** 2 / scrollHeight))
          setScrollIndicator({ height, top: (scrollTop / range) * (clientHeight - height) })
          scrollIdle.current = setTimeout(() => setScrollIndicator(null), SCROLL_INDICATOR_IDLE_MS)
        } else {
          setScrollIndicator(null)
        }
        props.onScroll?.(event)
      }}
      ref={inputRef}
      value={text}
      placeholder={!text && prediction ? prediction : props.placeholder}
      title={prediction ? predictionLabel : props.title}
      aria-keyshortcuts={prediction ? 'Tab ArrowRight' : undefined}
      data-prediction={Boolean(!text && prediction)}
      onChange={(event) => {
        onDismissPrediction?.()
        draft.set(event.target.value)
        onChange()
      }}
      onCompositionStart={() => {
        composing.current = true
        onDismissPrediction?.()
      }}
      onCompositionEnd={() => {
        composing.current = false
      }}
      onKeyDown={(event) => {
        if (
          composing.current ||
          event.nativeEvent.isComposing ||
          event.nativeEvent.keyCode === COMPOSITION_KEY_CODE
        )
          return
        if (
          editable &&
          event.currentTarget.selectionStart === 0 &&
          event.currentTarget.selectionEnd === 0 &&
          handleReferenceAtTextStart(event)
        )
          return
        if (acceptsPrediction(event, draft.getSnapshot(), prediction)) {
          event.preventDefault()
          event.stopPropagation()
          draft.set(prediction)
          onDismissPrediction?.()
          onChange()
          return
        }
        if (event.key === 'Escape' && prediction) {
          event.preventDefault()
          onDismissPrediction?.()
          return
        }
        onKeyDown?.(event)
      }}
    />
  )
  return (
    <div
      {...focusTracking}
      className={`relative w-full min-w-0 ${typographyClassName}`}
      onPointerDownCapture={() => setAllSelected(false)}
      onBlur={(event) => {
        focusTracking.onBlur(event)
        if (!event.currentTarget.contains(event.relatedTarget)) setAllSelected(false)
      }}
      onKeyDownCapture={(event) => {
        if (props.disabled || props.readOnly || composing.current || event.nativeEvent.isComposing)
          return
        if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 'a') {
          event.preventDefault()
          inputRef.current?.focus()
          inputRef.current?.select()
          setAllSelected(true)
          return
        }
        if (allSelected && (event.key === 'Backspace' || event.key === 'Delete')) {
          event.preventDefault()
          event.stopPropagation()
          setAllSelected(false)
          clearAll()
          return
        }
        if (!['Meta', 'Control', 'Shift', 'Alt'].includes(event.key)) setAllSelected(false)
      }}
    >
      {hasReferences && (
        <div
          ref={referencesRef}
          data-testid="composer-reference-list"
          data-composer-inline-references
          style={{ top: referenceOffset }}
          className={`pointer-events-none absolute left-0 top-0 z-[var(--vds-z-local-control)] flex w-max max-w-full flex-wrap items-center gap-y-[var(--vds-space-1)] [&>*]:pointer-events-auto ${scrolled ? 'invisible' : ''}`}
        >
          {references?.map((reference, index) => (
            <React.Fragment key={reference.key}>
              {referenceBoundary(index, focusPlainStart)}
              <div
                data-testid={allSelected ? 'composer-selected-reference' : undefined}
                className={`flex max-w-full shrink-0 items-center ${allSelected ? 'bg-[var(--vds-brand-light-bg-default)]' : ''}`}
              >
                {referenceContent(reference)}
              </div>
            </React.Fragment>
          ))}
        </div>
      )}
      {editor}
      {scrollIndicator && (
        <span
          aria-hidden="true"
          data-testid="composer-scroll-indicator"
          className="pointer-events-none absolute right-[calc(-1*var(--vds-composer-right-padding,var(--vds-space-0)))] z-[var(--vds-z-local-control)] w-[var(--vds-overlay-scrollbar-size)] rounded-[var(--vds-scrollbar-radius)] bg-[var(--vds-scrollbar-thumb)]"
          style={scrollIndicator}
        />
      )}
    </div>
  )
})
