import { useState, type ReactNode } from 'react'
import { RotateCw } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import {
  Button,
  NavigationButton,
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
  type ButtonSize,
  type ButtonVariant,
} from '../ui'
import { instanceCode, type SceneReference } from './Scene'
import {
  bilingualTitle,
  ExampleCategories,
  ExampleChoice,
  ExampleCompositions,
  ExampleControls,
  ExampleGrid,
} from './Example'

const BUTTON_LABELS = {
  primary: 'buttonPreview.labels.primary',
  secondary: 'buttonPreview.labels.secondary',
  neutral: 'buttonPreview.labels.neutral',
  outline: 'buttonPreview.labels.outline',
  ghost: 'buttonPreview.labels.ghost',
  destructive: 'buttonPreview.labels.destructive',
  warning: 'buttonPreview.labels.warning',
  icon: 'buttonPreview.labels.icon',
  multiline: 'buttonPreview.labels.multiline',
  dropzone: 'buttonPreview.labels.dropzone',
  navigation: 'buttonPreview.labels.navigation',
} as const
const BUTTON_DESCRIPTIONS = {
  primary: 'buttonPreview.descriptions.primary',
  secondary: 'buttonPreview.descriptions.secondary',
  neutral: 'buttonPreview.descriptions.neutral',
  outline: 'buttonPreview.descriptions.outline',
  ghost: 'buttonPreview.descriptions.ghost',
  destructive: 'buttonPreview.descriptions.destructive',
  warning: 'buttonPreview.descriptions.warning',
  icon: 'buttonPreview.descriptions.icon',
  multiline: 'buttonPreview.descriptions.multiline',
  dropzone: 'buttonPreview.descriptions.dropzone',
  navigation: 'buttonPreview.descriptions.navigation',
} as const
const BUTTON_SIZES = {
  xs: 'buttonPreview.sizeLabels.xs',
  sm: 'buttonPreview.sizeLabels.sm',
  md: 'buttonPreview.sizeLabels.md',
  standard: 'buttonPreview.sizeLabels.standard',
  lg: 'buttonPreview.sizeLabels.lg',
} as const
const BUTTON_STATES = {
  normal: 'buttonPreview.stateLabels.normal',
  disabled: 'buttonPreview.stateLabels.disabled',
  loading: 'buttonPreview.stateLabels.loading',
} as const

const VARIANTS = [
  'primary',
  'secondary',
  'neutral',
  'outline',
  'ghost',
  'destructive',
  'warning',
  'icon',
  'multiline',
  'dropzone',
  'navigation',
] as const
type ButtonScene = (typeof VARIANTS)[number]
type ButtonState = 'normal' | 'disabled' | 'loading'
const SIZES = ['xs', 'sm', 'md', 'standard', 'lg'] as const
type PreviewSize = (typeof SIZES)[number]
const APPEARANCE: Record<ButtonScene, ButtonVariant> = {
  primary: 'primary',
  secondary: 'secondary',
  neutral: 'tertiary',
  outline: 'outline',
  ghost: 'ghost',
  destructive: 'destructive',
  warning: 'warning',
  icon: 'icon',
  multiline: 'outline',
  dropzone: 'dropzone',
  navigation: 'primary',
}

const BUTTON_PAIRS = [
  {
    id: 'primarySecondary',
    nameKey: 'detail.combinationNames.primarySecondary',
    usageKey: 'detail.combinationUsage.primarySecondary',
    variants: ['secondary', 'primary'],
    labels: ['detail.save', 'detail.submit'],
  },
  {
    id: 'normalPrimary',
    nameKey: 'detail.combinationNames.normalPrimary',
    usageKey: 'detail.combinationUsage.normalPrimary',
    variants: ['tertiary', 'primary'],
    labels: ['detail.download', 'detail.newProject'],
  },
  {
    id: 'ghostPrimary',
    nameKey: 'detail.combinationNames.ghostPrimary',
    usageKey: 'detail.combinationUsage.ghostPrimary',
    variants: ['ghost', 'primary'],
    labels: ['detail.cancel', 'detail.confirm'],
  },
  {
    id: 'dangerPair',
    nameKey: 'detail.combinationNames.dangerPair',
    usageKey: 'detail.combinationUsage.dangerPair',
    variants: ['outline', 'destructive'],
    labels: ['detail.cancel', 'detail.delete'],
  },
] as const

export function ButtonPair({ id }: { id: (typeof BUTTON_PAIRS)[number]['id'] }): ReactNode {
  const { t } = useTranslation('examples')
  const pair = BUTTON_PAIRS.find((pair) => pair.id === id)!
  return (
    <div className="flex flex-wrap items-center justify-center gap-[var(--vds-space-2)]">
      {pair.variants.map((variant, index) => (
        <Button key={variant} variant={variant}>
          {t(pair.labels[index])}
        </Button>
      ))}
    </div>
  )
}

export function ButtonSample({
  scene = 'primary',
  size = 'standard',
  state = 'normal',
  withIcon = false,
}: {
  scene?: ButtonScene
  size?: PreviewSize
  state?: ButtonState
  withIcon?: boolean
}): ReactNode {
  const { t } = useTranslation('examples')
  const props = {
    size: size as ButtonSize,
    disabled: state === 'disabled',
    loading: state === 'loading',
    icon: withIcon ? <RotateCw /> : undefined,
  }
  const label =
    scene === 'destructive'
      ? t('buttonPreview.actions.delete')
      : scene === 'warning'
        ? t('buttonPreview.actions.pause')
        : t('buttonPreview.actions.save')
  return (
    <div
      className="flex min-w-0 flex-wrap items-center justify-center gap-[var(--vds-space-3)]"
      data-testid="button-sample"
      data-variant={scene}
      data-size={size}
      data-state={state}
      data-with-icon={withIcon}
    >
      {scene === 'icon' ? (
        <>
          <Button
            {...props}
            variant="icon"
            icon={<RotateCw />}
            aria-label={t('elements.refresh')}
          />
          <Button
            {...props}
            variant="ghostIcon"
            icon={<RotateCw />}
            aria-label={t('elements.refresh')}
          />
        </>
      ) : scene === 'multiline' ? (
        <Button {...props} size="content" variant="outline">
          <span>
            {t('buttonPreview.actions.report')}
            <br />
            {t('buttonPreview.actions.reportHelp')}
          </span>
        </Button>
      ) : scene === 'dropzone' ? (
        <Button {...props} size="content" variant="dropzone" className="min-h-24 min-w-48 flex-col">
          <span>{t('buttonPreview.actions.choose')}</span>
          <span className="text-[length:var(--vds-font-body-lv1)] text-[var(--vds-text-secondary)]">
            {t('buttonPreview.actions.chooseHelp')}
          </span>
        </Button>
      ) : scene === 'navigation' ? (
        <NavigationButton
          disabled={state === 'disabled'}
          className="w-[var(--vds-project-selector-width)]"
          label={t('elements.long')}
          title={t('elements.long')}
        />
      ) : (
        <Button {...props} variant={APPEARANCE[scene]}>
          {label}
        </Button>
      )}
    </div>
  )
}

export function ButtonScenes({ reference }: { reference?: SceneReference }): ReactNode {
  const { t } = useTranslation('examples')
  const [dimension, setDimension] = useState('appearance')
  const [size, setSize] = useState<PreviewSize>('standard')
  const [state, setState] = useState<ButtonState>('normal')
  const [revision, setRevision] = useState(0)
  const appearances = VARIANTS.slice(0, 7)
  const content = [
    { id: 'text', scene: 'primary', withIcon: false, labelKey: 'buttonPreview.labels.text' },
    { id: 'iconText', scene: 'primary', withIcon: true, labelKey: 'buttonPreview.labels.iconText' },
    { id: 'navigation', scene: 'navigation', withIcon: false, labelKey: BUTTON_LABELS.navigation },
  ] as const
  const variants =
    dimension === 'appearance'
      ? appearances.map((scene) => ({
          id: scene,
          scene,
          withIcon: false,
          labelKey: BUTTON_LABELS[scene],
        }))
      : content
  return (
    <div className="grid min-w-0 gap-[var(--vds-space-5)]">
      <ExampleCategories
        label={t('detail.classification')}
        value={dimension}
        onChange={setDimension}
        options={[
          { value: 'appearance', label: t('detail.appearance') },
          { value: 'content', label: t('detail.content') },
        ]}
      >
        <ExampleControls
          onReset={() => {
            setSize('standard')
            setState('normal')
            setRevision((value) => value + 1)
          }}
        >
          <ExampleChoice
            label={t('buttonPreview.controls.size')}
            value={size}
            options={SIZES.map((value) => ({ value, label: t(BUTTON_SIZES[value]) }))}
            onChange={(value) => setSize(SIZES.find((item) => item === value) ?? 'standard')}
          />
          <div className="flex items-center gap-[var(--vds-space-2)]">
            <span>{t('buttonPreview.controls.state')}</span>
            <Select
              size="sm"
              value={state}
              onValueChange={(value) =>
                setState(value === 'disabled' || value === 'loading' ? value : 'normal')
              }
            >
              <SelectTrigger aria-label={t('buttonPreview.controls.state')}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {Object.entries(BUTTON_STATES).map(([value, key]) => (
                  <SelectItem key={value} value={value}>
                    {t(key)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </ExampleControls>
        <ExampleGrid
          examples={variants.map((item) => {
            const scene = item.scene as ButtonScene
            const actualState = scene === 'navigation' && state === 'loading' ? 'normal' : state
            const title = bilingualTitle(t(item.labelKey), t(item.labelKey, { lng: 'en' }))
            const code = instanceCode('ButtonSample', './Buttons', {
              scene,
              size,
              state: actualState,
              withIcon: item.withIcon,
            })
            return {
              id: item.id,
              title,
              description: t(
                item.id === 'text'
                  ? 'buttonPreview.descriptions.text'
                  : item.id === 'iconText'
                    ? 'buttonPreview.descriptions.iconText'
                    : BUTTON_DESCRIPTIONS[scene]
              ),
              code,
              reference: reference?.(() => [title], code),
              preview: (
                <ButtonSample
                  key={revision}
                  scene={scene}
                  size={size}
                  state={actualState}
                  withIcon={item.withIcon}
                />
              ),
            }
          })}
        />
      </ExampleCategories>
      <ExampleCompositions
        examples={BUTTON_PAIRS.map((pair) => {
          const title = t(pair.nameKey)
          const code = instanceCode('ButtonPair', './Buttons', { id: pair.id })
          return {
            id: pair.id,
            title,
            description: t(pair.usageKey),
            code,
            reference: reference?.(() => [title], code),
            preview: <ButtonPair id={pair.id} />,
          }
        })}
      />
    </div>
  )
}
