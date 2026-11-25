import { useEffect, useRef, useState } from 'react'
import {
  getDocument,
  GlobalWorkerOptions,
  type PDFDocumentLoadingTask,
  type PDFDocumentProxy,
  type RenderTask,
} from 'pdfjs-dist/legacy/build/pdf.mjs'
import pdfWorkerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'
import { Spinner } from '../../../components/ui'
import { isDocumentLoadFailure, loadDocument, type DocumentSource } from '../api'
import { PdfBinaryDataFactory } from './assets'

const RENDER_SCALE = 2
const CONTEXT_PADDING = 24
const POINT_RADIUS = 4
const PAGE_MARGIN_RATIO = 0.1
const FALLBACK_PAGE_FRACTION = 0.28
GlobalWorkerOptions.workerSrc = pdfWorkerUrl

type Anchor = {
  page: number
  quads: number[][]
  point?: [number, number] | null
}

export default function PdfExcerpt({
  source,
  anchor,
  candidate = false,
  label,
  unavailable,
}: {
  source: DocumentSource
  anchor?: Anchor
  candidate?: boolean
  label: string
  unavailable: string
}): React.JSX.Element | null {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [document, setDocument] = useState<PDFDocumentProxy>()
  const [loadFailed, setLoadFailed] = useState(false)
  const [result, setResult] = useState<{
    anchor: Anchor
    document: PDFDocumentProxy
    success: boolean
  }>()

  useEffect(() => {
    let active = true
    let task: PDFDocumentLoadingTask | undefined
    setDocument(undefined)
    setLoadFailed(false)
    void (async () => {
      const opened = await loadDocument(source)
      if (!active) return
      if (isDocumentLoadFailure(opened) || opened.viewer !== 'pdf' || !opened.bytes.length)
        throw new Error('PDF excerpt unavailable')
      task = getDocument({
        data: opened.bytes,
        BinaryDataFactory: PdfBinaryDataFactory,
        useWorkerFetch: false,
      })
      const loaded = await task.promise
      if (active) setDocument(loaded)
    })().catch(() => {
      if (active) setLoadFailed(true)
    })
    return () => {
      active = false
      void task?.destroy().catch(() => {})
    }
  }, [source])

  useEffect(() => {
    if (!document || !anchor) return
    let active = true
    let render: RenderTask | undefined
    void (async () => {
      const page = await document.getPage(anchor.page)
      const target = canvas.current
      if (!active || !target) return
      const context = target.getContext('2d')
      if (!context) throw new Error('PDF excerpt canvas unavailable')

      const viewport = page.getViewport({ scale: RENDER_SCALE })
      const { width, height } = viewport
      const point = anchor.point
      const quads = point ? [[point[0], point[1], point[0], point[1]]] : anchor.quads
      const padding = CONTEXT_PADDING * RENDER_SCALE
      const left = Math.max(
        0,
        Math.min(PAGE_MARGIN_RATIO, ...quads.map((quad) => quad[0])) * width - padding
      )
      const right = Math.min(
        width,
        Math.max(1 - PAGE_MARGIN_RATIO, ...quads.map((quad) => quad[2])) * width + padding
      )
      const top = quads.length
        ? Math.max(0, Math.min(...quads.map((quad) => quad[1])) * height - padding)
        : 0
      const bottom = quads.length
        ? Math.min(height, Math.max(...quads.map((quad) => quad[3])) * height + padding)
        : height * FALLBACK_PAGE_FRACTION
      // An offscreen canvas lets rapid row changes cancel independently of the displayed preview.
      const buffer = window.document.createElement('canvas')
      buffer.width = Math.ceil(right - left)
      buffer.height = Math.ceil(bottom - top)
      const drawing = buffer.getContext('2d')
      if (!drawing) throw new Error('PDF excerpt renderer unavailable')
      render = page.render({
        canvas: buffer,
        canvasContext: drawing,
        viewport,
        transform: [1, 0, 0, 1, -left, -top],
      })
      await render.promise
      if (!active) return

      const theme = getComputedStyle(target)
      drawing.fillStyle = theme.getPropertyValue('--vds-pdf-citation-highlight').trim()
      drawing.strokeStyle = theme.getPropertyValue('--vds-brand-6').trim()
      if (point) {
        drawing.beginPath()
        drawing.arc(
          point[0] * width - left,
          point[1] * height - top,
          POINT_RADIUS * RENDER_SCALE,
          0,
          2 * Math.PI
        )
        drawing.fill()
        drawing.stroke()
      } else {
        for (const [x0, y0, x1, y1] of quads) {
          const bounds = [
            x0 * width - left,
            y0 * height - top,
            (x1 - x0) * width,
            (y1 - y0) * height,
          ] as const
          if (candidate) {
            drawing.lineWidth = RENDER_SCALE
            drawing.setLineDash([3 * RENDER_SCALE, 2 * RENDER_SCALE])
            drawing.strokeRect(...bounds)
          } else {
            drawing.globalCompositeOperation = 'multiply'
            drawing.globalAlpha = 0.45
            drawing.fillRect(...bounds)
          }
        }
      }
      target.width = buffer.width
      target.height = buffer.height
      context.drawImage(buffer, 0, 0)
      setResult({ anchor, document, success: true })
    })().catch(() => {
      if (active) setResult({ anchor, document, success: false })
    })
    return () => {
      active = false
      render?.cancel()
    }
  }, [document, anchor, candidate])

  if (!anchor) return null
  const current = result?.anchor === anchor && result.document === document ? result : undefined
  const ready = current?.success === true
  const failed = loadFailed || current?.success === false
  return (
    <>
      {!ready && !failed && <Spinner size="sm" />}
      {failed && <p role="status">{unavailable}</p>}
      <canvas
        ref={canvas}
        hidden={!ready}
        data-testid="pdf-excerpt"
        role="img"
        aria-label={label}
        className="block h-auto max-h-[var(--vds-preview-content-max-height)] w-full object-contain"
      />
    </>
  )
}
