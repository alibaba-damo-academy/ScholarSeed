import { useEffect, useState, useSyncExternalStore } from 'react'
import type { PdfeNativeBridge, PdfeWorkbenchState } from '../../common/contracts/pdfe.ts'

function subscribeToResize(update: () => void): () => void {
  window.addEventListener('resize', update)
  return () => window.removeEventListener('resize', update)
}

/** The native layout event and Chromium viewport resize can arrive in either order. */
export function useWorkbenchOverlayReady(viewport: PdfeWorkbenchState['overlayViewport']): boolean {
  return useSyncExternalStore(
    subscribeToResize,
    () => viewport?.width === window.innerWidth && viewport.height === window.innerHeight
  )
}

/** Keep the two native documents isolated while allowing workbench portals above the viewport. */
export function useWorkbenchLayout(native: PdfeNativeBridge, onError: () => void) {
  const [layout, setLayout] = useState(native.workbench)
  useEffect(() => native.onWorkbenchChange(setLayout), [native])
  useEffect(() => {
    document.documentElement.classList.add('!bg-transparent')
    document.body.classList.add('!bg-transparent')
    // The native view survives renderer reloads, including theme changes with an open menu.
    // Publish the first observation even when closed to release its previous input layer.
    let open: boolean | undefined
    const synchronize = () => {
      const next = [
        ...document.querySelectorAll(
          '[role="dialog"]:not([data-pdfe-console]), [role="alertdialog"], [role="listbox"], [role="menu"], [role="tooltip"], [data-radix-popper-content-wrapper], [data-pdfe-overlay]'
        ),
      ].some(
        (element) =>
          element.getAttribute('data-state') !== 'closed' && element.getClientRects().length > 0
      )
      if (next === open) return
      open = next
      void native.setWorkbenchOverlay(next).catch(onError)
    }
    const observer = new MutationObserver(synchronize)
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-state', 'style', 'hidden', 'data-pdfe-overlay'],
    })
    synchronize()
    return () => {
      observer.disconnect()
      void native.setWorkbenchOverlay(false).catch(onError)
      document.documentElement.classList.remove('!bg-transparent')
      document.body.classList.remove('!bg-transparent')
    }
  }, [native, onError])
  return layout
}
