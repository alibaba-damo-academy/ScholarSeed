export const COLOR_GROUPS = [
  'text',
  'fill',
  'line',
  'brand',
  'success',
  'notice',
  'warning',
  'error',
  'help',
  'link',
  'overlay',
  'gradient',
  'legacy',
  'other',
] as const
export type ColorGroup = (typeof COLOR_GROUPS)[number] | 'palette'
export type ColorRow = {
  name: string
  value: string
  group: Exclude<ColorGroup, 'palette'>
  bases: string[]
}

const GROUP_PATTERNS: readonly (readonly [ColorGroup, RegExp])[] = [
  [
    'legacy',
    /^--(?:legacy-|(?:bg(?:-[23])?|text|accent(?:-ink|-soft)?|hover-bg|active-(?:bg|border|text)|on-accent|sidebar-(?:divider|row-icon|surface)|border(?:-soft)?|auth-(?:muted|text)|c-(?:experience|fact|inference|opinion|tension)|desktop|icon|paper)$)/,
  ],
  ['palette', /^--(?:brand|text|line|fill|success|error|warning|notice|help)-\d+$/],
  ['overlay', /^--(?:other-|static-|bg-mask)/],
  ['gradient', /^--gradient-/],
  ['text', /^--text-/],
  ['fill', /^--(?:bg-|surface-)/],
  ['line', /^--(?:border-|divider-|icon-)/],
  ...(['brand', 'success', 'notice', 'warning', 'error', 'help', 'link'] as const).map(
    (group) => [group, new RegExp(`^--${group}(?:-|$)`)] as const
  ),
]

/** Enumerate declarations only; CSS remains the sole owner of color values. */
export function colorTokenNames(sources: readonly string[]): string[] {
  return [
    ...new Set(
      sources.flatMap((source) =>
        [...source.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/(--[\w-]+)\s*:/g)].map(
          (match) => match[1]
        )
      )
    ),
  ].sort()
}

export function colorGroup(name: string): ColorGroup {
  return GROUP_PATTERNS.find(([, pattern]) => pattern.test(name))?.[0] ?? 'other'
}

/** Missing values (including theme-only declarations) are not fabricated. */
export function readColors(
  names: readonly string[],
  read: (name: string) => string,
  accepts: (value: string) => boolean
): ColorRow[] {
  const entries = names.flatMap((name) => {
    const value = read(name).trim()
    return value && accepts(value) ? [{ name, value, group: colorGroup(name) }] : []
  })
  const palettes = entries.filter((row) => row.group === 'palette')
  return entries.flatMap((row) => {
    if (row.group === 'palette') return []
    const matches = palettes.filter(
      (base) => colorIdentity(base.value) === colorIdentity(row.value)
    )
    const family = matches.filter((base) => base.name.startsWith(`--${row.group}-`))
    return [
      {
        ...row,
        group: row.group,
        bases: (family.length ? family : matches).map((base) => base.name),
      },
    ]
  })
}

/** Equal values are a palette correspondence, not proof of a CSS alias. */
function colorIdentity(value: string): string {
  return value.toLowerCase().replace(/^#([\da-f])([\da-f])([\da-f])$/, '#$1$1$2$2$3$3')
}

export type ColorPair = Pick<ColorRow, 'name' | 'group'> & { light?: ColorRow; dark?: ColorRow }

/** Join by semantic name; preserve variables declared in only one theme. */
export function pairColors(light: readonly ColorRow[], dark: readonly ColorRow[]): ColorPair[] {
  const pairs = new Map<string, ColorPair>()
  for (const [mode, rows] of [
    ['light', light],
    ['dark', dark],
  ] as const) {
    for (const row of rows) {
      const pair = pairs.get(row.name) ?? { name: row.name, group: row.group }
      pair[mode] = row
      pairs.set(row.name, pair)
    }
  }
  return [...pairs.values()].sort((a, b) => a.name.localeCompare(b.name))
}
