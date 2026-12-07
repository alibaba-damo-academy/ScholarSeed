import React, { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { OPS, type PDFPageProxy, type RenderTask } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { MessageSquareText } from 'lucide-react'

import { TextLayerBuilder } from 'pdfjs-dist/legacy/web/pdf_viewer.mjs'

import {
  Button,
  IconButton,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Tooltip,
} from '../../../components/ui'
import { Icon } from '../../../icons'
import type { PdfComment, PdfMark } from '../api'
import type { PdfPointMarkRecord } from '../../../contracts/workbench'
import type { PdfVisualRegion } from './analysis'
import type { PdfFonts } from './fonts'
import {
  citationRegions,
  commentLayout,
  clipQuads,
  enclosingRectangle,
  matchPassageText,
  matchReadingText,
  normalizeHighlightQuads,
  searchQuads,
  nearestRectangle,
  projectVisibleMarks,
  type Rectangle,
  type Size,
} from './geometry'
import { externalPdfLinks, PDF_ANNOTATION_INTENT, type ExternalPdfLink } from './links'
import {
  PDF_HIGHLIGHT_OPACITY,
  PDF_HIGHLIGHT_VISUAL_CLASS,
  PDF_MARK_COLORS,
  PDF_SEARCH_HIGHLIGHT_OPACITY,
  PDF_STRIKETHROUGH_THICKNESS,
  PDF_UNDERLINE_OPACITY,
  PDF_UNDERLINE_THICKNESS,
  pdfMarkVisualClass,
} from './records'
import { internalLink, type PdfDestination, type PdfInternalLink } from './navigation'
import { latestIntersection } from './utils'
import { groupPdfRegions, pdfRegionText, paintedGraphics } from './regions'

const NEAR_PAGE_MARGIN = '600px'
const MAX_RENDER_PIXELS = 16_000_000
const PDF_ZOOM_RENDER_DELAY_MS = 400
const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)'

export interface PdfPassageLocation {
  page: HTMLElement
  outlines: readonly HTMLElement[]
}

function flashReveal(node: HTMLElement): Animation {
  const time = getComputedStyle(document.documentElement)
    .getPropertyValue('--selection-reveal-duration')
    .trim()
  const duration = Number.parseFloat(time) * (time.endsWith('s') && !time.endsWith('ms') ? 1000 : 1)
  node.getAnimations().forEach((animation) => animation.cancel())
  return node.animate(
    window.matchMedia(REDUCED_MOTION_QUERY).matches
      ? [{ opacity: 1 }, { opacity: 0 }]
      : [{ opacity: 0 }, { opacity: 1 }, { opacity: 0 }, { opacity: 1 }, { opacity: 0 }],
    { duration, fill: 'forwards' }
  )
}

export function revealPdfPassages(
  viewport: HTMLElement,
  locations: readonly PdfPassageLocation[],
  onComplete: () => void
): void {
  const outlines = locations.flatMap(({ outlines }) => outlines)
  const bounds = outlines[0]?.getBoundingClientRect()
  const target = bounds ?? locations[0]?.page.getBoundingClientRect()
  if (!target) return
  const visible = viewport.getBoundingClientRect()
  const floating = viewport
    .closest('.vds-pdf-reader')
    ?.querySelector('[data-pdf-floating-panel="true"]')
    ?.getBoundingClientRect()
  const belowPanel =
    floating && bounds && bounds.bottom - bounds.top <= visible.bottom - floating.bottom
  const revealTop = belowPanel ? Math.max(visible.top, floating.bottom) : visible.top
  viewport.scrollBy({
    behavior: 'instant',
    top: (target.top + target.bottom - revealTop - visible.bottom) / 2,
    left: (target.left + target.right - visible.left - visible.right) / 2,
  })
  const animation = outlines.map(flashReveal).at(-1)
  if (animation) animation.onfinish = onComplete
  else window.requestAnimationFrame(onComplete)
}
const PDF_ANNOTATION_CLICK_MAX_MOVEMENT_PX = 6
const PDF_READING_HIGHLIGHT_VERTICAL_INSET = 0.05

function releaseCanvas(canvas: HTMLCanvasElement | null): void {
  if (!canvas) return
  canvas.width = 0
  canvas.height = 0
}

function PdfPageFrame({
  size,
  thumbnail,
  children,
}: {
  size: Size
  thumbnail?: boolean
  children: ReactNode
}): React.JSX.Element {
  return thumbnail ? (
    <>{children}</>
  ) : (
    <div
      data-pdf-page-frame
      className="vds-pdf-page-frame relative mx-auto mb-[var(--space-4)] w-max"
      style={{ width: size.width, height: size.height }}
    >
      {children}
    </div>
  )
}

interface PdfLinkTarget {
  matched: boolean
  quad: number[]
}

export type PdfFocusTarget =
  | { kind: 'page'; page: number; onReveal: (sequence: number) => void }
  | {
      kind: 'passage'
      page: number
      segments: readonly {
        page: number
        text: string
        line_start?: number
        line_end?: number
        quads?: readonly number[][]
      }[]
      onLocate: (sequence: number, page: number, location: PdfPassageLocation) => void
    }
  | { kind: 'reading'; page: number; text: string; quads?: number[][] }
  | { kind: 'search'; page: number; ordinal: number }
  | { kind: 'annotation'; page: number; id: string }
  | { kind: 'citation'; page: number; region?: number }
  | { kind: 'link'; page: number; left: number; top: number }
export type PdfFocus = PdfFocusTarget & { sequence: number }

export interface PdfPageProps {
  page: PDFPageProxy
  fonts: PdfFonts
  scale: number
  annotations?: PdfMark[]
  comments?: readonly Pick<PdfComment, 'mark_id' | 'body'>[]
  hideCommentPins?: boolean
  search?: string
  focus?: PdfFocus
  citationQuads?: number[][]
  flashCitation?: boolean
  selectionQuads?: number[][]
  visualRegionImageInputAvailable?: boolean
  copyingVisualRegionId?: string
  thumbnail?: boolean
  keepRendered?: boolean
  onAnnotationOpen?: (mark: PdfMark) => void
  onInternalLink?: (destination: PdfDestination) => void | Promise<void>
  onVisualRegionExplain?: (region: PdfVisualRegion) => void
  onVisualRegionCopy?: (region: PdfVisualRegion) => void
  renderAnnotation?: (mark: PdfMark, close: () => void, mode?: 'edit' | 'comment') => ReactNode
  expandedAnnotationResultId?: string | null
  pointCommentEnabled?: boolean
  renderPointComment?: (point: [number, number], close: () => void) => ReactNode
  onCommentRail?: (page: PDFPageProxy, width: number) => void
}

export function PdfPage({
  page,
  fonts,
  scale,
  annotations = [],
  comments,
  hideCommentPins = false,
  search = '',
  focus,
  citationQuads = [],
  flashCitation = false,
  selectionQuads = [],
  visualRegionImageInputAvailable = true,
  copyingVisualRegionId,
  thumbnail = false,
  keepRendered = false,
  onAnnotationOpen,
  onInternalLink,
  onVisualRegionExplain,
  onVisualRegionCopy,
  renderAnnotation,
  expandedAnnotationResultId,
  pointCommentEnabled = false,
  renderPointComment,
  onCommentRail,
}: PdfPageProps): React.JSX.Element {
  const { t } = useTranslation('pdf')
  const host = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement | null>(null)
  const stagingCanvas = useRef<HTMLCanvasElement | null>(null)
  const textHost = useRef<HTMLDivElement>(null)
  const text = useRef<HTMLDivElement | null>(null)
  const annotationTriggers = useRef(new Map<string, HTMLButtonElement>())
  const annotationPointerDown = useRef<{ markId: string | null; x: number; y: number } | null>(null)
  const [openAnnotation, setOpenAnnotation] = useState<string | null>(null)
  const [openComment, setOpenComment] = useState<string | null>(null)
  const [draftPoint, setDraftPoint] = useState<[number, number] | null>(null)
  const pagePointer = useRef<{ x: number; y: number } | null>(null)
  const consumedFocus = useRef<number | undefined>(undefined)
  const [near, setNear] = useState(false)
  const [canvasReady, setCanvasReady] = useState(false)
  const [ready, setReady] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [matches, setMatches] = useState<{ quad: number[]; ordinal: number }[]>([])
  const [renderScale, setRenderScale] = useState(scale)
  const renderSequence = useRef(0)
  const renderSettled = useRef<Promise<unknown>>(Promise.resolve())
  const [readingMatches, setReadingMatches] = useState<number[][]>([])
  const [passageMatch, setPassageMatch] = useState<{
    sequence: number
    matches: {
      bounds?: Rectangle
      lineStart?: number
      lineEnd?: number
      locator: 'lines' | 'text'
    }[]
  }>()
  const [links, setLinks] = useState<PdfInternalLink[]>([])
  const [externalLinks, setExternalLinks] = useState<ExternalPdfLink[]>([])
  const [linkTarget, setLinkTarget] = useState<PdfLinkTarget | null>(null)
  const [hoveredRegion, setHoveredRegion] = useState<string | null>(null)
  const [visualRegions, setVisualRegions] = useState<PdfVisualRegion[]>([])
  const [focusedRegion, setFocusedRegion] = useState<string | null>(null)
  const viewport = page.getViewport({ scale })
  const renderable = near || keepRendered || Boolean(focus)
  const visibleAnnotations = useMemo(() => projectVisibleMarks(annotations), [annotations])
  const pointMarks = annotations.filter(
    (mark): mark is PdfPointMarkRecord =>
      mark.style === 'comment' && mark.anchor_state === 'anchored'
  )
  const commentsByMark = useMemo(() => {
    const grouped = new Map<string, string[]>()
    for (const { mark_id, body } of comments ?? []) {
      const bodies = grouped.get(mark_id) ?? []
      if (body.trim()) bodies.push(body)
      grouped.set(mark_id, bodies)
    }
    return grouped
  }, [comments])
  const textCommentPins = visibleAnnotations.filter(({ mark }) => commentsByMark.has(mark.id))
  const [pinMetrics, setPinMetrics] = useState<{ size: number; gap: number; text: Rectangle[] }>({
    size: 0,
    gap: 0,
    text: [],
  })
  useLayoutEffect(() => {
    const element = host.current
    if (!element || thumbnail) return
    const bounds = element.getBoundingClientRect()
    const styles = getComputedStyle(element)
    const size = Number.parseFloat(styles.getPropertyValue('--control-height-sm'))
    const gap = Number.parseFloat(styles.getPropertyValue('--space-1'))
    setPinMetrics({
      size: Number.isFinite(size) ? size : 0,
      gap: Number.isFinite(gap) ? gap : 0,
      text: Array.from(text.current?.querySelectorAll('span') ?? []).flatMap((span) =>
        Array.from(span.getClientRects()).map((rect) => ({
          left: rect.left - bounds.left,
          top: rect.top - bounds.top,
          right: rect.right - bounds.left,
          bottom: rect.bottom - bounds.top,
        }))
      ),
    })
  }, [page, ready, scale, thumbnail])
  const pins = commentLayout({
    anchors: hideCommentPins
      ? []
      : textCommentPins.map(({ quads }) => quads[0][1] * viewport.height),
    points: hideCommentPins
      ? []
      : [...pointMarks.map((mark) => mark.point), ...(draftPoint ? [draftPoint] : [])],
    page: viewport,
    ...pinMetrics,
  })
  useLayoutEffect(() => {
    if (!thumbnail) onCommentRail?.(page, pins.railWidth)
  }, [onCommentRail, page, pins.railWidth, thumbnail])
  useLayoutEffect(() => () => onCommentRail?.(page, 0), [onCommentRail, page])
  useEffect(() => {
    if (!pointCommentEnabled) setDraftPoint(null)
  }, [pointCommentEnabled])
  useEffect(() => {
    setDraftPoint(null)
  }, [page])
  const annotationAt = (clientX: number, clientY: number): PdfMark | undefined => {
    const bounds = host.current?.getBoundingClientRect()
    if (!bounds) return undefined
    const x = (clientX - bounds.left) / bounds.width
    const y = (clientY - bounds.top) / bounds.height
    return visibleAnnotations.find((annotation) =>
      annotation.quads.some(
        ([left, top, right, bottom]) => x >= left && x <= right && y >= top && y <= bottom
      )
    )?.mark
  }

  useEffect(() => {
    if (!host.current) return
    const observer = new IntersectionObserver(
      (entries) => setNear(latestIntersection(entries)?.isIntersecting ?? false),
      { rootMargin: NEAR_PAGE_MARGIN }
    )
    observer.observe(host.current)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    if (scale === renderScale) return
    const timer = window.setTimeout(() => setRenderScale(scale), PDF_ZOOM_RENDER_DELAY_MS)
    return () => window.clearTimeout(timer)
  }, [renderScale, scale])

  useEffect(
    () => () => {
      const settled = renderSettled.current
      const target = canvas.current
      const staging = stagingCanvas.current
      void settled
        .catch(() => undefined)
        .then(() => {
          releaseCanvas(target)
          releaseCanvas(staging)
          page.cleanup()
        })
    },
    [page]
  )

  useEffect(() => {
    const sequence = ++renderSequence.current
    const target = canvas.current
    const layer = textHost.current
    setReady(false)
    setVisualRegions([])
    setError(null)
    if (!renderable || !target || (!thumbnail && !layer)) {
      setCanvasReady(false)
      const settled = renderSettled.current
      void settled
        .catch(() => undefined)
        .then(() => {
          releaseCanvas(target)
          if (renderSequence.current !== sequence) return
          releaseCanvas(stagingCanvas.current)
          if (canvas.current === target) canvas.current = null
          page.cleanup()
        })
      return
    }
    let active = true
    let render: RenderTask | undefined
    let textLayer: TextLayerBuilder | undefined
    const events = new AbortController()
    const previousRender = renderSettled.current
    const settled = previousRender
      .catch(() => undefined)
      .then(async () => {
        if (!active) return
        const staging = stagingCanvas.current ?? document.createElement('canvas')
        stagingCanvas.current = staging
        const view = page.getViewport({ scale: renderScale })
        const ratio = Math.min(
          window.devicePixelRatio || 1,
          Math.sqrt(MAX_RENDER_PIXELS / (view.width * view.height))
        )
        staging.width = Math.max(1, Math.floor(view.width * ratio))
        staging.height = Math.max(1, Math.floor(view.height * ratio))
        const context = staging.getContext('2d')
        if (!context) return
        render = page.render({
          canvas: staging,
          canvasContext: context,
          viewport: view,
          transform: [ratio, 0, 0, ratio, 0, 0],
          recordImages: !thumbnail,
        })
        await render.promise
        if (!active) return
        target.width = staging.width
        target.height = staging.height
        const targetContext = target.getContext('2d')
        if (!targetContext) return
        targetContext.drawImage(staging, 0, 0)
        releaseCanvas(staging)
        setCanvasReady(true)
        if (thumbnail || !layer) {
          setReady(true)
          return
        }
        const content = await fonts.prepare(page)
        if (!active) return
        const operations = await page.getOperatorList()
        if (!active) return
        setVisualRegions(
          groupPdfRegions(
            page.pageNumber,
            view.width,
            view.height,
            paintedGraphics(operations, page.imageCoordinates, view, OPS),
            pdfRegionText(content, view),
            view.scale * page.userUnit
          )
        )
        const language = content.lang || document.documentElement.lang || navigator.language
        layer?.replaceChildren()
        textLayer = new TextLayerBuilder({
          pdfPage: fonts.textPage(page, language),
          abortSignal: events.signal,
          onAppend: (div: HTMLDivElement) => {
            if (!active || events.signal.aborted || renderSequence.current !== sequence) return
            layer.replaceChildren(div)
            text.current = div
          },
        })
        textLayer.div.lang = language
        if (page.pageNumber === 1) textLayer.div.dataset.ob = 'pdf-first-text'
        // @ts-expect-error PDF.js 6.3.289 types require images; its implementation accepts omission.
        await textLayer.render({ viewport: view })
        if (active && renderSequence.current === sequence && text.current === textLayer.div)
          setReady(true)
      })
    renderSettled.current = settled
    void settled.catch((reason: unknown) => {
      if (active && !(reason instanceof Error && reason.name === 'RenderingCancelledException')) {
        setError(reason instanceof Error ? reason.message : String(reason))
      }
    })
    return () => {
      active = false
      render?.cancel()
      events.abort()
      textLayer?.cancel()
      if (text.current === textLayer?.div) text.current = null
    }
  }, [renderable, page, fonts, renderScale, thumbnail])

  useEffect(() => {
    if (thumbnail || !near) return
    let active = true
    const annotationViewport = page.getViewport({ scale: 1 })
    void page
      .getAnnotations({ intent: 'display' })
      .then((items) => {
        if (active)
          setLinks(
            items.flatMap((item) => {
              const link = internalLink(item, annotationViewport)
              return link ? [link] : []
            })
          )
      })
      .catch(() => {
        if (active) setLinks([])
      })
    return () => {
      active = false
    }
  }, [near, page, thumbnail])

  useEffect(() => {
    setExternalLinks([])
    if (!near || thumbnail) return
    let active = true
    const view = page.getViewport({ scale })
    void page
      .getAnnotations({ intent: PDF_ANNOTATION_INTENT })
      .then((annotations) => {
        if (active) setExternalLinks(externalPdfLinks(annotations, view))
      })
      .catch((reason: unknown) => {
        console.error(`[pdf-links] ${reason instanceof Error ? reason.message : String(reason)}`)
      })
    return () => {
      active = false
    }
  }, [near, page, scale, thumbnail])

  useEffect(() => {
    setMatches(ready && text.current && search.trim() ? searchQuads(text.current, search) : [])
  }, [ready, search, scale])
  useEffect(() => {
    setReadingMatches(
      ready && text.current && focus?.kind === 'reading'
        ? normalizeHighlightQuads(
            focus.quads?.length
              ? focus.quads
              : searchQuads(text.current, focus.text, matchReadingText).map(({ quad }) => quad)
          ).map(([left, top, right, bottom]) => {
            const inset = (bottom - top) * PDF_READING_HIGHLIGHT_VERTICAL_INSET
            return [left, top + inset, right, bottom - inset]
          })
        : []
    )
  }, [ready, focus, scale])

  useEffect(() => {
    if (!ready || !text.current || focus?.kind !== 'passage') return
    const layer = text.current
    const segments = focus.segments.filter((item) => item.page === page.pageNumber)
    if (!segments.length) return
    setPassageMatch({
      sequence: focus.sequence,
      matches: segments.map((segment) => {
        const quads =
          segment.quads !== undefined
            ? segment.quads.map((quad) => ({ quad }))
            : searchQuads(layer, segment.text, matchPassageText)
        return {
          lineStart: segment.line_start,
          lineEnd: segment.line_end,
          locator: segment.quads !== undefined ? 'lines' : 'text',
          bounds: enclosingRectangle(
            quads.map(({ quad: [left, top, right, bottom] }) => ({ left, top, right, bottom }))
          ),
        }
      }),
    })
  }, [ready, focus, page.pageNumber, scale])
  const passageMatches =
    focus?.kind === 'passage' && passageMatch?.sequence === focus.sequence
      ? passageMatch.matches
      : []

  const searchMarks = matches.map(({ quad, ordinal }, index) => ({
    key: `search-${index}`,
    quad,
    color: '#ff9d33',
    opacity: PDF_SEARCH_HIGHLIGHT_OPACITY,
    currentSearch: focus?.kind === 'search' && ordinal === focus.ordinal,
  }))

  useEffect(() => {
    if (
      !focus ||
      (!ready && focus.kind !== 'citation' && focus.kind !== 'link') ||
      consumedFocus.current === focus.sequence
    )
      return
    if (focus.kind === 'link') {
      const pageHost = host.current
      const textLayer = text.current
      if (!pageHost) return
      if (!ready || !textLayer) {
        pageHost.scrollIntoView({ block: 'center', inline: 'nearest' })
        return
      }
      const pageBounds = pageHost.getBoundingClientRect()
      const candidates = Array.from(textLayer.querySelectorAll<HTMLElement>('span')).flatMap(
        (element) => {
          if (!element.textContent?.trim()) return []
          const rectangle = element.getBoundingClientRect()
          return rectangle.width > 0 && rectangle.height > 0 ? [{ element, rectangle }] : []
        }
      )
      const rectangle = nearestRectangle(
        candidates.map((candidate) => candidate.rectangle),
        {
          x: pageBounds.left + focus.left * pageBounds.width,
          y: pageBounds.top + focus.top * pageBounds.height,
        }
      )
      const candidate = candidates.find((item) => item.rectangle === rectangle)
      const quad = rectangle ? clipQuads([rectangle], pageBounds)[0] : undefined
      if (candidate && quad) {
        setLinkTarget({ matched: true, quad })
        candidate.element.scrollIntoView({ block: 'center', inline: 'nearest' })
      } else {
        setLinkTarget({ matched: false, quad: [focus.left, focus.top, focus.left, focus.top] })
        pageHost.scrollIntoView({ block: 'center', inline: 'nearest' })
      }
      consumedFocus.current = focus.sequence
      return
    }
    setLinkTarget(null)
    if (focus.kind === 'passage') {
      if (passageMatch?.sequence !== focus.sequence) return
      const pageHost = host.current
      if (!pageHost) return
      const outlines = [
        ...pageHost.querySelectorAll<HTMLElement>('[data-testid="pdf-passage-outline"]'),
      ]
      consumedFocus.current = focus.sequence
      focus.onLocate(focus.sequence, page.pageNumber, { page: pageHost, outlines })
      return
    }
    if (focus.kind === 'page' || (focus.kind === 'citation' && !citationQuads.length)) {
      const pageHost = host.current
      if (!pageHost) return
      pageHost.scrollIntoView({ behavior: 'instant', block: 'start', inline: 'nearest' })
      consumedFocus.current = focus.sequence
      if (focus.kind === 'page') focus.onReveal(focus.sequence)
      return
    }
    const selector =
      focus.kind === 'reading'
        ? '[data-reading-highlight]'
        : focus.kind === 'citation'
          ? '[data-citation-highlight]'
          : focus.kind === 'search'
            ? '[data-current-search=true]'
            : `[data-annotation-id="${CSS.escape(focus.id)}"]`
    const target = host.current?.querySelector<HTMLElement>(selector)
    if (!target) return
    if (focus.kind === 'citation') {
      const nodes = [...(host.current?.querySelectorAll<HTMLElement>(selector) ?? [])]
      const regions = citationRegions(citationQuads)
      const start = regions
        .slice(0, focus.region ?? 0)
        .reduce((count, region) => count + region.length, 0)
      const selected =
        focus.region === undefined
          ? nodes
          : nodes.slice(start, start + (regions[focus.region]?.length ?? 0))
      if (flashCitation) selected.forEach(flashReveal)
      const pageHost = host.current
      const viewport = pageHost?.closest<HTMLElement>('.vds-pdf-pages')
      if (selected.length && pageHost && viewport) {
        const visible = viewport.getBoundingClientRect()
        const topInset = Number.parseFloat(getComputedStyle(viewport).paddingTop)
        viewport.scrollBy({
          behavior: 'instant',
          top: pageHost.getBoundingClientRect().top - visible.top - topInset,
        })
        const bounds = enclosingRectangle(selected.map((node) => node.getBoundingClientRect()))
        if (bounds) {
          viewport.scrollBy({
            behavior: window.matchMedia(REDUCED_MOTION_QUERY).matches ? 'instant' : 'smooth',
            top: Math.max(0, (bounds.top + bounds.bottom - visible.top - visible.bottom) / 2),
            left: (bounds.left + bounds.right - visible.left - visible.right) / 2,
          })
        }
      }
    } else target.scrollIntoView({ block: 'center', inline: 'nearest' })
    consumedFocus.current = focus.sequence
  }, [ready, focus, matches, citationQuads, readingMatches, passageMatch, page.pageNumber])

  return (
    <PdfPageFrame size={viewport} thumbnail={thumbnail}>
      <div
        ref={host}
        className={
          thumbnail
            ? 'vds-pdf-thumbnail-page relative overflow-hidden bg-white'
            : 'vds-pdf-page relative m-0! flex-shrink-0 bg-white text-[var(--static-black)] leading-none shadow-[var(--shadow-2-center)]'
        }
        data-testid={thumbnail ? undefined : `pdf-page-${page.pageNumber}`}
        data-page={page.pageNumber}
        data-canvas-rendered={canvasReady}
        data-visual-region-count={visualRegions.length}
        data-text-rendered={ready}
        data-rendered={ready}
        onPointerDown={(event) => {
          pagePointer.current = event.button === 0 ? { x: event.clientX, y: event.clientY } : null
        }}
        onPointerCancel={() => {
          pagePointer.current = null
        }}
        onClick={(event) => {
          const start = pagePointer.current
          pagePointer.current = null
          if (
            thumbnail ||
            !pointCommentEnabled ||
            !start ||
            !renderPointComment ||
            window.getSelection()?.toString()
          )
            return
          if (
            (event.target as Element).closest(
              'button, a, [role="region"], [data-pdf-visual-toolbar]'
            )
          )
            return
          if (
            Math.hypot(event.clientX - start.x, event.clientY - start.y) >
            PDF_ANNOTATION_CLICK_MAX_MOVEMENT_PX
          )
            return
          const bounds = event.currentTarget.getBoundingClientRect()
          setDraftPoint([
            Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width)),
            Math.max(0, Math.min(1, (event.clientY - bounds.top) / bounds.height)),
          ])
        }}
        onPointerMove={
          thumbnail
            ? undefined
            : (event) => {
                const bounds = host.current?.getBoundingClientRect()
                if (!bounds || (event.target as HTMLElement).closest('[data-pdf-visual-toolbar]'))
                  return
                const x = (event.clientX - bounds.left) / bounds.width
                const y = (event.clientY - bounds.top) / bounds.height
                const selected = visualRegions.find(
                  (region) =>
                    region.quad[0] <= x &&
                    x <= region.quad[2] &&
                    region.quad[1] <= y &&
                    y <= region.quad[3]
                )
                setHoveredRegion(selected?.region_id ?? null)
              }
        }
        onPointerLeave={thumbnail ? undefined : () => setHoveredRegion(null)}
        style={
          {
            width: viewport.width,
            height: viewport.height,
            '--total-scale-factor': scale * page.userUnit,
          } as React.CSSProperties
        }
      >
        {renderable && (
          <canvas
            className="block"
            ref={(node) => {
              if (node) canvas.current = node
            }}
            style={{ width: viewport.width, height: viewport.height }}
          />
        )}
        {!thumbnail && (
          <div
            ref={textHost}
            onPointerDown={(event) => {
              annotationPointerDown.current = {
                markId: annotationAt(event.clientX, event.clientY)?.id ?? null,
                x: event.clientX,
                y: event.clientY,
              }
            }}
            onPointerCancel={() => {
              annotationPointerDown.current = null
            }}
            onClick={(event) => {
              if (pointCommentEnabled) return
              const pointerDown = annotationPointerDown.current
              annotationPointerDown.current = null
              if (window.getSelection()?.toString()) return
              const mark = annotationAt(event.clientX, event.clientY)
              if (
                mark &&
                pointerDown?.markId === mark.id &&
                Math.hypot(event.clientX - pointerDown.x, event.clientY - pointerDown.y) <=
                  PDF_ANNOTATION_CLICK_MAX_MOVEMENT_PX
              ) {
                annotationTriggers.current.get(mark.id)?.click()
              }
            }}
          />
        )}
        {!canvasReady && (
          <span className="vds-pdf-page-placeholder pointer-events-none absolute inset-0 grid place-items-center text-[length:var(--font-body-lv1)]">
            {error !== null
              ? t('pageRenderFailed', { detail: error })
              : t('page', { page: page.pageNumber })}
          </span>
        )}
        {!thumbnail && (
          <div className="pointer-events-none absolute inset-0 z-[var(--z-local-control)] overflow-visible">
            {visualRegions.map((region) => {
              const copying =
                region.kind === 'formula' && copyingVisualRegionId === region.region_id
              const formulaCopyUnavailable =
                region.kind === 'formula' && !visualRegionImageInputAvailable
              const visible =
                hoveredRegion === region.region_id || focusedRegion === region.region_id || copying
              if (!visible) return null
              const explainButton = (
                <IconButton
                  size="xs"
                  variant="secondary"
                  disabled={!visualRegionImageInputAvailable}
                  label={t('visualRegions.explain')}
                  icon={<Icon name="sparkle" size={12} />}
                  onClick={() => onVisualRegionExplain?.(region)}
                />
              )
              const copyButton = (
                <IconButton
                  size="xs"
                  variant="secondary"
                  disabled={region.kind === 'formula' && !visualRegionImageInputAvailable}
                  label={t(
                    region.kind === 'formula'
                      ? 'visualRegions.copyFormula'
                      : 'visualRegions.copyImage'
                  )}
                  loading={copying}
                  icon={<Icon name="copy" size={12} />}
                  onClick={() => onVisualRegionCopy?.(region)}
                />
              )
              return (
                <div
                  key={region.region_id}
                  data-pdf-visual-region={region.kind}
                  className="absolute border border-dashed border-[var(--border-strong)]"
                  style={{
                    left: `${region.quad[0] * 100}%`,
                    top: `${region.quad[1] * 100}%`,
                    width: `${(region.quad[2] - region.quad[0]) * 100}%`,
                    height: `${(region.quad[3] - region.quad[1]) * 100}%`,
                  }}
                >
                  <div
                    data-pdf-visual-toolbar
                    className="pointer-events-auto absolute bottom-0 right-0 flex translate-y-full gap-[var(--space-1)] rounded-[var(--radius-3)] border border-[var(--border-default)] bg-[var(--bg-white-default)] p-[var(--space-1)] shadow-[var(--shadow-raised)]"
                    onFocusCapture={() => setFocusedRegion(region.region_id)}
                    onBlurCapture={(event) => {
                      if (!event.currentTarget.contains(event.relatedTarget as Node | null))
                        setFocusedRegion(null)
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Escape') {
                        setFocusedRegion(null)
                        setHoveredRegion(null)
                        ;(event.currentTarget.querySelector(':focus') as HTMLElement | null)?.blur()
                      }
                    }}
                    onPointerDown={(event) => event.stopPropagation()}
                  >
                    {visualRegionImageInputAvailable ? (
                      explainButton
                    ) : (
                      <Tooltip portalled content={t('reading.figureUnavailable')} side="bottom">
                        <span className="inline-flex">{explainButton}</span>
                      </Tooltip>
                    )}
                    {formulaCopyUnavailable ? (
                      <Tooltip portalled content={t('reading.figureUnavailable')} side="bottom">
                        <span className="inline-flex">{copyButton}</span>
                      </Tooltip>
                    ) : (
                      copyButton
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        )}
        {thumbnail && (
          <div
            aria-hidden
            data-pdf-thumbnail-marks
            className="pointer-events-none absolute inset-0 overflow-hidden"
          >
            {visibleAnnotations.flatMap(({ mark, quads }) =>
              quads.map((quad, index) => (
                <span
                  key={`${mark.id}-${index}`}
                  data-thumbnail-mark={mark.id}
                  data-thumbnail-style={mark.style}
                  className={`absolute ${mark.style === 'highlight' ? PDF_HIGHLIGHT_VISUAL_CLASS : pdfMarkVisualClass(mark.style)}`}
                  style={
                    {
                      left: `${quad[0] * 100}%`,
                      top: `${quad[1] * 100}%`,
                      width: `${(quad[2] - quad[0]) * 100}%`,
                      height: `${(quad[3] - quad[1]) * 100}%`,
                      '--pdf-mark-color': PDF_MARK_COLORS[mark.color],
                      '--pdf-mark-opacity':
                        mark.style === 'highlight' ? PDF_HIGHLIGHT_OPACITY : PDF_UNDERLINE_OPACITY,
                      '--pdf-mark-thickness': `${PDF_UNDERLINE_THICKNESS * scale}px`,
                    } as React.CSSProperties
                  }
                >
                  {mark.style === 'strikethrough' ? (
                    <span
                      className="absolute left-0 top-1/2 w-full border-t-[length:var(--pdf-strikethrough-thickness)] border-t-[var(--pdf-mark-color)] opacity-[var(--pdf-mark-opacity)]"
                      style={
                        {
                          '--pdf-strikethrough-thickness': `${PDF_STRIKETHROUGH_THICKNESS * scale}px`,
                        } as React.CSSProperties
                      }
                    />
                  ) : null}
                  {commentsByMark.has(mark.id) && index === quads.length - 1 ? (
                    <span
                      data-thumbnail-comment
                      className="absolute right-0 top-0 size-[var(--space-2)] rounded-full bg-[var(--brand-bg-default)]"
                    />
                  ) : null}
                </span>
              ))
            )}
            {pointMarks.map((mark) => (
              <span
                key={mark.id}
                data-thumbnail-comment
                data-thumbnail-mark={mark.id}
                className="absolute size-[var(--space-2)] -translate-x-1/2 -translate-y-1/2 rounded-full bg-[var(--brand-bg-default)]"
                style={{ left: `${mark.point[0] * 100}%`, top: `${mark.point[1] * 100}%` }}
              />
            ))}
          </div>
        )}
        {!thumbnail && (
          <div
            data-pdf-highlight-layer
            className="pointer-events-none absolute inset-0 z-[var(--z-local-control)] overflow-hidden mix-blend-darken"
          >
            {focus?.kind === 'link' && linkTarget ? (
              <span
                data-internal-link-target
                data-matched-text={linkTarget.matched}
                className={`${linkTarget.matched ? 'absolute' : 'absolute size-[var(--space-3)] -translate-x-1/2 -translate-y-1/2'} rounded-[var(--radius-2)] bg-[var(--pdf-citation-highlight)] opacity-[var(--pdf-highlight-opacity)] outline outline-2 outline-[var(--notice-border-default)]`}
                style={
                  {
                    left: `${linkTarget.quad[0] * 100}%`,
                    top: `${linkTarget.quad[1] * 100}%`,
                    width: linkTarget.matched
                      ? `${(linkTarget.quad[2] - linkTarget.quad[0]) * 100}%`
                      : undefined,
                    height: linkTarget.matched
                      ? `${(linkTarget.quad[3] - linkTarget.quad[1]) * 100}%`
                      : undefined,
                    '--pdf-highlight-opacity': PDF_HIGHLIGHT_OPACITY,
                  } as React.CSSProperties
                }
              />
            ) : null}
            {selectionQuads.map((quad, index) => (
              <span
                key={`selection-${index}`}
                data-pdf-selection-highlight
                className="absolute bg-[var(--notice-bg-default)] opacity-[var(--pdf-highlight-opacity)]"
                style={
                  {
                    left: `${quad[0] * 100}%`,
                    top: `${quad[1] * 100}%`,
                    width: `${(quad[2] - quad[0]) * 100}%`,
                    height: `${(quad[3] - quad[1]) * 100}%`,
                    '--pdf-highlight-opacity': PDF_HIGHLIGHT_OPACITY,
                  } as React.CSSProperties
                }
              />
            ))}
            {readingMatches.map((quad, index) => (
              <span
                key={`reading-${index}`}
                data-reading-highlight
                className="absolute bg-[var(--brand-light-bg-default)]"
                style={
                  {
                    left: `${quad[0] * 100}%`,
                    top: `${quad[1] * 100}%`,
                    width: `${(quad[2] - quad[0]) * 100}%`,
                    height: `${(quad[3] - quad[1]) * 100}%`,
                  } as React.CSSProperties
                }
              />
            ))}
            {citationQuads.map((quad, index) => (
              <span
                key={`citation-${index}`}
                data-citation-highlight
                className="absolute bg-[var(--pdf-citation-highlight)] opacity-[var(--pdf-highlight-opacity)]"
                style={
                  {
                    left: `${quad[0] * 100}%`,
                    top: `${quad[1] * 100}%`,
                    width: `${(quad[2] - quad[0]) * 100}%`,
                    height: `${(quad[3] - quad[1]) * 100}%`,
                    '--pdf-highlight-opacity': PDF_HIGHLIGHT_OPACITY,
                  } as React.CSSProperties
                }
              />
            ))}
            {passageMatches.map(({ bounds, locator, lineStart, lineEnd }, index) =>
              bounds ? (
                <span
                  key={index}
                  data-testid="pdf-passage-outline"
                  data-pdf-passage-locator={locator}
                  data-pdf-line-start={lineStart}
                  data-pdf-line-end={lineEnd}
                  className="pointer-events-none absolute border-[length:var(--border-width-2)] border-dashed border-[var(--notice-border-default)] opacity-0"
                  style={{
                    left: `${bounds.left * 100}%`,
                    top: `${bounds.top * 100}%`,
                    width: `${(bounds.right - bounds.left) * 100}%`,
                    height: `${(bounds.bottom - bounds.top) * 100}%`,
                  }}
                />
              ) : null
            )}
            {searchMarks.map((mark) => (
              <span
                key={mark.key}
                data-current-search={mark.currentSearch}
                className={`absolute${mark.currentSearch ? ' outline-2 outline-[var(--warning-text-primary)]' : ''}`}
                style={{
                  left: `${mark.quad[0] * 100}%`,
                  top: `${mark.quad[1] * 100}%`,
                  width: `${(mark.quad[2] - mark.quad[0]) * 100}%`,
                  height: `${(mark.quad[3] - mark.quad[1]) * 100}%`,
                  opacity: mark.opacity,
                  background: mark.color,
                }}
              />
            ))}
            {visibleAnnotations.flatMap(({ mark: annotation, quads }) =>
              annotation.style === 'highlight'
                ? quads.map((quad, index) => (
                    <span
                      key={`highlight-${annotation.id}-${index}`}
                      data-pdf-annotation-highlight
                      className={PDF_HIGHLIGHT_VISUAL_CLASS}
                      style={
                        {
                          left: `${quad[0] * 100}%`,
                          top: `${quad[1] * 100}%`,
                          width: `${(quad[2] - quad[0]) * 100}%`,
                          height: `${(quad[3] - quad[1]) * 100}%`,
                          '--pdf-mark-color': PDF_MARK_COLORS[annotation.color],
                          '--pdf-mark-opacity': PDF_HIGHLIGHT_OPACITY,
                        } as React.CSSProperties
                      }
                    />
                  ))
                : []
            )}
          </div>
        )}
        {!thumbnail && (
          <div className="vds-pdf-annotation-layer pointer-events-none absolute inset-0 z-[var(--z-local-control)] overflow-hidden">
            {links.map((link) => (
              <Button
                unstyled
                key={link.id}
                aria-label={t('internalLink', { label: link.label || t('internalLinkFallback') })}
                data-testid={`pdf-internal-link-${link.id}`}
                className="pointer-events-auto absolute cursor-pointer rounded-[var(--radius-1)] bg-transparent hover:outline hover:outline-1 hover:outline-[var(--brand-border-default)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--brand-border-default)]"
                onClick={() => void onInternalLink?.(link.destination)}
                style={{
                  left: `${link.rect[0] * 100}%`,
                  top: `${link.rect[1] * 100}%`,
                  width: `${(link.rect[2] - link.rect[0]) * 100}%`,
                  height: `${(link.rect[3] - link.rect[1]) * 100}%`,
                }}
              />
            ))}
            {externalLinks.map((link, index) => (
              <Button
                unstyled
                key={`${link.url}-${index}`}
                aria-label={t('openExternalLink', { url: link.url })}
                className="pointer-events-auto absolute cursor-pointer border-0 bg-transparent p-0 focus-visible:shadow-[var(--focus-brand)]"
                data-testid={`pdf-external-link-${page.pageNumber}-${index}`}
                onClick={(event) => {
                  event.preventDefault()
                  event.stopPropagation()
                  void window.scholarseed.openExternal(link.url)
                }}
                style={{ left: link.left, top: link.top, width: link.width, height: link.height }}
              />
            ))}
            {visibleAnnotations.flatMap(({ mark: annotation, quads }) =>
              quads.map((quad, index) => {
                const color = PDF_MARK_COLORS[annotation.color]
                const markVisual = pdfMarkVisualClass(annotation.style)
                return (
                  <Popover
                    key={`${annotation.id}-${index}`}
                    open={openAnnotation === annotation.id && index === 0}
                    dismissOnEscape={expandedAnnotationResultId !== annotation.id}
                    dismissOnOutsidePointerDown={expandedAnnotationResultId !== annotation.id}
                    onOpenChange={(open) => {
                      setOpenAnnotation(open ? annotation.id : null)
                      if (open) {
                        setOpenComment(null)
                        onAnnotationOpen?.(annotation)
                      }
                    }}
                  >
                    <PopoverTrigger asChild>
                      <Button
                        unstyled
                        ref={
                          index === 0
                            ? (button) => {
                                if (button) annotationTriggers.current.set(annotation.id, button)
                                else annotationTriggers.current.delete(annotation.id)
                              }
                            : undefined
                        }
                        aria-label={t('pdfAnnotation.location', {
                          page: annotation.page,
                          text: annotation.text,
                        })}
                        data-annotation-id={annotation.id}
                        data-annotation-focused={
                          openComment === annotation.id ||
                          (focus?.kind === 'annotation' && focus.id === annotation.id)
                        }
                        data-testid={`pdf-mark-${annotation.id}`}
                        className="pointer-events-none absolute cursor-pointer data-[annotation-focused=true]:outline data-[annotation-focused=true]:outline-[var(--brand-border-default)]"
                        onClick={
                          index === 0
                            ? undefined
                            : (event) => {
                                event.preventDefault()
                                annotationTriggers.current.get(annotation.id)?.click()
                              }
                        }
                        onMouseUp={(event) => event.stopPropagation()}
                        style={
                          {
                            left: `${quad[0] * 100}%`,
                            top: `${quad[1] * 100}%`,
                            width: `${(quad[2] - quad[0]) * 100}%`,
                            height: `${(quad[3] - quad[1]) * 100}%`,
                            '--pdf-mark-color': color,
                            '--pdf-mark-opacity':
                              annotation.style === 'highlight'
                                ? PDF_HIGHLIGHT_OPACITY
                                : PDF_UNDERLINE_OPACITY,
                            '--pdf-mark-thickness': `${PDF_UNDERLINE_THICKNESS * scale}px`,
                          } as React.CSSProperties
                        }
                      >
                        <span aria-hidden className={`absolute inset-0 ${markVisual}`} />
                        {annotation.style === 'strikethrough' ? (
                          <span
                            aria-hidden
                            className="absolute left-0 top-1/2 w-full border-t-[length:var(--pdf-strikethrough-thickness)] border-t-[var(--pdf-mark-color)] opacity-[var(--pdf-mark-opacity)]"
                            style={
                              {
                                '--pdf-strikethrough-thickness': `${PDF_STRIKETHROUGH_THICKNESS * scale}px`,
                              } as React.CSSProperties
                            }
                          />
                        ) : null}
                      </Button>
                    </PopoverTrigger>
                    {renderAnnotation ? (
                      <PopoverContent
                        className={`z-[var(--z-inline-flyout)] max-w-[var(--popover-available-width)]! gap-0 overflow-hidden rounded-[var(--radius-6)] border border-[var(--border-default)] p-0 ${expandedAnnotationResultId === annotation.id ? 'hidden' : ''}`}
                      >
                        {renderAnnotation(annotation, () => setOpenAnnotation(null))}
                      </PopoverContent>
                    ) : null}
                  </Popover>
                )
              })
            )}
          </div>
        )}
        {!thumbnail && !hideCommentPins ? (
          <div
            className="pointer-events-none absolute inset-0 z-[var(--z-local-control)] overflow-visible"
            data-pdf-comment-pins
          >
            {textCommentPins.map(({ mark }, index) => (
              <Popover
                key={mark.id}
                open={openComment === mark.id}
                onOpenChange={(open) => {
                  setOpenComment(open ? mark.id : null)
                  if (open) {
                    setOpenAnnotation(null)
                    onAnnotationOpen?.(mark)
                  }
                }}
              >
                <Tooltip
                  portalled
                  side="left"
                  content={commentsByMark.get(mark.id)?.join('\n\n') || undefined}
                  contentClassName="!whitespace-pre-wrap"
                  disabled={openComment === mark.id}
                  className="!absolute pointer-events-auto"
                  style={{ top: pins.textPins[index].y, left: pins.textPins[index].x }}
                >
                  <PopoverTrigger asChild>
                    <IconButton
                      label={t('pdfAnnotation.commentedLocation', {
                        page: mark.page,
                        text: mark.text,
                      })}
                      icon={<MessageSquareText size={16} />}
                      size="sm"
                      variant="secondary"
                      data-testid={`pdf-comment-pin-${mark.id}`}
                      title={undefined}
                      className="!border-0 !bg-[var(--other-overlay-2)] !text-[var(--icon-outline-default)]"
                      onMouseUp={(event) => event.stopPropagation()}
                    />
                  </PopoverTrigger>
                </Tooltip>
                <PopoverContent
                  side="right"
                  className="z-[var(--z-inline-flyout)] w-max! max-w-[var(--popover-available-width)]! gap-0 overflow-hidden rounded-[var(--radius-6)] border border-[var(--border-default)] p-0"
                >
                  {renderAnnotation?.(mark, () => setOpenComment(null), 'comment')}
                </PopoverContent>
              </Popover>
            ))}
            {pointMarks.map((mark, index) => (
              <Popover
                key={mark.id}
                open={openAnnotation === mark.id}
                onOpenChange={(open) => {
                  setOpenAnnotation(open ? mark.id : null)
                  if (open) {
                    setOpenComment(null)
                    onAnnotationOpen?.(mark)
                  }
                }}
              >
                <Tooltip
                  portalled
                  side="left"
                  content={commentsByMark.get(mark.id)?.join('\n\n') || undefined}
                  contentClassName="!whitespace-pre-wrap"
                  disabled={openAnnotation === mark.id}
                  className="!absolute pointer-events-auto"
                  style={{ left: pins.pointPins[index].x, top: pins.pointPins[index].y }}
                >
                  <PopoverTrigger asChild>
                    <IconButton
                      label={t('pdfAnnotation.pointLocation', { page: mark.page })}
                      icon={<MessageSquareText size={16} />}
                      size="sm"
                      variant="secondary"
                      data-annotation-id={mark.id}
                      data-annotation-focused={focus?.kind === 'annotation' && focus.id === mark.id}
                      data-testid={`pdf-point-comment-${mark.id}`}
                      title={undefined}
                      className="!border-0 !bg-[var(--other-overlay-2)] !text-[var(--icon-outline-default)] data-[annotation-focused=true]:outline data-[annotation-focused=true]:outline-[var(--brand-border-default)]"
                      style={
                        {
                          '--pdf-mark-color': PDF_MARK_COLORS[mark.color],
                        } as React.CSSProperties
                      }
                      onMouseUp={(event) => event.stopPropagation()}
                    />
                  </PopoverTrigger>
                </Tooltip>
                <PopoverContent
                  side="right"
                  className="z-[var(--z-inline-flyout)] w-max! max-w-[var(--popover-available-width)]! gap-0 overflow-hidden rounded-[var(--radius-6)] border border-[var(--border-default)] p-0"
                >
                  {renderAnnotation?.(mark, () => setOpenAnnotation(null), 'comment')}
                </PopoverContent>
              </Popover>
            ))}
            {draftPoint && renderPointComment ? (
              <Popover
                open
                onOpenChange={(open) => {
                  if (!open) setDraftPoint(null)
                }}
              >
                <PopoverTrigger asChild>
                  <IconButton
                    label={t('addComment')}
                    icon={<MessageSquareText size={16} />}
                    size="sm"
                    variant="secondary"
                    className="pointer-events-auto absolute !border-0 !bg-[var(--other-overlay-2)] !text-[var(--icon-outline-default)]"
                    style={{
                      left: pins.pointPins[pointMarks.length].x,
                      top: pins.pointPins[pointMarks.length].y,
                    }}
                  />
                </PopoverTrigger>
                <PopoverContent className="z-[var(--z-inline-flyout)] w-max! max-w-[var(--popover-available-width)]! gap-0 overflow-hidden rounded-[var(--radius-6)] border border-[var(--border-default)] p-0">
                  {renderPointComment(draftPoint, () => setDraftPoint(null))}
                </PopoverContent>
              </Popover>
            ) : null}
          </div>
        ) : null}
      </div>
    </PdfPageFrame>
  )
}

export function PdfPageSlot({
  estimatedSize,
  initialPage,
  loadPage,
  pageNumber,
  ...pageProps
}: Omit<PdfPageProps, 'page'> & {
  estimatedSize: Size
  initialPage?: PDFPageProxy
  loadPage: (pageNumber: number) => Promise<PDFPageProxy | null>
  pageNumber: number
}): React.JSX.Element {
  const { t } = useTranslation('pdf')
  const host = useRef<HTMLDivElement>(null)
  const [near, setNear] = useState(Boolean(initialPage))
  const [page, setPage] = useState<PDFPageProxy | null>(initialPage ?? null)
  const focused = Boolean(pageProps.focus)

  useEffect(() => {
    setPage(initialPage ?? null)
    setNear(Boolean(initialPage))
  }, [initialPage, loadPage])

  useEffect(() => {
    const target = host.current
    if (!target || page) return
    const observer = new IntersectionObserver(
      (entries) => setNear(latestIntersection(entries)?.isIntersecting ?? false),
      { rootMargin: NEAR_PAGE_MARGIN }
    )
    observer.observe(target)
    return () => observer.disconnect()
  }, [page])

  useEffect(() => {
    if ((!near && !focused) || page) return
    let active = true
    void loadPage(pageNumber).then((loaded) => {
      if (active && loaded) setPage(loaded)
    })
    return () => {
      active = false
    }
  }, [focused, loadPage, near, page, pageNumber])

  if (page) return <PdfPage {...pageProps} page={page} />

  const width = estimatedSize.width * pageProps.scale
  const height = estimatedSize.height * pageProps.scale
  return (
    <PdfPageFrame size={{ width, height }} thumbnail={pageProps.thumbnail}>
      <div
        ref={host}
        className={
          pageProps.thumbnail
            ? 'vds-pdf-thumbnail-page relative overflow-hidden bg-white'
            : 'vds-pdf-page relative m-0! flex-shrink-0 bg-white text-[var(--static-black)] leading-none shadow-[var(--shadow-2-center)]'
        }
        data-canvas-rendered="false"
        data-page={pageNumber}
        data-rendered="false"
        data-testid={pageProps.thumbnail ? undefined : `pdf-page-${pageNumber}`}
        data-text-rendered="false"
        style={
          {
            width,
            height,
            '--total-scale-factor': pageProps.scale,
          } as React.CSSProperties
        }
      >
        <span className="vds-pdf-page-placeholder pointer-events-none absolute inset-0 grid place-items-center text-[length:var(--font-body-lv1)]">
          {t('page', { page: pageNumber })}
        </span>
      </div>
    </PdfPageFrame>
  )
}
