import type { Theme } from '@openuidev/react-ui'
import { useEffect, useState } from 'react'

const CHART_PALETTE = [
  'var(--chart-series-1)',
  'var(--chart-series-2)',
  'var(--chart-series-3)',
  'var(--chart-series-4)',
  'var(--chart-series-5)',
  'var(--chart-series-6)',
  'var(--chart-series-7)',
  'var(--chart-series-8)',
]

export function useConversationMode(): 'light' | 'dark' {
  const [mode, setMode] = useState<'light' | 'dark'>(() =>
    document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'
  )
  useEffect(() => {
    const observer = new MutationObserver(() =>
      setMode(document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light')
    )
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    })
    return () => observer.disconnect()
  }, [])
  return mode
}

export const conversationTheme: Theme = {
  background: 'transparent',
  foreground: 'var(--bg-white-default)',
  textNeutralPrimary: 'var(--text-primary)',
  textNeutralSecondary: 'var(--text-secondary)',
  textNeutralTertiary: 'var(--text-tertiary)',
  borderDefault: 'var(--border-default)',
  interactiveAccentDefault: 'var(--brand-bg-default)',
  fontBody: 'var(--font-main)',
  fontCode: 'var(--font-code)',
  fontNumbers: 'var(--font-main)',
  fontHeading: 'var(--font-main)',
  fontLabel: 'var(--font-main)',
  fontSizeMd: 'var(--font-body-lv2)',
  fontSizeSm: 'var(--font-body-lv1)',
  lineHeightBody: 'var(--lh-body-lv2)',
  spaceXs: 'var(--space-1)',
  spaceS: 'var(--space-2)',
  spaceSM: 'var(--space-3)',
  spaceM: 'var(--space-4)',
  spaceML: 'var(--space-5)',
  spaceL: 'var(--space-6)',
  radiusM: 'var(--radius-4)',
  radiusL: 'var(--radius-8)',
  defaultChartPalette: CHART_PALETTE,
  barChartPalette: CHART_PALETTE,
  lineChartPalette: CHART_PALETTE,
  areaChartPalette: CHART_PALETTE,
  pieChartPalette: CHART_PALETTE,
  radarChartPalette: CHART_PALETTE,
  radialChartPalette: CHART_PALETTE,
  horizontalBarChartPalette: CHART_PALETTE,
}
