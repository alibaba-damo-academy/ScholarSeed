import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { EditorView } from '@codemirror/view'
import { autoUpdate, computePosition, flip, offset, shift, size } from '@floating-ui/dom'
import { tags } from '@lezer/highlight'

// Crepe's default One Dark extension freezes code colors independently of the app.
// CSS variables let existing editor instances follow explicit and system themes.
export const markdownCodeTheme: ReturnType<typeof EditorView.theme>[] = [
  EditorView.theme({
    '&': { color: 'var(--code-text)', backgroundColor: 'var(--crepe-color-surface)' },
    '.cm-content': { caretColor: 'var(--text-primary)', fontFamily: 'var(--code-font-family)' },
    '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--text-primary)' },
    '.cm-gutters': {
      color: 'var(--text-tertiary)',
      backgroundColor: 'var(--crepe-color-surface)',
      borderColor: 'var(--divider-default)',
    },
    '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: 'var(--other-overlay-1)' },
    '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': {
      backgroundColor: 'var(--brand-light-bg-active)',
    },
    '.cm-selectionMatch': { backgroundColor: 'var(--brand-light-bg-default)' },
    '.cm-searchMatch': { backgroundColor: 'var(--warning-light-bg-default)' },
    '.cm-searchMatch.cm-searchMatch-selected': {
      backgroundColor: 'var(--warning-light-bg-active)',
    },
    '.cm-panels, .cm-tooltip': {
      backgroundColor: 'var(--bg-white-default)',
      color: 'var(--text-primary)',
      borderColor: 'var(--divider-default)',
    },
  }),
  syntaxHighlighting(
    HighlightStyle.define([
      { tag: tags.keyword, color: 'var(--code-keyword)' },
      { tag: [tags.name, tags.propertyName, tags.typeName], color: 'var(--code-identifier)' },
      { tag: [tags.string, tags.number, tags.bool, tags.atom], color: 'var(--code-string)' },
      { tag: tags.comment, color: 'var(--code-comment)' },
    ])
  ),
]

const LANGUAGE_TRIGGER = '.milkdown-code-block .language-button[data-expanded="true"]'
const LANGUAGE_PICKER = '.language-picker'
const POSITION_PROPERTIES = [
  '--markdown-language-x',
  '--markdown-language-y',
  '--markdown-language-available-height',
  '--markdown-language-available-width',
] as const

/** Adapt the vendor's bottom-only picker without replacing its search/selection model. */
export function installMarkdownLanguagePositioning(root: HTMLElement): () => void {
  const active = new Map<HTMLElement, () => void>()
  const styles = getComputedStyle(root)
  const padding = Number.parseFloat(styles.getPropertyValue('--space-2'))
  const gap = Number.parseFloat(styles.getPropertyValue('--space-1'))
  const release = (picker: HTMLElement, stop: () => void): void => {
    stop()
    active.delete(picker)
    for (const property of POSITION_PROPERTIES) picker.style.removeProperty(property)
  }
  const reconcile = (): void => {
    const open = new Set<HTMLElement>()
    for (const trigger of root.querySelectorAll<HTMLElement>(LANGUAGE_TRIGGER)) {
      const picker = trigger.parentElement?.querySelector<HTMLElement>(LANGUAGE_PICKER)
      if (!picker?.querySelector('.list-wrapper')) continue
      open.add(picker)
      if (active.has(picker)) continue
      const update = (): void => {
        void computePosition(trigger, picker, {
          placement: 'bottom-start',
          middleware: [
            offset(gap),
            flip({ padding }),
            shift({ padding }),
            size({
              padding,
              apply({ availableHeight, availableWidth }) {
                picker.style.setProperty(
                  '--markdown-language-available-height',
                  `${Math.max(0, availableHeight)}px`
                )
                picker.style.setProperty(
                  '--markdown-language-available-width',
                  `${Math.max(0, availableWidth)}px`
                )
              },
            }),
          ],
        })
          .then(({ x, y }) => {
            if (!active.has(picker)) return
            picker.style.setProperty('--markdown-language-x', `${x}px`)
            picker.style.setProperty('--markdown-language-y', `${y}px`)
          })
          .catch((error) => console.error('Markdown language picker positioning failed', error))
      }
      active.set(picker, autoUpdate(trigger, picker, update))
    }
    for (const [picker, stop] of active) if (!open.has(picker)) release(picker, stop)
  }
  const observer = new MutationObserver(reconcile)
  const onKeyDown = (event: KeyboardEvent): void => {
    const target = event.target
    if (!(target instanceof Element)) return
    for (const picker of active.keys()) {
      if (!picker.contains(target)) continue
      const trigger = picker.parentElement?.querySelector<HTMLButtonElement>('.language-button')
      if (!trigger) return
      const close = (): void => {
        if (trigger.dataset.expanded === 'true') trigger.click()
        trigger.focus()
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        close()
      } else if (event.key === 'Enter' && target.closest('[data-language]')) {
        // ProseMirror captures Enter before the vendor listbox. Reuse the item's
        // own click action so keyboard and pointer share the same transaction.
        event.preventDefault()
        event.stopPropagation()
        ;(target.closest('[data-language]') as HTMLElement).click()
        trigger.focus()
      }
      return
    }
  }
  root.addEventListener('keydown', onKeyDown, true)
  observer.observe(root, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['data-expanded'],
  })
  reconcile()
  return () => {
    observer.disconnect()
    root.removeEventListener('keydown', onKeyDown, true)
    for (const [picker, stop] of active) release(picker, stop)
  }
}
