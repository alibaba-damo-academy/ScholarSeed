import { useEffect, useState, type CSSProperties, type JSX } from 'react'
import { Check, Copy, Palette, Star } from 'lucide-react'
import { Page, PageHeader, PageBody, PageSection, SearchBox, Table, TableHeader, TableBody, TableRow, TableHead, TableCell, Tabs, TabsList, TabsTrigger, TabsContent, Button, CopyButton } from '../src/renderer/src/components/ui'
import tokens from '../src/renderer/src/design/tokens.css?raw'
import theme from '../src/renderer/src/design/theme.css?raw'
import layout from '../src/renderer/src/design/layout.css?raw'
import legacy from '../src/renderer/src/design/legacy.css?raw'
import styles from '../src/renderer/src/styles.css?raw'
import { useAppliedTheme } from '../src/renderer/src/theme'
import { colorTokenNames } from './colors'
import { readThemeTokens } from './colorThemes'
import { TOKEN_GROUPS } from './tokenGroups'
import type { PdfeTranslate } from './collaboration'

const TOKEN_NAMES = colorTokenNames([tokens, theme, layout, legacy, styles])
const TABS = [
  ['color', 'tokensColor'], ['space', 'tokensSpace'], ['type', 'tokensTypography'],
  ['radius', 'tokensRadius'], ['icon', 'tokensIcon'],
] as const
type Mode = 'light' | 'dark'
const MODES = ['light', 'dark'] as const
type ThemeTokens = Record<Mode, Record<string, string>>

function Preview({ group, values }: { group: string; values: string[] }): JSX.Element {
  const [value, second] = values
  const sample = 'block shrink-0 rounded-[var(--vds-radius-2)]'
  if (group === 'tokensIcon') return <Star aria-hidden style={{ width: value, height: value }} />
  if (group === 'tokensSpace') return <span aria-hidden className={sample + ' h-[var(--vds-space-2)] bg-[var(--vds-brand-bg-default)]'} style={{ width: value }} />
  if (group === 'tokensFont' || group === 'tokensWeight') return <span aria-hidden style={group === 'tokensFont' ? { fontSize: value, lineHeight: second } : { fontWeight: value }}>Aa</span>
  if (group === 'tokensRadius') return <span aria-hidden className="relative block size-[var(--vds-space-7)] shrink-0">
    <span className="absolute left-0 top-0 size-[calc(var(--vds-space-7)*2)] origin-top-left scale-50 border-2 border-[var(--vds-text-tertiary)] bg-[var(--vds-other-overlay-3)]" style={{ borderRadius: value }} />
  </span>
  if (group === 'tokensShadow') return <span aria-hidden className="grid shrink-0 place-items-center rounded-[var(--vds-radius-3)] bg-[var(--vds-static-white)] px-[var(--vds-space-5)] py-[var(--vds-space-4)]">
    <span className={sample + ' size-[var(--vds-space-6)] bg-[var(--vds-static-white)]'} style={{ boxShadow: value }} />
  </span>
  return <span aria-hidden className={sample + ' size-[var(--vds-space-5)] overflow-hidden border border-[var(--vds-divider-default)]'} style={{ backgroundImage: 'conic-gradient(var(--vds-bg-gray-active) 25%, var(--vds-bg-white-default) 0 50%, var(--vds-bg-gray-active) 0 75%, var(--vds-bg-white-default) 0)', backgroundSize: 'var(--vds-space-2) var(--vds-space-2)' }}>
    <span className="block size-full" style={{ background: value }} />
  </span>
}

export function ColorManagement({ translate }: { translate: PdfeTranslate }): JSX.Element {
  const hostTheme = useAppliedTheme()
  const [previewTheme, setMode] = useState<Mode>()
  const mode = previewTheme ?? hostTheme
  const [values, setValues] = useState<ThemeTokens>()
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [query, setQuery] = useState('')
  const [activeTab, setActiveTab] = useState('color')
  useEffect(() => {
    let version = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    const refresh = async (): Promise<void> => {
      const current = ++version
      setState('loading')
      try {
        const [light, dark] = await Promise.all(MODES.map(item => readThemeTokens(TOKEN_NAMES, item)))
        if (current !== version) return
        setValues({ light, dark })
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
    observer.observe(document.head, { childList: true, subtree: true, characterData: true })
    return () => { ++version; clearTimeout(timer); observer.disconnect() }
  }, [])
  const term = query.trim().toLocaleLowerCase()
  const currentValues = values?.[mode]
  const baseNames = (base: string): string => base.split(' / ').map(name => {
    const cssName = '--vds-' + name.replace(/^iconsize-/, 'icon-')
    return values?.light[cssName] ? cssName : name
  }).join(' / ')
  return <Page className="h-screen overflow-y-auto bg-[var(--vds-bg-page)] text-[var(--vds-text-primary)]" data-testid="color-management" data-token-theme={mode} style={currentValues && { ...currentValues, colorScheme: mode } as CSSProperties}>
    <PageHeader title={<span className="flex items-center gap-[var(--vds-space-3)]"><Palette aria-hidden className="size-[var(--vds-icon-10)]" />{translate('materialsColors')}</span>} description={translate('colorsDescription')} />
    <Tabs value={activeTab} onValueChange={setActiveTab} className="min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-[var(--vds-space-3)]">
        <TabsList aria-label={translate('materialsColors')}>
          {TABS.map(([tab, label]) => <TabsTrigger key={tab} value={tab}>{translate(label)}</TabsTrigger>)}
        </TabsList>
        <div role="group" aria-label={translate('tokensTheme')} className="ml-auto flex gap-[var(--vds-space-1)]">
          {MODES.map(item => <Button key={item} variant={mode === item ? 'secondary' : 'ghost'} size="sm" aria-pressed={mode === item} onClick={() => setMode(item)}>{translate(item)}</Button>)}
        </div>
      </div>
      <div className="my-[var(--vds-space-4)]">
        <SearchBox aria-label={translate('colorsSearch')} placeholder={translate('colorsSearch')} value={query} onChange={event => setQuery(event.target.value)} />
      </div>
      {state !== 'ready' && <p role="status">{translate(state === 'loading' ? 'colorsLoading' : 'colorsLoadError')}</p>}
      {TABS.map(([tab]) => {
        if (tab !== activeTab || !currentValues) return <TabsContent key={tab} value={tab} />
        const groups = TOKEN_GROUPS.filter(group => group.tab === tab).map(group => ({
          ...group,
          rows: group.rows.filter(row => [row.names.join(' '), row.base, baseNames(row.base), row.description, translate(group.label),
            ...MODES.flatMap(item => row.names.map(name => values?.[item][name] ?? '')),
          ].join(' ').toLocaleLowerCase().includes(term)),
        })).filter(group => group.rows.length)
        return <TabsContent key={tab} value={tab}>
          <PageBody>
            {groups.map(group => <PageSection key={group.label} title={translate(group.label)}>
              <Table density="compact" className="w-full table-fixed [overflow-wrap:anywhere]" aria-label={translate(group.label)}>
                <TableHeader className="bg-[var(--vds-other-overlay-1)]"><TableRow>
                  <TableHead className="w-1/4">{translate('colorsVariable')}</TableHead>
                  <TableHead className="w-1/6">{translate('colorsBase')}</TableHead>
                  <TableHead className="w-1/4">{tab === 'color' ? translate(mode === 'light' ? 'tokensLightValue' : 'tokensDarkValue') : translate('colorsValue')}</TableHead>
                  <TableHead>{translate('colorsUsage')}</TableHead>
                </TableRow></TableHeader>
                <TableBody>{group.rows.map(row => {
                  const resolved = row.names.map(name => currentValues[name])
                  const defined = resolved.every(Boolean)
                  return <TableRow key={row.names.join(' ')} data-testid={'color-' + row.names[0]}>
                    <TableCell className="group/token-name"><div className="flex items-center gap-[var(--vds-space-2)]">
                      {defined && <Preview group={group.label} values={resolved} />}
                      <div className="min-w-0">{row.names.map(name => {
                        const confirmed = values?.light[name] || values?.dark[name]
                        return <div className="flex items-center gap-[var(--vds-space-1)]" key={name}>
                          <code className="min-w-0">{confirmed ? name : name + ' · ' + translate('tokensUnverified')}</code>
                          {confirmed && <CopyButton
                            className="shrink-0 opacity-0 group-hover/token-name:opacity-[var(--vds-opacity-full)] group-focus-within/token-name:opacity-[var(--vds-opacity-full)] [@media(hover:none)]:opacity-[var(--vds-opacity-full)]"
                            iconOnly
                            icon={<Copy />}
                            copiedIcon={<Check />}
                            size="mini"
                            variant="ghost"
                            idleLabel={translate('tokensCopy', { name })}
                            copiedLabel={translate('tokensCopied')}
                            errorLabel={translate('sceneCopyFailed')}
                            value={`var(${name})`}
                            writeText={window.pdfe?.copyComponent}
                          />}
                        </div>
                      })}</div>
                    </div></TableCell>
                    <TableCell><code>{baseNames(row.base) || '—'}</code></TableCell>
                    <TableCell data-color-value>{defined ? resolved.map((value, index) => <code className="block" key={row.names[index]}>{value}</code>) : translate('colorsMissing')}</TableCell>
                    <TableCell lang={row.description ? 'zh' : undefined}>{row.description || '—'}</TableCell>
                  </TableRow>
                })}</TableBody>
              </Table>
            </PageSection>)}
            {groups.length === 0 && <p role="status">{translate('colorsEmpty')}</p>}
          </PageBody>
        </TabsContent>
      })}
    </Tabs>
  </Page>
}
