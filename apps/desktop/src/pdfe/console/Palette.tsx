import { useEffect, useState, type CSSProperties, type JSX } from 'react'
import { Check, Copy, Palette, Star } from 'lucide-react'
import {
  Page,
  PageHeader,
  PageBody,
  PageSection,
  SearchBox,
  Table,
  TableCaption,
  TableHeader,
  TableBody,
  TableRow,
  TableHead,
  TableCell,
  Tabs,
  TabsList,
  TabsTrigger,
  TabsContent,
  Button,
  CopyButton,
} from '../../renderer/src/components/ui'
import tokens from '../../renderer/src/design/tokens.css?raw'
import theme from '../../renderer/src/design/theme.css?raw'
import layout from '../../renderer/src/design/layout.css?raw'
import legacy from '../../renderer/src/design/legacy.css?raw'
import styles from '../../renderer/src/styles.css?raw'
import { useAppliedTheme } from '../../renderer/src/theme'
import { colorTokenNames } from './colors'
import { readThemeTokens } from './colorThemes'
import { TOKEN_GROUPS } from './tokenGroups'
import type { PdfeTranslate } from './collaboration'

const TOKEN_NAMES = colorTokenNames([tokens, theme, layout, legacy, styles])
const TABS = [
  ['color', 'tokensColor'],
  ['space', 'tokensSpace'],
  ['type', 'tokensTypography'],
  ['radius', 'tokensRadius'],
  ['icon', 'tokensIcon'],
] as const
type Mode = 'light' | 'dark'
const MODES = ['light', 'dark'] as const
type ThemeTokens = Record<Mode, Record<string, string>>
const SHADOW_LEVELS = [
  [1, 'shadowLevelOne', 'shadowLevelOneUsage'],
  [2, 'shadowLevelTwo', 'shadowLevelTwoUsage'],
  [3, 'shadowLevelThree', 'shadowLevelThreeUsage'],
] as const
const SHADOW_DIRECTIONS = [
  ['center', 'shadowCenter'],
  ['up', 'shadowUp'],
  ['down', 'shadowDown'],
  ['left', 'shadowLeft'],
  ['right', 'shadowRight'],
] as const
const LAYERED_SHADOWS = new Map<
  string,
  {
    level: number
    label: Parameters<PdfeTranslate>[0]
    usage: Parameters<PdfeTranslate>[0]
    directionLabel: Parameters<PdfeTranslate>[0]
  }
>(
  SHADOW_LEVELS.flatMap(([level, label, usage]) =>
    SHADOW_DIRECTIONS.map(
      ([direction, directionLabel]) =>
        [`--shadow-${level}-${direction}`, { level, label, usage, directionLabel }] as const
    )
  )
)

function TokenCopy({
  name,
  translate,
  className,
}: {
  name: string
  translate: PdfeTranslate
  className?: string
}): JSX.Element {
  return (
    <CopyButton
      className={className}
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
    />
  )
}

function ShadowMatrix({
  matching,
  values,
  translate,
}: {
  matching: Set<string>
  values: Record<string, string>
  translate: PdfeTranslate
}): JSX.Element {
  return (
    <div
      className="overflow-x-auto"
      role="region"
      aria-label={translate('shadowLevel')}
      tabIndex={0}
    >
      <Table
        density="compact"
        className="w-full min-w-[calc(var(--space-10)*24)] table-fixed"
        aria-label={translate('tokensShadow')}
      >
        <TableCaption className="[caption-side:top]!">{translate('shadowParameters')}</TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead className="w-1/6">{translate('shadowLevel')}</TableHead>
            {SHADOW_DIRECTIONS.map(([direction, label]) => (
              <TableHead key={direction} className="text-center!">
                {translate(label)}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {SHADOW_LEVELS.map(([level, label, usage]) => {
            const names = SHADOW_DIRECTIONS.map(([direction]) => `--shadow-${level}-${direction}`)
            if (!names.some((name) => matching.has(name))) return null
            return (
              <TableRow key={level}>
                <TableHead scope="row" className="h-auto whitespace-normal">
                  <span className="block">{translate('shadowLevelNumber', { level })}</span>
                  <span className="block">{translate(label)}</span>
                  <span className="block font-normal text-[var(--text-secondary)]">
                    {translate(usage)}
                  </span>
                </TableHead>
                {names.map((name) => {
                  if (!matching.has(name)) return <TableCell key={name} />
                  const value = values[name]
                  const parameters = value?.match(/^(-?[\d.]+)px\s+(-?[\d.]+)px\s+([\d.]+)px\b/)
                  return (
                    <TableCell key={name} data-testid={'color-' + name} className="align-top">
                      {value && (
                        <span
                          aria-hidden
                          className="grid h-[calc(var(--space-10)*2)] place-items-center rounded-[var(--radius-8)] bg-[var(--bg-gray-default)]"
                        >
                          <span
                            className="block h-[var(--space-10)] w-[calc(var(--space-7)*2)] rounded-[var(--radius-6)] bg-[var(--bg-white-default)]"
                            style={{ boxShadow: value }}
                          />
                        </span>
                      )}
                      <code className="mt-[var(--space-2)] block text-center text-[length:var(--font-body-lv1)]">
                        {name}
                      </code>
                      <div className="flex items-center justify-center gap-[var(--space-1)] whitespace-normal">
                        <code
                          className="text-[length:var(--font-body-lv1)] text-[var(--text-secondary)] [overflow-wrap:anywhere]"
                          data-color-value
                          title={value}
                        >
                          {parameters
                            ? parameters.slice(1).join(' / ')
                            : value || translate('colorsMissing')}
                        </code>
                        {value && (
                          <TokenCopy className="shrink-0" name={name} translate={translate} />
                        )}
                      </div>
                    </TableCell>
                  )
                })}
              </TableRow>
            )
          })}
        </TableBody>
      </Table>
    </div>
  )
}

function Preview({ group, values }: { group: string; values: string[] }): JSX.Element {
  const [value, second] = values
  const sample = 'block shrink-0 rounded-[var(--radius-2)]'
  if (group === 'tokensIcon') return <Star aria-hidden style={{ width: value, height: value }} />
  if (group === 'tokensSpace')
    return (
      <span
        aria-hidden
        className={sample + ' h-[var(--space-2)] bg-[var(--brand-bg-default)]'}
        style={{ width: value }}
      />
    )
  if (group === 'tokensFont' || group === 'tokensWeight')
    return (
      <span
        aria-hidden
        style={
          group === 'tokensFont' ? { fontSize: value, lineHeight: second } : { fontWeight: value }
        }
      >
        Aa
      </span>
    )
  if (group === 'tokensRadius')
    return (
      <span aria-hidden className="relative block size-[var(--space-7)] shrink-0">
        <span
          className="absolute left-0 top-0 size-[calc(var(--space-7)*2)] origin-top-left scale-50 border-2 border-[var(--text-tertiary)] bg-[var(--other-overlay-3)]"
          style={{ borderRadius: value }}
        />
      </span>
    )
  if (group === 'tokensShadow')
    return (
      <span
        aria-hidden
        className="grid shrink-0 place-items-center rounded-[var(--radius-3)] bg-[var(--static-white)] px-[var(--space-5)] py-[var(--space-4)]"
      >
        <span
          className={sample + ' size-[var(--space-6)] bg-[var(--static-white)]'}
          style={{ boxShadow: value }}
        />
      </span>
    )
  return (
    <span
      aria-hidden
      className={
        sample + ' size-[var(--space-5)] overflow-hidden border border-[var(--divider-default)]'
      }
      style={{
        backgroundImage:
          'conic-gradient(var(--bg-gray-active) 25%, var(--bg-white-default) 0 50%, var(--bg-gray-active) 0 75%, var(--bg-white-default) 0)',
        backgroundSize: 'var(--space-2) var(--space-2)',
      }}
    >
      <span className="block size-full" style={{ background: value }} />
    </span>
  )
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
        const [light, dark] = await Promise.all(
          MODES.map((item) => readThemeTokens(TOKEN_NAMES, item))
        )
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
      timer = setTimeout(() => {
        void refresh()
      }, 100)
    })
    observer.observe(document.head, { childList: true, subtree: true, characterData: true })
    return () => {
      ++version
      clearTimeout(timer)
      observer.disconnect()
    }
  }, [])
  const term = query.trim().toLocaleLowerCase()
  const currentValues = values?.[mode]
  const baseNames = (base: string): string =>
    base
      .split(' / ')
      .map((name) => {
        const cssName = '--' + name.replace(/^iconsize-/, 'icon-')
        return values?.light[cssName] ? cssName : name
      })
      .join(' / ')
  return (
    <Page
      className="h-screen overflow-y-auto bg-[var(--bg-page)] text-[var(--text-primary)]"
      data-testid="color-management"
      data-token-theme={mode}
      style={currentValues && ({ ...currentValues, colorScheme: mode } as CSSProperties)}
    >
      <PageHeader
        title={
          <span className="flex items-center gap-[var(--space-3)]">
            <Palette aria-hidden className="size-[var(--icon-10)]" />
            {translate('materialsColors')}
          </span>
        }
        description={translate('colorsDescription')}
      />
      <Tabs value={activeTab} onValueChange={setActiveTab} className="min-w-0">
        <div className="flex flex-wrap items-center justify-between gap-[var(--space-3)]">
          <TabsList aria-label={translate('materialsColors')}>
            {TABS.map(([tab, label]) => (
              <TabsTrigger key={tab} value={tab}>
                {translate(label)}
              </TabsTrigger>
            ))}
          </TabsList>
          <div
            role="group"
            aria-label={translate('tokensTheme')}
            className="ml-auto flex gap-[var(--space-1)]"
          >
            {MODES.map((item) => (
              <Button
                key={item}
                variant={mode === item ? 'secondary' : 'ghost'}
                size="sm"
                aria-pressed={mode === item}
                onClick={() => setMode(item)}
              >
                {translate(item)}
              </Button>
            ))}
          </div>
        </div>
        <div className="my-[var(--space-4)]">
          <SearchBox
            aria-label={translate('colorsSearch')}
            placeholder={translate('colorsSearch')}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
        {state !== 'ready' && (
          <p role="status">
            {translate(state === 'loading' ? 'colorsLoading' : 'colorsLoadError')}
          </p>
        )}
        {TABS.map(([tab]) => {
          if (tab !== activeTab || !currentValues) return <TabsContent key={tab} value={tab} />
          const groups = TOKEN_GROUPS.filter((group) => group.tab === tab)
            .map((group) => ({
              ...group,
              rows: group.rows.filter((row) => {
                const shadow = LAYERED_SHADOWS.get(row.names[0])
                return [
                  row.names.join(' '),
                  row.base,
                  baseNames(row.base),
                  row.description,
                  translate(group.label),
                  ...(shadow
                    ? [
                        translate('shadowLevelNumber', { level: shadow.level }),
                        translate(shadow.label),
                        translate(shadow.usage),
                        translate(shadow.directionLabel),
                      ]
                    : []),
                  ...MODES.flatMap((item) => row.names.map((name) => values?.[item][name] ?? '')),
                ]
                  .join(' ')
                  .toLocaleLowerCase()
                  .includes(term)
              }),
            }))
            .filter((group) => group.rows.length)
          const matchingShadows = new Set(
            groups
              .find((group) => group.label === 'tokensShadow')
              ?.rows.flatMap((row) => row.names)
              .filter((name) => LAYERED_SHADOWS.has(name))
          )
          return (
            <TabsContent key={tab} value={tab}>
              <PageBody>
                {groups.map((group) => {
                  const isShadow = group.label === 'tokensShadow'
                  const rows = isShadow
                    ? group.rows.filter((row) => !matchingShadows.has(row.names[0]))
                    : group.rows
                  return (
                    <PageSection key={group.label} title={translate(group.label)}>
                      {isShadow && matchingShadows.size > 0 && (
                        <ShadowMatrix
                          matching={matchingShadows}
                          values={currentValues}
                          translate={translate}
                        />
                      )}
                      {rows.length > 0 && (
                        <Table
                          density="compact"
                          className="w-full table-fixed [overflow-wrap:anywhere]"
                          aria-label={translate(isShadow ? 'shadowOther' : group.label)}
                        >
                          {isShadow && (
                            <TableCaption className="[caption-side:top]!">
                              {translate('shadowOther')}
                            </TableCaption>
                          )}
                          <TableHeader className="bg-[var(--other-overlay-1)]">
                            <TableRow>
                              <TableHead className="w-1/4">{translate('colorsVariable')}</TableHead>
                              <TableHead className="w-1/6">{translate('colorsBase')}</TableHead>
                              <TableHead className="w-1/4">
                                {tab === 'color'
                                  ? translate(
                                      mode === 'light' ? 'tokensLightValue' : 'tokensDarkValue'
                                    )
                                  : translate('colorsValue')}
                              </TableHead>
                              <TableHead>{translate('colorsUsage')}</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {rows.map((row) => {
                              const resolved = row.names.map((name) => currentValues[name])
                              const defined = resolved.every(Boolean)
                              return (
                                <TableRow
                                  key={row.names.join(' ')}
                                  data-testid={'color-' + row.names[0]}
                                >
                                  <TableCell className="group/token-name">
                                    <div className="flex items-center gap-[var(--space-2)]">
                                      {defined && <Preview group={group.label} values={resolved} />}
                                      <div className="min-w-0">
                                        {row.names.map((name) => {
                                          const confirmed =
                                            values?.light[name] || values?.dark[name]
                                          return (
                                            <div
                                              className="flex items-center gap-[var(--space-1)]"
                                              key={name}
                                            >
                                              <code className="min-w-0">
                                                {confirmed
                                                  ? name
                                                  : name + ' · ' + translate('tokensUnverified')}
                                              </code>
                                              {confirmed && (
                                                <TokenCopy
                                                  className="shrink-0 opacity-0 group-hover/token-name:opacity-[var(--opacity-full)] group-focus-within/token-name:opacity-[var(--opacity-full)] [@media(hover:none)]:opacity-[var(--opacity-full)]"
                                                  name={name}
                                                  translate={translate}
                                                />
                                              )}
                                            </div>
                                          )
                                        })}
                                      </div>
                                    </div>
                                  </TableCell>
                                  <TableCell>
                                    <code>{baseNames(row.base) || '—'}</code>
                                  </TableCell>
                                  <TableCell data-color-value>
                                    {defined
                                      ? resolved.map((value, index) => (
                                          <code className="block" key={row.names[index]}>
                                            {value}
                                          </code>
                                        ))
                                      : translate('colorsMissing')}
                                  </TableCell>
                                  <TableCell lang={row.description ? 'zh' : undefined}>
                                    {row.description || '—'}
                                  </TableCell>
                                </TableRow>
                              )
                            })}
                          </TableBody>
                        </Table>
                      )}
                    </PageSection>
                  )
                })}
                {groups.length === 0 && <p role="status">{translate('colorsEmpty')}</p>}
              </PageBody>
            </TabsContent>
          )
        })}
      </Tabs>
    </Page>
  )
}
