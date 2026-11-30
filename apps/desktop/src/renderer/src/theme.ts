import { useEffect, useSyncExternalStore } from 'react'
import type { Theme } from './model'

function appliedTheme(): 'dark' | 'light' {
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'
}

function subscribeAppliedTheme(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange)
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
  return () => observer.disconnect()
}

/** Observe the applied document theme, including projections in native menu windows. */
export function useAppliedTheme(): 'dark' | 'light' {
  return useSyncExternalStore(subscribeAppliedTheme, appliedTheme)
}

/** resolve + apply a theme to <html data-theme>; returns the effective theme */
export function applyTheme(theme: Theme): 'dark' | 'light' {
  const eff: 'dark' | 'light' =
    theme === 'system'
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
        ? 'dark'
        : 'light'
      : theme
  document.documentElement.dataset.theme = eff
  return eff
}

/** apply on change + re-apply when the OS theme flips (only matters for 'system') */
export function useThemeEffect(theme: Theme): void {
  useEffect(() => {
    applyTheme(theme)
    if (theme !== 'system') return
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = (): void => {
      applyTheme('system')
    }
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [theme])
}
