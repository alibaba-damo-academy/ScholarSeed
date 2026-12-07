import assert from 'node:assert/strict'
import path from 'node:path'
import test, { after } from 'node:test'
import { fileURLToPath } from 'node:url'

import { chromium, expect, type Browser } from '@playwright/test'
import react from '@vitejs/plugin-react'
import { transformWithEsbuild, type Plugin } from 'vite'
import { renderServers } from '../../../../../../tests/helpers/render.ts'
import { PDF_UNDERLINE_THICKNESS } from '../../pdf/records.ts'

const servers = renderServers({ after })

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..')
const PROBE_PATH = '/__pdf_page_probe'
const VIRTUAL_PREFIX = '\0pdf-page-probe:'
const VIRTUAL_SUFFIX = '.tsx'
const ENTRY = 'pdf-page-probe-entry'
const PAGE_SUFFIX = '/features/workbench/pdf/Page.tsx'
const INTERACTION_TIMEOUT_MS = 10000
const modules: Record<string, string> = {
  'pdfjs-dist/legacy/web/pdf_viewer.mjs': `
    window.textLayers = []
    export class TextLayerBuilder {
      constructor(options) {
        this.options = options
        this.div = document.createElement('div')
        this.div.className = 'textLayer'
        this.cancelled = false
        window.textLayers.push(this)
      }
      render() {
        this.connectedDuringRender = this.div.isConnected
        return new Promise((resolve, reject) => {
          this.complete = () => {
            const span = document.createElement('span')
            span.textContent = 'selectable text'
            this.div.append(span)
            this.options.onAppend?.(this.div)
            resolve()
          }
          this.fail = () => reject(new Error('text render failed'))
        })
      }
      cancel() { this.cancelled = true; this.div.replaceChildren() }
    }
  `,
  'react-i18next': 'export const useTranslation = () => ({ t: key => key })',
  '../../../icons': 'export const Icon = () => null',
  '../../../components/ui': `
    export const Button = () => null
    export const IconButton = () => null
    export const Popover = () => null
    export const PopoverContent = () => null
    export const PopoverTrigger = () => null
    export const Tooltip = () => null
  `,
  [ENTRY]: `
    import React, { useState } from 'react'
    import { createRoot } from 'react-dom/client'
    import { PdfPage, PdfPageSlot, revealPdfPassages } from '/features/workbench/pdf/Page.tsx'
    import { selectionRectangles } from '/features/workbench/pdf/geometry.ts'
    import '/features/workbench/pdf/pdf.css'
    const pdfPage = {
      pageNumber: 1, userUnit: 1,
      getViewport: ({ scale }) => ({ width: 200 * scale, height: 300 * scale }),
      render: () => ({ promise: Promise.resolve(), cancel() {} }),
      getAnnotations: async () => [], cleanup() {},
      getOperatorList: async () => ({ fnArray: [], argsArray: [] })
    }
    window.textPageLanguages = []
    const fonts = {
      prepare: async () => ({ lang: window.pdfLanguage ?? null, items: [], styles: {} }),
      textPage: (page, language) => {
        window.textPageLanguages.push(language)
        return page
      }
    }
    const loadPage = async pageNumber => {
      window.loadedPages.push(pageNumber)
      return { ...pdfPage, pageNumber }
    }
    window.loadedPages = []
    window.revealPdfPassages = revealPdfPassages
    window.measurePdfSelectionRectangles = () => {
      const layer = document.createElement('div')
      layer.className = 'textLayer'
      layer.style.cssText = 'position:absolute;left:0;top:0;font:20px monospace;white-space:pre;'
      const text = document.createTextNode('abcdef')
      layer.append(text)
      document.body.append(layer)
      const range = document.createRange()
      range.setStart(text, 1)
      range.setEnd(text, 4)
      const rectangles = selectionRectangles(range, layer).map(rect => ({
        left: rect.left,
        right: rect.right,
        width: rect.right - rect.left
      }))
      const full = layer.getBoundingClientRect()
      layer.remove()
      return { rectangles, fullWidth: full.width }
    }
    function Fixture() {
      const [scale, setScale] = useState(1)
      const [visible, setVisible] = useState(true)
      const [focus, setFocus] = useState(undefined)
      const [quads, setQuads] = useState([])
      const [marks, setMarks] = useState([
        { id: 'highlight', style: 'highlight', color: 'yellow', quads: [[0.1, 0.2, 0.4, 0.3]], created_at: 1 },
        { id: 'underline', style: 'underline', color: 'blue', quads: [[0.2, 0.4, 0.5, 0.5]], created_at: 2 },
        { id: 'strike', style: 'strikethrough', color: 'red', quads: [[0.3, 0.6, 0.6, 0.7]], created_at: 3 }
      ])
      window.setThumbnailMarks = setMarks
      window.setPdfScale = setScale
      window.setPdfVisible = setVisible
      window.focusPdfCitation = quads => {
        setQuads(quads)
        setFocus(previous => ({ kind: 'citation', page: 5, sequence: (previous?.sequence ?? 0) + 1 }))
      }
      window.focusPdfPassages = segments => setFocus(previous => ({
        kind: 'passage', page: 1, segments, sequence: (previous?.sequence ?? 0) + 1,
        onLocate: () => {}
      }))
      if (location.search === '?passages') return <PdfPage page={pdfPage} fonts={fonts} scale={scale} focus={focus} />
      if (location.search === '?thumbnail') return <PdfPage page={pdfPage} fonts={fonts} scale={scale} annotations={marks} comments={[{mark_id:'underline',body:'Comment'}]} thumbnail />
      if (location.search) return <div className="vds-pdf-pages" style={{ height: 200, overflow: 'auto' }}>
        <div style={{ height: 3000 }} />
        <PdfPageSlot estimatedSize={{ width: 200, height: 300 }} loadPage={loadPage}
          pageNumber={5} fonts={fonts} scale={scale} focus={focus} citationQuads={quads} />
      </div>
      return visible ? <PdfPage page={pdfPage} fonts={fonts} scale={scale} /> : null
    }
    createRoot(document.getElementById('root')).render(<Fixture />)
  `,
}
const MODULE_KEYS = Object.keys(modules)

test('distant PDF passages reveal the first evidence instead of the space between pages', async () => {
  const server = await servers.create({
    configFile: false,
    root: ROOT_DIR,
    plugins: [probePlugin(), react()],
    cacheKey: 'pdf-passage-position',
    server: { host: '127.0.0.1', port: 0 },
  })
  let browser: Browser | undefined
  try {
    await server.listen()
    browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL })
    const page = await browser.newPage()
    await page.goto(new URL(`${PROBE_PATH}?thumbnail`, server.resolvedUrls!.local[0]).href)
    const result = await page.evaluate(() => {
      document.documentElement.style.setProperty('--selection-reveal-duration', '2000ms')
      const viewport = document.createElement('div')
      viewport.style.cssText = 'position:relative;height:300px;width:400px;overflow:auto'
      const content = document.createElement('div')
      content.style.cssText = 'position:relative;height:5000px'
      const outlines = [100, 4000].map((top) => {
        const outline = document.createElement('span')
        outline.style.cssText = `position:absolute;left:20px;top:${top}px;width:200px;height:30px`
        content.append(outline)
        return outline
      })
      viewport.append(content)
      document.body.append(viewport)
      Reflect.get(window, 'revealPdfPassages')(
        viewport,
        outlines.map((outline) => ({
          page: content,
          outline,
          outlines: [outline],
        })),
        () => {}
      )
      return {
        top: viewport.scrollTop,
        animations: outlines.map((outline) => outline.getAnimations().length),
      }
    })
    assert.ok(result.top < 100, `first evidence must stay visible, scrollTop=${result.top}`)
    assert.deepEqual(result.animations, [1, 1])
  } finally {
    await browser?.close()
    await server.close()
  }
})

test('separate same-page PDF evidence draws separate native line outlines', async () => {
  const server = await servers.create({
    configFile: false,
    root: ROOT_DIR,
    plugins: [probePlugin(), react()],
    cacheKey: 'pdf-passage-fragments',
    server: { host: '127.0.0.1', port: 0 },
  })
  let browser: Browser | undefined
  try {
    await server.listen()
    browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL })
    const page = await browser.newPage()
    await page.goto(new URL(`${PROBE_PATH}?passages`, server.resolvedUrls!.local[0]).href)
    await page.waitForFunction(() => Reflect.get(window, 'textLayers')?.[0]?.complete)
    await page.evaluate(() => Reflect.get(window, 'textLayers')[0].complete())
    await page.evaluate(() =>
      Reflect.get(
        window,
        'focusPdfPassages'
      )([
        {
          page: 1,
          text: 'first evidence',
          line_start: 2,
          line_end: 3,
          quads: [[0.1, 0.2, 0.7, 0.3]],
        },
        {
          page: 1,
          text: 'second evidence',
          line_start: 12,
          line_end: 13,
          quads: [[0.1, 0.7, 0.7, 0.8]],
        },
      ])
    )
    const outlines = page.getByTestId('pdf-passage-outline')
    await expect(outlines).toHaveCount(2)
    assert.deepEqual(
      await outlines.evaluateAll((nodes) =>
        nodes.map((node) => node.getAttribute('data-pdf-line-start'))
      ),
      ['2', '12']
    )
    assert.ok(
      (
        await outlines.evaluateAll((nodes) =>
          nodes.map((node) => Number.parseFloat((node as HTMLElement).style.height))
        )
      ).every((height) => Math.abs(height - 10) < 0.001)
    )
  } finally {
    await browser?.close()
    await server.close()
  }
})

test('PDF thumbnails project annotations without interactive controls and refresh after deletion', async () => {
  const server = await servers.create({
    configFile: false,
    root: ROOT_DIR,
    plugins: [probePlugin(), react()],
    cacheKey: 'pdf-thumbnail',
    server: { host: '127.0.0.1', port: 0 },
  })
  let browser: Browser | undefined
  try {
    await server.listen()
    browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL })
    const page = await browser.newPage()
    await page.goto(new URL(`${PROBE_PATH}?thumbnail`, server.resolvedUrls!.local[0]).href)
    const layer = page.locator('[data-pdf-thumbnail-marks]')
    await expect(layer.locator('[data-thumbnail-mark]')).toHaveCount(3)
    await expect(layer.locator('[data-thumbnail-comment]')).toHaveCount(1)
    await expect(layer.locator('button, input, [tabindex]')).toHaveCount(0)
    await expect(page.locator('.textLayer')).toHaveCount(0)
    const highlight = layer.locator('[data-thumbnail-style="highlight"]')
    const geometry = await highlight.evaluate((element) => ({
      left: (element as HTMLElement).style.left,
      top: (element as HTMLElement).style.top,
      width: (element as HTMLElement).style.width,
      height: (element as HTMLElement).style.height,
    }))
    assert.deepEqual(geometry, { left: '10%', top: '20%', width: '30%', height: '10%' })
    await page.evaluate(() => Reflect.get(window, 'setPdfScale')(0.5))
    await expect(layer.locator('[data-thumbnail-style="underline"]')).toHaveCSS(
      '--pdf-mark-thickness',
      `${PDF_UNDERLINE_THICKNESS * 0.5}px`
    )
    await page.evaluate(() => Reflect.get(window, 'setThumbnailMarks')([]))
    await expect(layer.locator('[data-thumbnail-mark]')).toHaveCount(0)
    await expect(layer.locator('[data-thumbnail-comment]')).toHaveCount(0)
  } finally {
    await browser?.close()
    await server.close()
  }
})

function moduleId(key: string): string {
  return VIRTUAL_PREFIX + MODULE_KEYS.indexOf(key) + VIRTUAL_SUFFIX
}

function probePlugin(): Plugin {
  return {
    name: 'pdf-page-lifecycle-probe',
    enforce: 'pre',
    resolveId(id, importer) {
      if (id.startsWith(VIRTUAL_PREFIX)) return id
      if (id === ENTRY || (importer?.includes(PAGE_SUFFIX) && id in modules)) return moduleId(id)
    },
    load(id) {
      if (id.startsWith(VIRTUAL_PREFIX))
        return modules[MODULE_KEYS[Number(id.slice(VIRTUAL_PREFIX.length, -VIRTUAL_SUFFIX.length))]]
    },
    transform(code, id) {
      if (id.startsWith(VIRTUAL_PREFIX))
        return transformWithEsbuild(code, 'pdf-page-probe.tsx', {
          loader: 'tsx',
          jsx: 'automatic',
          tsconfigRaw: {},
        })
    },
    configureServer(server) {
      server.middlewares.use(PROBE_PATH, (_request, response, next) => {
        server
          .transformIndexHtml(
            PROBE_PATH,
            `<!doctype html><html lang="zh-CN"><body style="font-weight:500;font-style:italic"><div id="root"></div><script type="module" src="/@id/__x00__pdf-page-probe:${MODULE_KEYS.indexOf(ENTRY)}${VIRTUAL_SUFFIX}"></script></body></html>`
          )
          .then((html) => {
            response.setHeader('Content-Type', 'text/html')
            response.end(html)
          })
          .catch(next)
      })
    },
  }
}

test('PDF selection rectangles measure selected glyphs instead of whole text nodes', async () => {
  const server = await servers.create({
    configFile: false,
    root: ROOT_DIR,
    plugins: [probePlugin(), react()],
    cacheKey: 'pdf-selection',
    server: { host: '127.0.0.1', port: 0 },
  })
  let browser: Browser | undefined
  try {
    await server.listen()
    browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL })
    const page = await browser.newPage()
    page.setDefaultTimeout(INTERACTION_TIMEOUT_MS)
    await page.goto(new URL(PROBE_PATH, server.resolvedUrls!.local[0]).href)
    const measured = await page.evaluate(() =>
      Reflect.get(window, 'measurePdfSelectionRectangles')()
    )
    assert.equal(measured.rectangles.length, 3)
    assert.ok(measured.rectangles.every((rect: { width: number }) => rect.width > 0))
    assert.ok(
      measured.rectangles.reduce(
        (total: number, rect: { width: number }) => total + rect.width,
        0
      ) < measured.fullWidth
    )
  } finally {
    await browser?.close()
    await server.close()
  }
})

test('PDF text layer matches canvas language and normal font metrics', async () => {
  const server = await servers.create({
    configFile: false,
    root: ROOT_DIR,
    plugins: [probePlugin(), react()],
    cacheKey: 'pdf-metrics',
    server: { host: '127.0.0.1', port: 0 },
  })
  let browser: Browser | undefined
  try {
    await server.listen()
    browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL })
    for (const documentLanguage of [null, 'fr-FR']) {
      const page = await browser.newPage()
      page.setDefaultTimeout(INTERACTION_TIMEOUT_MS)
      if (documentLanguage)
        await page.addInitScript((language) => {
          Reflect.set(window, 'pdfLanguage', language)
        }, documentLanguage)
      await page.goto(new URL(PROBE_PATH, server.resolvedUrls!.local[0]).href)
      await page.waitForFunction(() => Reflect.get(window, 'textLayers')?.[0]?.complete)
      await page.evaluate(() => Reflect.get(window, 'textLayers')[0].complete())
      const metrics = await page.locator('.vds-pdf-page .textLayer').evaluate((layer) => {
        const span = layer.querySelector('span')!
        const style = getComputedStyle(span)
        return {
          language: layer.getAttribute('lang'),
          weight: style.fontWeight,
          fontStyle: style.fontStyle,
        }
      })
      const language = documentLanguage ?? 'zh-CN'
      assert.deepEqual(metrics, { language, weight: '400', fontStyle: 'normal' })
      assert.deepEqual(await page.evaluate(() => Reflect.get(window, 'textPageLanguages')), [
        language,
      ])
      await page.close()
    }
  } finally {
    await browser?.close()
    await server.close()
  }
})

test('PDF text layers build detached and only the current completed render becomes selectable', async () => {
  const server = await servers.create({
    configFile: false,
    root: ROOT_DIR,
    plugins: [probePlugin(), react()],
    cacheKey: 'pdf-page',
    server: { host: '127.0.0.1', port: 0 },
  })
  let browser: Browser | undefined
  try {
    await server.listen()
    browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL })
    const page = await browser.newPage()
    page.setDefaultTimeout(INTERACTION_TIMEOUT_MS)
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.goto(new URL(PROBE_PATH, server.resolvedUrls!.local[0]).href)
    const target = page.getByTestId('pdf-page-1')
    await page.waitForFunction(() => Reflect.get(window, 'textLayers')?.[0]?.complete)
    assert.equal(
      await page.evaluate(() => Reflect.get(window, 'textLayers')[0].connectedDuringRender),
      false
    )
    await expect(target.locator('.textLayer')).toHaveCount(0)
    await expect(target).toHaveAttribute('data-text-rendered', 'false')
    await page.evaluate(() => Reflect.get(window, 'textLayers')[0].complete())
    await expect(target.locator('.textLayer')).toHaveText('selectable text')
    await expect(target).toHaveAttribute('data-text-rendered', 'true')

    await page.evaluate(() => Reflect.get(window, 'setPdfScale')(2))
    await page.waitForFunction(() => Reflect.get(window, 'textLayers')?.[1]?.complete)
    await page.evaluate(() => Reflect.get(window, 'setPdfScale')(3))
    await page.waitForFunction(() => Reflect.get(window, 'textLayers')[1].cancelled)
    await page.evaluate(() => Reflect.get(window, 'textLayers')[1].complete())
    await page.waitForFunction(() => Reflect.get(window, 'textLayers')?.[2]?.complete)
    await expect(target.locator('.textLayer')).toHaveCount(0)
    await expect(target).toHaveAttribute('data-text-rendered', 'false')
    await page.evaluate(() => Reflect.get(window, 'textLayers')[2].complete())
    await expect(target.locator('.textLayer')).toHaveCount(1)
    await expect(target).toHaveAttribute('data-text-rendered', 'true')

    await page.evaluate(() => Reflect.get(window, 'setPdfScale')(4))
    await page.waitForFunction(() => Reflect.get(window, 'textLayers')?.[3]?.complete)
    await page.evaluate(() => Reflect.get(window, 'setPdfVisible')(false))
    await expect(target).toHaveCount(0)
    await page.evaluate(() => Reflect.get(window, 'textLayers')[3].complete())
    assert.equal(
      await page.evaluate(() => Reflect.get(window, 'textLayers')[3].div.isConnected),
      false
    )
    assert.equal(
      await page.evaluate(() => Reflect.get(window, 'textLayers')[3].options.abortSignal.aborted),
      true
    )
    await page.evaluate(() => Reflect.get(window, 'setPdfVisible')(true))
    await page.waitForFunction(() => Reflect.get(window, 'textLayers')?.[4]?.complete)
    await page.evaluate(() => Reflect.get(window, 'textLayers')[4].fail())
    await expect(target).toHaveAttribute('data-canvas-rendered', 'true')
    await expect(target).toHaveAttribute('data-text-rendered', 'false')
    await expect(target.locator('.textLayer')).toHaveCount(0)
    assert.deepEqual(errors, [])
  } finally {
    await browser?.close()
    await server.close()
  }
})

test('citation focus loads an offscreen page and navigates exact and page-only targets', async () => {
  const server = await servers.create({
    configFile: false,
    root: ROOT_DIR,
    plugins: [probePlugin(), react()],
    cacheKey: 'pdf-focus',
    server: { host: '127.0.0.1', port: 0 },
  })
  let browser: Browser | undefined
  try {
    await server.listen()
    browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL })
    const page = await browser.newPage()
    page.setDefaultTimeout(INTERACTION_TIMEOUT_MS)
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    for (const quads of [[[0.1, 0.55, 0.8, 0.65]], []]) {
      await page.goto(new URL(`${PROBE_PATH}?slot`, server.resolvedUrls!.local[0]).href)
      const target = page.getByTestId('pdf-page-5')
      await expect(target).toHaveAttribute('data-rendered', 'false')
      assert.deepEqual(await page.evaluate(() => Reflect.get(window, 'loadedPages')), [])
      await page.evaluate(() => {
        const viewport = document.querySelector<HTMLElement>('.vds-pdf-pages')!
        const scrollBy = viewport.scrollBy.bind(viewport)
        const calls: { behavior?: ScrollBehavior; top?: number; start: number }[] = []
        Reflect.set(window, 'citationScrollCalls', calls)
        viewport.scrollBy = (options?: ScrollToOptions | number, vertical?: number) => {
          if (typeof options === 'number') {
            scrollBy(options, vertical ?? 0)
          } else {
            calls.push({
              behavior: options?.behavior,
              top: options?.top,
              start: viewport.scrollTop,
            })
            scrollBy(options)
          }
        }
      })
      await page.evaluate((quads) => Reflect.get(window, 'focusPdfCitation')(quads), quads)
      await page.waitForFunction(() => Reflect.get(window, 'loadedPages').includes(5))
      await expect(target).toBeInViewport()
      await expect(target.locator('[data-citation-highlight]')).toHaveCount(quads.length)
      if (quads.length) {
        const calls = await page.evaluate(() => Reflect.get(window, 'citationScrollCalls'))
        assert.deepEqual(
          calls.map(({ behavior }: ScrollToOptions) => behavior),
          ['instant', 'smooth']
        )
        assert.equal(calls[1].start, calls[0].start + calls[0].top)
        assert.ok(calls[1].top > 0 && calls[1].top < 300)
        await expect(target.locator('[data-citation-highlight]')).toBeInViewport()
      }
      await page.waitForFunction(() => Reflect.get(window, 'textLayers')?.[0]?.complete)
      await page.evaluate(() => Reflect.get(window, 'textLayers')[0].complete())
      await expect(target).toHaveAttribute('data-text-rendered', 'true')
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await page.evaluate(() => {
        document.querySelector('.vds-pdf-pages')!.scrollTop = 0
        Reflect.get(window, 'citationScrollCalls').length = 0
      })
      await expect(target).not.toBeInViewport()
      await page.evaluate((quads) => Reflect.get(window, 'focusPdfCitation')(quads), quads)
      await expect(target).toBeInViewport()
      if (quads.length) {
        const calls = await page.evaluate(() => Reflect.get(window, 'citationScrollCalls'))
        assert.deepEqual(
          calls.map(({ behavior }: ScrollToOptions) => behavior),
          ['instant', 'instant']
        )
        await expect(target.locator('[data-citation-highlight]')).toBeInViewport()
      }
      assert.deepEqual(await page.evaluate(() => Reflect.get(window, 'loadedPages')), [5])
    }
    assert.deepEqual(errors, [])
  } finally {
    await browser?.close()
    await server.close()
  }
})
