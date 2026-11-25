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
  Switch,
  Label,
  type ButtonSize,
  type ButtonVariant,
} from '../ui'
import { Scene, instanceCode, type SceneReference } from './Scene'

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
        <>
          <Button {...props} className="max-w-[220px]">
            {t('elements.long')}
          </Button>
          <NavigationButton
            disabled={state === 'disabled'}
            className="w-[var(--vds-project-selector-width)]"
            label={t('elements.long')}
          />
        </>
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
  const [scene, setScene] = useState<ButtonScene>('primary')
  const [size, setSize] = useState<PreviewSize>('standard')
  const [state, setState] = useState<ButtonState>('normal')
  const [withIcon, setWithIcon] = useState(false)
  const states =
    scene === 'navigation'
      ? (['normal', 'disabled'] as const)
      : (['normal', 'disabled', 'loading'] as const)
  return (
    <Scene
      tabsInHeader
      controls={
        <div
          role="group"
          aria-label={t('buttonPreview.variants')}
          className="flex flex-wrap gap-[var(--vds-space-2)]"
        >
          {VARIANTS.map((value) => (
            <Button
              key={value}
              size="sm"
              variant={value === scene ? 'primary' : 'outline'}
              aria-pressed={value === scene}
              onClick={() => {
                setScene(value)
                setState('normal')
              }}
            >
              {t(BUTTON_LABELS[value])}
            </Button>
          ))}
        </div>
      }
      options={
        <div
          className="flex flex-wrap items-end gap-[var(--vds-space-4)]"
          data-testid="button-options"
        >
          {scene !== 'multiline' && scene !== 'dropzone' && (
            <div className="grid gap-[var(--vds-space-2)]">
              <Label>{t('buttonPreview.controls.size')}</Label>
              <Select
                value={size}
                onValueChange={(value) =>
                  setSize(SIZES.find((item) => item === value) ?? 'standard')
                }
              >
                <SelectTrigger aria-label={t('buttonPreview.controls.size')}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {SIZES.map((value) => (
                    <SelectItem key={value} value={value}>
                      {t(BUTTON_SIZES[value])}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          <div className="grid gap-[var(--vds-space-2)]">
            <Label>{t('buttonPreview.controls.state')}</Label>
            <Select
              value={state}
              onValueChange={(value) =>
                setState(value === 'disabled' || value === 'loading' ? value : 'normal')
              }
            >
              <SelectTrigger aria-label={t('buttonPreview.controls.state')}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {states.map((value) => (
                  <SelectItem key={value} value={value}>
                    {t(BUTTON_STATES[value])}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {scene !== 'icon' && scene !== 'navigation' && (
            <Label className="flex items-center gap-[var(--vds-space-2)]">
              <Switch
                checked={withIcon}
                onCheckedChange={setWithIcon}
                aria-label={t('buttonPreview.controls.icon')}
              />
              {t('buttonPreview.controls.icon')}
            </Label>
          )}
        </div>
      }
      description={t(BUTTON_DESCRIPTIONS[scene])}
      label={t(BUTTON_LABELS[scene])}
      code={instanceCode('ButtonSample', './Buttons', { scene, size, state, withIcon })}
      reference={reference}
      onReset={() => {
        setSize('standard')
        setState('normal')
        setWithIcon(false)
      }}
      testId="button-variant-stage"
      stageClassName="!min-h-80"
    >
      <ButtonSample scene={scene} size={size} state={state} withIcon={withIcon} />
    </Scene>
  )
}
