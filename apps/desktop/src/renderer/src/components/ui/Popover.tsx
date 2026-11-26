import type * as React from 'react'
import {
  useLayoutEffect,
  useState,
  type HTMLAttributes,
  type ReactNode,
  type RefObject,
} from 'react'
import { Portal, usePortalOverlay } from './portal'

import { popoverContentClassName } from './classes'
import {
  createOpenContext,
  renderTrigger,
  useFloatingContentStyle,
  type FloatingAlign,
  type FloatingSide,
  type FloatingPosition,
  type OpenRootProps,
} from './floating'
import { cxWithOverrides } from './utils'
import { useFocusScope } from './focus'

const popoverContext = createOpenContext('Popover')

export type PopoverProps = OpenRootProps

export interface PopoverContentProps extends HTMLAttributes<HTMLDivElement> {
  arrow?: boolean
  hosted?: boolean
  horizontalAnchorRef?: RefObject<HTMLElement | null>
  position?: FloatingPosition
  autoFocus?: boolean
  trapFocus?: boolean
  /** 相对触发器的水平对齐；默认与触发器左缘对齐。 */
  align?: FloatingAlign
  /** 展开方向；默认按可用空间自动选择上/下。 */
  side?: FloatingSide
}

export function Popover(props: PopoverProps): React.JSX.Element {
  return <popoverContext.Provider {...props} />
}

export function PopoverTrigger(
  props: HTMLAttributes<HTMLElement> & { asChild?: boolean; children?: ReactNode }
): React.JSX.Element {
  return renderTrigger(popoverContext.useOpenContext(), props)
}

export function PopoverContent({
  hosted = false,
  ...props
}: PopoverContentProps): React.JSX.Element | null {
  const renderOverlay = usePortalOverlay()
  const { open } = popoverContext.useOpenContext()
  if (!open) return null
  const content = <PopoverContentView {...props} />
  return <>{hosted && renderOverlay ? renderOverlay(content) : content}</>
}

function PopoverContentView({
  arrow = false,
  children,
  align = 'start',
  className,
  side = 'auto',
  style,
  position,
  autoFocus = true,
  trapFocus = false,
  horizontalAnchorRef,
  ...props
}: PopoverContentProps): React.JSX.Element | null {
  const context = popoverContext.useOpenContext()
  const { contentId, contentRef, open } = context
  const positionedStyle = useFloatingContentStyle(
    { ...context, position: position ?? context.position },
    style,
    side,
    align,
    horizontalAnchorRef,
    context.anchorRef
  )
  const [arrowPosition, setArrowPosition] = useState<{
    side: Exclude<FloatingSide, 'auto'>
    offset: number
  } | null>(null)
  useLayoutEffect(() => {
    const content = contentRef.current
    const anchor = context.anchorRef.current
    if (!arrow || !open || !content || !anchor) return
    const measure = (): void => {
      const panel = content.getBoundingClientRect()
      const trigger = anchor.getBoundingClientRect()
      const placement =
        panel.bottom <= trigger.top
          ? 'top'
          : panel.top >= trigger.bottom
            ? 'bottom'
            : panel.right <= trigger.left
              ? 'left'
              : 'right'
      const horizontal = placement === 'top' || placement === 'bottom'
      const style = content.ownerDocument.defaultView!.getComputedStyle(content)
      const half = Number.parseFloat(style.getPropertyValue('--vds-popover-arrow-size')) / 2
      const inset = Number.parseFloat(style.borderTopLeftRadius) + half
      const border = Number.parseFloat(horizontal ? style.borderLeftWidth : style.borderTopWidth)
      const center = horizontal
        ? trigger.left + trigger.width / 2 - panel.left - border
        : trigger.top + trigger.height / 2 - panel.top - border
      const offset = Math.max(
        inset,
        Math.min(center, (horizontal ? panel.width : panel.height) - inset)
      )
      setArrowPosition((current) =>
        current?.side === placement && current.offset === offset
          ? current
          : { side: placement, offset }
      )
    }
    measure()
    const observer = new content.ownerDocument.defaultView!.ResizeObserver(measure)
    observer.observe(content)
    observer.observe(anchor)
    return () => observer.disconnect()
  }, [
    arrow,
    open,
    contentRef,
    context.anchorRef,
    positionedStyle?.left,
    positionedStyle?.top,
    positionedStyle?.visibility,
  ])
  useFocusScope(
    contentRef,
    open && positionedStyle?.visibility !== 'hidden',
    trapFocus,
    autoFocus,
    context.anchorRef
  )
  if (!open) return null
  return (
    <Portal>
      <div
        tabIndex={-1}
        className={cxWithOverrides(popoverContentClassName, className)}
        id={contentId}
        ref={contentRef}
        role="region"
        style={positionedStyle}
        {...props}
      >
        {arrow && arrowPosition && (
          <PopoverArrow side={arrowPosition.side} offset={arrowPosition.offset} />
        )}
        {children}
      </div>
    </Portal>
  )
}

export function PopoverArrow({
  side = 'bottom',
  offset,
  className,
  style,
  ...props
}: HTMLAttributes<HTMLSpanElement> & {
  side?: Exclude<FloatingSide, 'auto'>
  offset?: number
}): React.JSX.Element {
  const horizontal = side === 'top' || side === 'bottom'
  return (
    <span
      aria-hidden="true"
      data-slot="popover-arrow"
      data-side={side}
      className={cxWithOverrides(
        `pointer-events-none absolute size-[var(--vds-popover-arrow-size)] rotate-45 bg-[var(--vds-bg-white-default)] ${side === 'bottom' ? 'top-0 -translate-x-1/2 -translate-y-1/2' : side === 'top' ? 'bottom-0 -translate-x-1/2 translate-y-1/2' : side === 'left' ? 'right-0 translate-x-1/2 -translate-y-1/2' : 'left-0 -translate-x-1/2 -translate-y-1/2'}`,
        className
      )}
      style={{ ...(horizontal ? { left: offset ?? '50%' } : { top: offset ?? '50%' }), ...style }}
      {...props}
    />
  )
}

export const PopoverAnchor = ({ children }: { children?: ReactNode }): React.JSX.Element => (
  <>{children}</>
)
