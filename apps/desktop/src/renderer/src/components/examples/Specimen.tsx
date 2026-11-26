import { useLayoutEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { PortalProvider, usePortalDocument } from '../ui'

export function Specimen({
  title,
  children,
  centered = false,
  size = 'standard',
}: {
  title: string
  children: ReactNode
  centered?: boolean
  size?: 'standard' | 'compact' | 'expanded'
}): ReactNode {
  const height =
    size === 'compact'
      ? 'h-[var(--vds-component-preview-height)]'
      : size === 'expanded'
        ? 'h-[calc(var(--vds-component-preview-height)+var(--vds-space-10)*2)]'
        : 'h-[calc(var(--vds-component-preview-height)*2)]'
  const parent = usePortalDocument()
  const [frame, setFrame] = useState<HTMLIFrameElement | null>(null)
  const [document, setDocument] = useState<Document | null>(null)
  useLayoutEffect(() => {
    if (!frame) return
    const prepare = (): void => {
      const target = frame.contentDocument
      if (!target) return
      target.head.replaceChildren(
        ...Array.from(parent.head.querySelectorAll('style, link[rel="stylesheet"]'), (node) =>
          node.cloneNode(true)
        )
      )
      const sync = (): void => {
        target.documentElement.className = parent.documentElement.className
        const theme = parent.documentElement.dataset.theme
        if (theme) target.documentElement.dataset.theme = theme
        else delete target.documentElement.dataset.theme
      }
      sync()
      target.documentElement.classList.add('!bg-transparent')
      target.body.className = 'm-0 !bg-transparent !font-[var(--vds-fw-regular)]'
      setDocument(target)
    }
    prepare()
    frame.addEventListener('load', prepare)
    return () => frame.removeEventListener('load', prepare)
  }, [frame, parent])
  useLayoutEffect(() => {
    if (!document) return
    const observer = new MutationObserver(() => {
      document.documentElement.className = parent.documentElement.className
      document.documentElement.classList.add('!bg-transparent')
      const theme = parent.documentElement.dataset.theme
      if (theme) document.documentElement.dataset.theme = theme
      else delete document.documentElement.dataset.theme
    })
    observer.observe(parent.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'data-theme'],
    })
    return () => observer.disconnect()
  }, [document, parent])
  return (
    <>
      <iframe ref={setFrame} title={title} className={`${height} w-full border-0`} />
      {document &&
        createPortal(
          <PortalProvider document={document}>
            {centered ? (
              <div className="grid min-h-[calc(var(--vds-component-preview-height)*2)] place-items-center">
                {children}
              </div>
            ) : (
              children
            )}
          </PortalProvider>,
          document.body
        )}
    </>
  )
}
