import { useLayoutEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { PortalProvider, usePortalDocument } from '../ui'

export function Specimen({ title, children }: { title: string; children: ReactNode }): ReactNode {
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
      <iframe
        ref={setFrame}
        title={title}
        className="h-[calc(var(--vds-component-preview-height)*2)] w-full border-0"
      />
      {document &&
        createPortal(
          <PortalProvider document={document}>{children}</PortalProvider>,
          document.body
        )}
    </>
  )
}
