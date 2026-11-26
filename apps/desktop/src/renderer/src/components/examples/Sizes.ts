import type { TFunction } from 'i18next'

const GRADE_KEYS = {
  xs: 'sizeStandard.xs',
  s: 'sizeStandard.s',
  m: 'sizeStandard.m',
  l: 'sizeStandard.l',
  xl: 'sizeStandard.xl',
  xxl: 'sizeStandard.xxl',
  xxxl: 'sizeStandard.xxxl',
  xxxxl: 'sizeStandard.xxxxl',
} as const
type Grade = keyof typeof GRADE_KEYS
type Step = readonly [Grade, number]

/** Presentation aliases only. Legacy component props remain unchanged. */
export const SIZE_SCALES = {
  control: { xs: ['s', 24], sm: ['m', 28], md: ['l', 32], standard: ['xl', 36], lg: ['xxl', 40] },
  avatar: {
    xs: ['xs', 20],
    sm: ['s', 24],
    md: ['m', 28],
    lg: ['l', 32],
    xl: ['xl', 36],
    xxl: ['xxl', 40],
  },
  mark: { sm: ['xs', 20], md: ['s', 24] },
  glyph: {
    '12': ['s', 12],
    '14': ['m', 14],
    '16': ['l', 16],
    '20': ['xl', 20],
    '24': ['xxl', 24],
    '32': ['xxxl', 32],
    '48': ['xxxxl', 48],
  },
  loading: { sm: ['m', 14], md: ['l', 16] },
  skeleton: { sm: ['s', 16], md: ['m', 24] },
  checkbox: { sm: ['s', 12], md: ['l', 16] },
  typography: { small: ['s', 12], medium: ['m', 14], large: ['l', 16] },
  breadcrumb: { small: ['m', 14], large: ['l', 16] },
  textarea: { sm: ['s', 60], standard: ['m', 120] },
  dialog: { sm: ['s', 360], md: ['m', 480], lg: ['l', 640], max: ['xl', 960] },
} as const satisfies Record<string, Record<string, Step>>

export function sizeOptions(
  t: TFunction<'examples'>,
  scale: keyof typeof SIZE_SCALES,
  values?: readonly string[]
): { value: string; label: string; hint: string }[] {
  const steps: Readonly<Record<string, Step>> = SIZE_SCALES[scale]
  return (values ?? Object.keys(steps)).map((value) => {
    const [grade, pixels] = steps[value]
    return {
      value,
      label: t(GRADE_KEYS[grade]),
      hint: `${pixels}px`,
    }
  })
}
