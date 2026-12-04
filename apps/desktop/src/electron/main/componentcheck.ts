import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { app, BrowserWindow, session, type NativeImage, type WebContents } from 'electron'
import { PLUGIN_FRAME_PHASES, PLUGIN_MESSAGE_CHANNEL, type PluginSnapshot } from '../../common/contracts/plugins'
import { createPluginHost } from './plugins'

export const COMPONENT_CHECK_ARGUMENT = '--component-check'
const DEFAULT_WIDTH = 900
const DEFAULT_HEIGHT = 720
const MAX_WIDTH = 4096
const TIMEOUT_MS = 10_000
const MAX_CHECKS = 16
const PAINT_SAMPLE_STEP = 128
const CHECK_PARTITION = 'component-check'
const HOST_PAGE =
  'data:text/html,<meta charset=utf-8><style>body{margin:0}iframe{display:block;border:0;width:100vw;height:100vh}</style>'

interface Alignment {
  name: string
  selectors: string[]
  tolerance: number
}

interface Job {
  component: string
  snapshot: PluginSnapshot
  data: unknown
  readySelector: string
  checks: Alignment[]
  viewport?: { width: number }
}

// These globals are resolved in the isolated browser when the two functions are serialized.
interface FrameMessage {
  source: unknown
  data: { channel?: string; lease?: string; requestId?: string; phase?: string } | null
}
interface CheckElement {
  readonly localName: string
  getBoundingClientRect(): { x: number; width: number; height: number }
  checkVisibility(options: { opacityProperty: boolean; visibilityProperty: boolean }): boolean
}
interface CheckFrame {
  sandbox: { add(value: string): void }
  src: string
  contentWindow: { postMessage(value: unknown, origin: string): void } | null
}
declare const window: {
  addEventListener(type: 'message', listener: (event: FrameMessage) => void): void
  removeEventListener(type: 'message', listener: (event: FrameMessage) => void): void
  getComputedStyle(element: CheckElement): {
    stroke: string
    strokeWidth: string
    strokeOpacity: string
  }
}
declare const document: {
  createElement(tag: 'iframe'): CheckFrame
  body: { append(frame: CheckFrame): void }
  querySelectorAll(selector: string): Iterable<CheckElement>
  querySelector(selector: string): CheckElement | null
}
declare function requestAnimationFrame(callback: () => void): number

function mountFrame(
  url: string,
  lease: string,
  channel: string,
  phases: typeof PLUGIN_FRAME_PHASES,
  state: unknown,
  timeout: number
): Promise<void> {
  const READ_ONLY_ERROR = 'component_check_read_only'
  return new Promise((resolve, reject) => {
    const frame = document.createElement('iframe')
    frame.sandbox.add('allow-scripts')
    const timer = setTimeout(() => finish('component_render_timeout'), timeout)
    function finish(error?: string): void {
      clearTimeout(timer)
      window.removeEventListener('message', receive)
      if (error) reject(new Error(error))
      else resolve()
    }
    function receive(event: FrameMessage): void {
      const message = event.data
      if (
        event.source !== frame.contentWindow ||
        message?.channel !== channel ||
        message.lease !== lease
      )
        return
      if (message.requestId) {
        frame.contentWindow?.postMessage(
          {
            channel,
            lease,
            requestId: message.requestId,
            error: READ_ONLY_ERROR,
          },
          '*'
        )
      } else if (message.phase === phases.document) {
        frame.contentWindow?.postMessage(
          {
            channel,
            lease,
            state,
          },
          '*'
        )
      } else if (message.phase === phases.ready) {
        requestAnimationFrame(() => requestAnimationFrame(() => finish()))
      } else if (message.phase === phases.script || message.phase === phases.resource) {
        finish('component_render_failed')
      }
    }
    window.addEventListener('message', receive)
    frame.src = url
    document.body.append(frame)
  })
}

function checkAlignment(checks: Alignment[]) {
  return checks.map(({ name, selectors, tolerance }) => {
    const centers = selectors.flatMap((selector) =>
      [...document.querySelectorAll(selector)].map((element) => {
        const box = element.getBoundingClientRect()
        // SVG line bounds contain the path geometry, excluding the painted stroke.
        let hasArea = box.width > 0 && box.height > 0
        if (!hasArea && element.localName === 'line' && (box.width > 0 || box.height > 0)) {
          const { stroke, strokeWidth, strokeOpacity } = window.getComputedStyle(element)
          hasArea =
            stroke !== 'none' &&
            Number.parseFloat(strokeWidth) > 0 &&
            Number.parseFloat(strokeOpacity) > 0
        }
        return {
          x: box.x + box.width / 2,
          visible:
            hasArea && element.checkVisibility({ opacityProperty: true, visibilityProperty: true }),
        }
      })
    )
    const complete =
      centers.length >= 2 &&
      selectors.every((selector) => document.querySelector(selector)) &&
      centers.every((point) => point.visible)
    const positions = centers.map((point) => point.x)
    const spread = complete ? Math.max(...positions) - Math.min(...positions) : null
    return { name, ok: spread !== null && spread <= tolerance, positions, spread, tolerance }
  })
}

function captureComponent(owner: WebContents): Promise<NativeImage> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      dispose()
      reject(new Error('component did not produce a painted screenshot'))
    }, TIMEOUT_MS)
    function dispose(): void {
      clearTimeout(timeout)
      owner.removeListener('paint', onPaint)
      owner.removeListener('destroyed', onDestroyed)
    }
    function onDestroyed(): void {
      dispose()
      reject(new Error('component renderer closed before painting'))
    }
    function onPaint(_event: unknown, _dirty: unknown, image: NativeImage): void {
      const bitmap = image.toBitmap()
      const first = bitmap.length >= 4 ? bitmap.readUInt32LE() : 0
      for (
        let offset = PAINT_SAMPLE_STEP;
        offset + 4 <= bitmap.length;
        offset += PAINT_SAMPLE_STEP
      ) {
        if (bitmap.readUInt32LE(offset) === first) continue
        dispose()
        resolve(image)
        return
      }
      owner.invalidate()
    }
    owner.on('paint', onPaint)
    owner.once('destroyed', onDestroyed)
    owner.invalidate()
  })
}

export async function runComponentCheck(directory: string): Promise<boolean> {
  app.setPath('userData', join(directory, 'profile'))
  app.setPath('sessionData', join(directory, 'session'))
  if (process.platform === 'darwin') app.setActivationPolicy('accessory')
  await app.whenReady()
  const job: unknown = JSON.parse(await readFile(join(directory, 'input.json'), 'utf8'))
  const { receipt, screenshot } = await renderComponent(job)
  await writeFile(join(directory, 'component.png'), screenshot, { flag: 'wx' })
  await writeFile(join(directory, 'result.json'), JSON.stringify(receipt), { flag: 'wx' })
  return receipt.ok
}

let checkHost: ReturnType<typeof createPluginHost> | undefined

export async function renderComponent(job: unknown, signal?: AbortSignal) {
  signal?.throwIfAborted()
  if (!job || typeof job !== 'object') throw new Error('invalid component checks')
  const { snapshot, component, data, readySelector, checks, viewport } = job as Job
  const width = viewport === undefined ? DEFAULT_WIDTH : viewport?.width
  if (!Number.isInteger(width) || width < 1 || width > MAX_WIDTH)
    throw new Error(`viewport.width must be an integer between 1 and ${MAX_WIDTH}`)
  if (
    !snapshot?.descriptor ||
    typeof component !== 'string' ||
    typeof readySelector !== 'string' ||
    !readySelector ||
    readySelector.length > 512 ||
    !Array.isArray(checks) ||
    checks.length > MAX_CHECKS ||
    checks.some(
      (check) =>
        !check ||
        !Array.isArray(check.selectors) ||
        check.selectors.length < 2 ||
        check.selectors.length > MAX_CHECKS ||
        check.selectors.some(
          (selector) => typeof selector !== 'string' || !selector || selector.length > 512
        ) ||
        typeof check.name !== 'string' ||
        !Number.isFinite(check.tolerance) ||
        check.tolerance < 0
    )
  )
    throw new Error('invalid component checks')

  const rendererSession = session.fromPartition(CHECK_PARTITION, { cache: false })
  const host = (checkHost ??= createPluginHost(rendererSession))
  const window = new BrowserWindow({
    show: false,
    focusable: false,
    skipTaskbar: true,
    width,
    height: DEFAULT_HEIGHT,
    useContentSize: true,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      offscreen: true,
      session: rendererSession,
    },
  })
  const owner = window.webContents
  owner.setWindowOpenHandler(() => ({ action: 'deny' }))
  owner.on('will-navigate', (event) => event.preventDefault())
  owner.on('will-frame-navigate', (event) => {
    if (!event.url.startsWith('scholarseed-plugin:')) event.preventDefault()
  })
  const abort = () => {
    if (!window.isDestroyed()) window.destroy()
  }
  signal?.addEventListener('abort', abort, { once: true })
  try {
    await window.loadURL(HOST_PAGE)
    const mount = await host.open(owner, snapshot, false)
    const target = mount.frames[component]
    const descriptor = mount.descriptor.components.find((item) => item.id === component)
    if (!target || !descriptor) throw new Error('executable component unavailable')
    const renderErrors: string[] = []
    owner.on('console-message', (event) => {
      if (event.frame.url === target.url && event.level === 'error' && renderErrors.length < 8) {
        renderErrors.push(event.message.slice(0, 512))
      }
    })
    const args = JSON.stringify([
      target.url,
      target.lease,
      PLUGIN_MESSAGE_CHANNEL,
      PLUGIN_FRAME_PHASES,
      {
        data,
        revision: 0,
        draft: {},
        status: 'resolved',
        slot: descriptor.slot,
        language: 'zh-CN',
        theme: 'light',
      },
      TIMEOUT_MS,
    ])
    await owner.executeJavaScript(`(${mountFrame.toString()})(...${args})`, false)
    const frame = owner.mainFrame.frames.find((child) => child.url === target.url)
    if (!frame) throw new Error('component frame missing')
    const readiness = `(() => {
      const root = document.getElementById('root');
      return Array.from(root.querySelectorAll(${JSON.stringify(readySelector)}))
        .some(element => element.getClientRects().length &&
          element.checkVisibility({ opacityProperty: true, visibilityProperty: true }));
    })()`
    const deadline = Date.now() + TIMEOUT_MS
    while (!(await frame.executeJavaScript(readiness, false))) {
      if (renderErrors.length || Date.now() >= deadline) {
        throw new Error(renderErrors[0] ?? 'component result selector did not become visible')
      }
      await delay(50)
    }
    const assertions = (await frame.executeJavaScript(
      `(${checkAlignment.toString()})(${JSON.stringify(checks)})`,
      false
    )) as Array<{ ok: boolean }>
    const renderedViewport = (await frame.executeJavaScript(
      '({ width: window.innerWidth, height: window.innerHeight })',
      false
    )) as { width: number; height: number }
    const image = await captureComponent(owner)
    const visible = window.isVisible()
    const focused = window.isFocused()
    const ok =
      !visible && !focused && !renderErrors.length && assertions.every((assertion) => assertion.ok)
    return {
      receipt: {
        ok,
        visible,
        focused,
        assertions,
        renderErrors,
        viewport: renderedViewport,
      },
      screenshot: image.toPNG(),
    }
  } finally {
    signal?.removeEventListener('abort', abort)
    // Destroying this owner revokes only its frame leases.
    abort()
  }
}
