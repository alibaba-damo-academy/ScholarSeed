import {
  installPreviewBridge,
  PREVIEW_DIAGNOSTIC_EVENT,
  previewInstanceGeneration,
} from './bridge/bridge.ts'
import { isPdfeEnvironmentDiagnostic, type PdfeNativeBridge } from '../common/contracts/pdfe.ts'
import { PREVIEW_CATALOG } from './catalog.ts'
import zh from './console/locales/zh.json'
import en from './console/locales/en.json'
import { previewPdfFrames } from './bridge/pdf.ts'

const ALLOWED_NAVIGATION_PROTOCOLS = new Set(['http:', 'https:'])
const PRODUCT_GUTTER_CLASS = 'bg-[var(--bg-gray-active)]'
const PRODUCT_CORNERS_CLASS = '[clip-path:inset(0_round_0_var(--radius-6)_var(--radius-6)_0)]'

function applyProductLayout(native: PdfeNativeBridge): void {
  let dock = native.dock
  let workbench = native.workbench
  // Electron can route a click to window dragging before it reaches the overlaid native view.
  const toolbarExclusion = document.createElement('div')
  toolbarExclusion.setAttribute('aria-hidden', 'true')
  toolbarExclusion.className = 'fixed pointer-events-none [-webkit-app-region:no-drag]'
  document.body.append(toolbarExclusion)
  const update = (): void => {
    const split = dock === 'docked' && workbench.navigationVisible
    document.documentElement.classList.toggle(PRODUCT_GUTTER_CLASS, split)
    document.body.classList.toggle(PRODUCT_CORNERS_CLASS, split)
    const toolbar = dock === 'docked' && !split ? workbench.floatingToolbar : undefined
    toolbarExclusion.hidden = !toolbar
    if (toolbar)
      Object.assign(toolbarExclusion.style, {
        left: `${toolbar.x}px`,
        top: `${toolbar.y}px`,
        width: `${toolbar.width}px`,
        height: `${toolbar.height}px`,
      })
  }
  update()
  native.onDockChange((mode) => {
    dock = mode
    update()
  })
  native.onWorkbenchChange((next) => {
    workbench = next
    update()
  })
}

export function protectPreviewNavigation(): void {
  document.addEventListener(
    'click',
    (event) => {
      const target = event.target instanceof Element ? event.target.closest('a[href]') : null
      if (!(target instanceof HTMLAnchorElement)) return
      const url = new URL(target.href, window.location.href)
      if (
        !target.hasAttribute('download') &&
        ALLOWED_NAVIGATION_PROTOCOLS.has(url.protocol) &&
        url.origin === window.location.origin
      )
        return
      event.preventDefault()
      event.stopImmediatePropagation()
      const detail = { kind: 'navigation-blocked', protocol: url.protocol, origin: url.origin }
      console.warn('[preview-navigation]', detail)
      window.dispatchEvent(new CustomEvent(PREVIEW_DIAGNOSTIC_EVENT, { detail }))
    },
    true
  )
}

async function startPreview(): Promise<void> {
  if (!window.pdfe) throw new Error((navigator.language.startsWith('zh') ? zh : en).nativeRequired)
  protectPreviewNavigation()
  const query = new URLSearchParams(window.location.search)
  const pageId =
    query.get('page') ??
    PREVIEW_CATALOG.find(
      (page) =>
        page.id === query.get('scene') ||
        page.scenarios.some((scene) => scene.id === query.get('scene'))
    )?.id ??
    PREVIEW_CATALOG[0].id
  await installPreviewBridge()
  const scene = PREVIEW_CATALOG.find((page) => page.id === pageId)?.scenarios.find(
    (item) => item.id === query.get('scene')
  )
  if (scene?.simulation?.browser?.surface?.paperPdf) {
    window.scholarseed.browser.frames = previewPdfFrames(window.scholarseed.browser)
  }
  const native = window.pdfe
  const generation = previewInstanceGeneration()
  window.addEventListener(PREVIEW_DIAGNOSTIC_EVENT, (event) => {
    const code: unknown = event instanceof CustomEvent ? event.detail?.kind : undefined
    if (isPdfeEnvironmentDiagnostic(code))
      void native
        .recordDiagnosticEnvironment(generation, code)
        .catch(() => console.warn('[pdfe] environment diagnostic rejected'))
  })
  if (native.kind === 'product') {
    const { mountPreviewHost } = await import('./host')
    applyProductLayout(native)
    document
      .getElementById('root')
      ?.classList.add(
        'motion-safe:animate-[vds-answer-in_var(--duration-normal)_var(--ease-standard)]'
      )
    mountPreviewHost(pageId)
    return
  }
  const { mountConsole } = await import('./console/Console')
  mountConsole()
}

void startPreview().catch((error: unknown) => {
  console.error('[preview-startup]', error)
  const message = document.createElement('p')
  message.setAttribute('role', 'alert')
  message.textContent = (navigator.language.startsWith('zh') ? zh : en).startupFailed
  const diagnostic = document.createElement('pre')
  diagnostic.textContent = error instanceof Error ? error.message : String(error)
  document.getElementById('root')?.replaceChildren(message, diagnostic)
})
