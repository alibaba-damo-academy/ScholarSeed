import { useEffect, useState, type CSSProperties, type JSX } from 'react'
import { Palette } from 'lucide-react'
import { Page, PageHeader, PageBody, PageSection, SearchBox, Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '../src/renderer/src/components/ui'
import tokens from '../src/renderer/src/design/tokens.css?raw'
import theme from '../src/renderer/src/design/theme.css?raw'
import layout from '../src/renderer/src/design/layout.css?raw'
import legacy from '../src/renderer/src/design/legacy.css?raw'
import styles from '../src/renderer/src/styles.css?raw'
import { COLOR_GROUPS, colorTokenNames, pairColors, type ColorPair, type ColorRow } from './colors'
import { readThemeColors } from './colorThemes'
import type { PdfeTranslate } from './collaboration'

const COLOR_NAMES = colorTokenNames([tokens, theme, layout, legacy, styles])
const GROUP_LABELS = {
  text: 'colorsText', fill: 'colorsFill', line: 'colorsLine', brand: 'colorsBrand',
  success: 'colorsSuccess', notice: 'colorsNotice', warning: 'colorsWarning', error: 'colorsError', help: 'colorsHelp',
  link: 'colorsLink', overlay: 'colorsOverlay', gradient: 'colorsGradient', legacy: 'colorsLegacy', other: 'colorsOther',
} as const
const ROLES = [
  ['colorsDisabled', /disabl/], ['colorsPlaceholder', /placeholder/], ['colorsInverse', /inverse|on-brand|on-gradient/],
  ['colorsHover', /hover/], ['colorsActive', /active|press|selected/], ['colorsPrimary', /primary/],
  ['colorsSecondary', /secondary/], ['colorsTertiary', /tertiary|muted/], ['colorsBorder', /border|divider|line/],
  ['colorsBackground', /bg|background|surface|fill/], ['colorsForeground', /text|ink|foreground|icon/],
] as const

function usage(row: Pick<ColorRow, 'name' | 'group'>, translate: PdfeTranslate): string {
  if (row.group === 'legacy') return translate('colorsLegacyUsage')
  const role = ROLES.find(([, pattern]) => pattern.test(row.name))
  return role ? translate(role[0]) : translate(GROUP_LABELS[row.group])
}

function ThemeValue({ row, mode, canvas, translate }: { row?: ColorRow; mode: 'light' | 'dark'; canvas: string; translate: PdfeTranslate }): JSX.Element {
  if (!row) return <span className="text-[var(--vds-text-tertiary)]">{translate('colorsMissing')}</span>
  return <div className="flex items-start gap-[var(--vds-space-3)]" data-color-theme={mode}>
    {/* These local properties visualize inspected data, rather than define design tokens. */}
    <span className="shrink-0 rounded-[var(--vds-radius-2)] p-[var(--vds-space-2)] [background:var(--pdfe-color-canvas)]" style={{ '--pdfe-color-canvas': canvas } as CSSProperties}>
      <span aria-label={`${translate(mode)} ${row.name}: ${row.value}`} role="img" className="block size-[var(--vds-space-6)] rounded-[var(--vds-radius-2)] [background:var(--pdfe-color-swatch)]" style={{ '--pdfe-color-swatch': row.value } as CSSProperties} />
    </span>
    <div className="min-w-0">
      <code data-color-value className="block break-all font-[family-name:var(--vds-font-code)] text-[length:var(--vds-font-caption)]">{row.value}</code>
      <div className="mt-[var(--vds-space-1)] text-[var(--vds-text-tertiary)] text-[length:var(--vds-font-caption)]">
        {row.bases.length ? row.bases.map(base => <code key={base} className="block break-all font-[family-name:var(--vds-font-code)]">{base}</code>) : translate('colorsIndependent')}
      </div>
    </div>
  </div>
}

export function ColorManagement({ translate }: { translate: PdfeTranslate }): JSX.Element {
  const [rows, setRows] = useState<ColorPair[]>([])
  const [canvases, setCanvases] = useState({ light: '', dark: '' })
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [query, setQuery] = useState('')
  useEffect(() => {
    let version = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    const refresh = async (): Promise<void> => {
      const current = ++version
      setState('loading')
      try {
        const [light, dark] = await Promise.all([readThemeColors(COLOR_NAMES, 'light'), readThemeColors(COLOR_NAMES, 'dark')])
        if (current !== version) return
        setRows(pairColors(light.rows, dark.rows))
        setCanvases({ light: light.canvas, dark: dark.canvas })
        setState('ready')
      } catch {
        if (current === version) setState('error')
      }
    }
    void refresh()
    const observer = new MutationObserver(() => {
      clearTimeout(timer)
      timer = setTimeout(() => { void refresh() }, 100)
    })
    // Refresh after CSS hot updates; changing the host theme never changes the pair.
    observer.observe(document.head, { childList: true, subtree: true, characterData: true })
    return () => { ++version; clearTimeout(timer); observer.disconnect() }
  }, [])
  const term = query.trim().toLocaleLowerCase()
  const filtered = rows.filter(row => `${row.name} ${[row.light, row.dark].map(color => color ? `${color.bases.join(' ')} ${color.value}` : '').join(' ')} ${translate(GROUP_LABELS[row.group])} ${usage(row, translate)}`.toLocaleLowerCase().includes(term))
  return <Page className="h-screen overflow-y-auto bg-[var(--vds-bg-page)]" data-testid="color-management">
    <div className="mx-auto grid w-full gap-[var(--vds-space-6)]">
      <div className="rounded-[var(--vds-radius-4)] bg-[var(--vds-other-overlay-1)] p-[var(--vds-space-6)]">
        <PageHeader title={<span className="flex items-center gap-[var(--vds-space-3)]"><Palette aria-hidden className="size-[var(--vds-icon-10)]" />{translate('materialsColors')}</span>} description={translate('colorsDescription')} />
      </div>
      <SearchBox aria-label={translate('colorsSearch')} placeholder={translate('colorsSearch')} value={query} onChange={event => setQuery(event.target.value)} />
      <p role="status" className="m-0 text-[var(--vds-text-secondary)]">{translate(state === 'loading' ? 'colorsLoading' : state === 'error' ? 'colorsLoadError' : 'colorsCount', { count: filtered.length })}</p>
      <PageBody>
        {COLOR_GROUPS.map(group => {
          const items = filtered.filter(row => row.group === group)
          return items.length > 0 && <PageSection key={group} title={translate(GROUP_LABELS[group])} description={translate(group === 'legacy' ? 'colorsLegacyUsage' : 'colorsGroupDescription')} data-testid={'colors-' + group}>
            <Table density="compact" className="w-full table-fixed" aria-label={translate(GROUP_LABELS[group])}>
              <TableHeader className="bg-[var(--vds-other-overlay-1)]"><TableRow>
                <TableHead className="w-1/3">{translate('colorsVariable')}</TableHead>
                <TableHead className="w-1/3">{translate('light')} · {translate('colorsValue')}</TableHead>
                <TableHead className="w-1/3">{translate('dark')} · {translate('colorsValue')}</TableHead>
              </TableRow></TableHeader>
              <TableBody>{items.map(row => <TableRow key={row.name} data-testid={'color-' + row.name}>
                <TableCell><code className="break-all font-[family-name:var(--vds-font-code)] text-[length:var(--vds-font-caption)]">{row.name}</code><p className="m-0 mt-[var(--vds-space-1)] text-[var(--vds-text-secondary)]">{usage(row, translate)}</p></TableCell>
                <TableCell><ThemeValue row={row.light} mode="light" canvas={canvases.light} translate={translate} /></TableCell>
                <TableCell><ThemeValue row={row.dark} mode="dark" canvas={canvases.dark} translate={translate} /></TableCell>
              </TableRow>)}</TableBody>
            </Table>
          </PageSection>
        })}
        {state === 'ready' && filtered.length === 0 && <p role="status">{translate('colorsEmpty')}</p>}
      </PageBody>
    </div>
  </Page>
}
