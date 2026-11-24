import { useState, type ReactNode } from 'react'
import { RotateCw, Link2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import {
  Button,
  IconButton,
  Link,
  Badge,
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
  CardFooter,
  ProgressBar,
  Alert,
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
  Label,
  type IconButtonProps,
} from '../ui'
import { IconFont } from '../primitive/Iconfont'
import { Scene, instanceCode, type SceneReference } from './Scene'

export const GENERAL_SCENES = {
  'icon-button': ['primary', 'secondary', 'neutral', 'ghost'],
  link: ['text', 'icon', 'external', 'long'],
  'icon-font': ['semantic', 'buttons'],
  theme: ['light', 'dark'],
  'token-swatches': ['all', 'brand', 'success', 'warning', 'error', 'help'],
} as const
export type GeneralKind = keyof typeof GENERAL_SCENES
type IconButtonSize = NonNullable<IconButtonProps['size']>
type GeneralScene = (typeof GENERAL_SCENES)[GeneralKind][number]
const GENERAL_VARIANTS = [
  {
    id: 'primary',
    labelKey: 'generalPreview.labels.primary',
    descriptionKey: 'generalPreview.descriptions.primary',
  },
  {
    id: 'secondary',
    labelKey: 'generalPreview.labels.secondary',
    descriptionKey: 'generalPreview.descriptions.secondary',
  },
  {
    id: 'neutral',
    labelKey: 'generalPreview.labels.neutral',
    descriptionKey: 'generalPreview.descriptions.neutral',
  },
  {
    id: 'ghost',
    labelKey: 'generalPreview.labels.ghost',
    descriptionKey: 'generalPreview.descriptions.ghost',
  },
  {
    id: 'text',
    labelKey: 'generalPreview.labels.text',
    descriptionKey: 'generalPreview.descriptions.text',
  },
  {
    id: 'icon',
    labelKey: 'generalPreview.labels.icon',
    descriptionKey: 'generalPreview.descriptions.icon',
  },
  {
    id: 'external',
    labelKey: 'generalPreview.labels.external',
    descriptionKey: 'generalPreview.descriptions.external',
  },
  {
    id: 'long',
    labelKey: 'generalPreview.labels.long',
    descriptionKey: 'generalPreview.descriptions.long',
  },
  {
    id: 'semantic',
    labelKey: 'generalPreview.labels.semantic',
    descriptionKey: 'generalPreview.descriptions.semantic',
  },
  {
    id: 'buttons',
    labelKey: 'generalPreview.labels.buttons',
    descriptionKey: 'generalPreview.descriptions.buttons',
  },
  {
    id: 'light',
    labelKey: 'generalPreview.labels.light',
    descriptionKey: 'generalPreview.descriptions.light',
  },
  {
    id: 'dark',
    labelKey: 'generalPreview.labels.dark',
    descriptionKey: 'generalPreview.descriptions.dark',
  },
  {
    id: 'all',
    labelKey: 'generalPreview.labels.all',
    descriptionKey: 'generalPreview.descriptions.all',
  },
  {
    id: 'brand',
    labelKey: 'generalPreview.labels.brand',
    descriptionKey: 'generalPreview.descriptions.brand',
  },
  {
    id: 'success',
    labelKey: 'generalPreview.labels.success',
    descriptionKey: 'generalPreview.descriptions.success',
  },
  {
    id: 'warning',
    labelKey: 'generalPreview.labels.warning',
    descriptionKey: 'generalPreview.descriptions.warning',
  },
  {
    id: 'error',
    labelKey: 'generalPreview.labels.error',
    descriptionKey: 'generalPreview.descriptions.error',
  },
  {
    id: 'help',
    labelKey: 'generalPreview.labels.help',
    descriptionKey: 'generalPreview.descriptions.help',
  },
] as const
function generalVariant(id: GeneralScene) {
  return GENERAL_VARIANTS.find((item) => item.id === id) ?? GENERAL_VARIANTS[0]
}
const COLOR_SWATCHES = [
  { id: 'brand', labelKey: 'generalPreview.colors.brand', className: 'bg-[var(--vds-brand-6)]' },
  {
    id: 'success',
    labelKey: 'generalPreview.colors.success',
    className: 'bg-[var(--vds-success-6)]',
  },
  {
    id: 'warning',
    labelKey: 'generalPreview.colors.warning',
    className: 'bg-[var(--vds-warning-6)]',
  },
  { id: 'error', labelKey: 'generalPreview.colors.error', className: 'bg-[var(--vds-error-6)]' },
  { id: 'help', labelKey: 'generalPreview.colors.help', className: 'bg-[var(--vds-help-6)]' },
] as const

const GENERAL_SIZES = {
  mini: 'generalPreview.sizes.mini',
  xs: 'generalPreview.sizes.xs',
  sm: 'generalPreview.sizes.sm',
  md: 'generalPreview.sizes.md',
  lg: 'generalPreview.sizes.lg',
} as const
const GENERAL_STATES = {
  normal: 'generalPreview.states.normal',
  disabled: 'generalPreview.states.disabled',
  loading: 'generalPreview.states.loading',
  selected: 'generalPreview.states.selected',
} as const

const ICON_SIZES = ['mini', 'xs', 'sm', 'md', 'lg'] as const
const STATES = ['normal', 'disabled', 'loading', 'selected'] as const
type GeneralState = (typeof STATES)[number]
const URL =
  'https://example.com/research?query=long-address-without-spaces-and-with-original-query-parameters&source=component-preview#result'

export function GeneralSample({
  kind,
  scene,
  size = 'md',
  state = 'normal',
}: {
  kind: GeneralKind
  scene: GeneralScene
  size?: IconButtonSize
  state?: GeneralState
}): ReactNode {
  const { t } = useTranslation('examples')
  if (kind === 'icon-button')
    return (
      <div className="flex items-center justify-center" data-testid="general-sample">
        <IconButton
          size={size}
          variant={
            scene === 'neutral'
              ? 'tertiary'
              : scene === 'secondary'
                ? 'secondary'
                : scene === 'ghost'
                  ? 'ghost'
                  : 'primary'
          }
          disabled={state === 'disabled'}
          loading={state === 'loading'}
          aria-pressed={state === 'selected'}
          icon={
            scene === 'neutral' || state === 'selected' ? (
              <IconFont type="line-operation-add" />
            ) : (
              <RotateCw />
            )
          }
          label={t(
            state === 'selected'
              ? 'elements.iconSelected'
              : scene === 'neutral'
                ? 'elements.iconAction'
                : 'elements.refresh'
          )}
        />
      </div>
    )
  if (kind === 'link')
    return (
      <div className="min-w-0" data-testid="general-sample">
        <Link
          href={scene === 'external' ? 'https://example.com/' : scene === 'long' ? URL : '#link'}
          target={scene === 'external' ? '_blank' : undefined}
          disabled={state === 'disabled'}
          icon={scene === 'icon' ? <Link2 /> : undefined}
        >
          {scene === 'long'
            ? URL
            : t(
                scene === 'external'
                  ? 'link.newTab'
                  : scene === 'icon'
                    ? 'link.icon'
                    : 'link.default'
              )}
        </Link>
      </div>
    )
  if (kind === 'icon-font')
    return scene === 'buttons' ? (
      <div className="flex flex-wrap gap-[var(--vds-space-2)]" data-testid="general-sample">
        <Button icon={<IconFont type="line-tool-appendix" />}>{t('attachments.add')}</Button>
        <Button icon={<IconFont type="line-operation-filter-shape" />} variant="outline">
          {t('attachments.filter')}
        </Button>
        <Button icon={<IconFont type="line-tool-setting" />} variant="secondary">
          {t('attachments.settings')}
        </Button>
      </div>
    ) : (
      <div className="flex flex-wrap gap-[var(--vds-space-3)]" data-testid="general-sample">
        <span className="grid size-12 place-items-center rounded-[var(--vds-radius-4)] bg-[var(--vds-surface-muted)] text-[var(--vds-text-primary)]">
          <IconFont type="line-tool-setting" className="text-[length:calc(var(--vds-icon-6)*2)]" />
        </span>
        <span className="grid size-12 place-items-center rounded-[var(--vds-radius-4)] bg-[var(--vds-help-light-bg-default)] text-[var(--vds-help-text-primary)]">
          <IconFont type="a-line-status-help" className="text-[length:calc(var(--vds-icon-6)*2)]" />
        </span>
        <span className="grid size-12 place-items-center rounded-[var(--vds-radius-4)] bg-[var(--vds-success-light-bg-default)] text-[var(--vds-success-text-primary)]">
          <IconFont
            type="line-operation-select"
            className="text-[length:calc(var(--vds-icon-6)*2)]"
          />
        </span>
        <span className="grid size-12 place-items-center rounded-[var(--vds-radius-4)] bg-[var(--vds-warning-light-bg-default)] text-[var(--vds-warning-text-primary)]">
          <IconFont type="line-tool-flash" className="text-[length:calc(var(--vds-icon-6)*2)]" />
        </span>
      </div>
    )
  if (kind === 'theme')
    return (
      <div data-testid="general-sample">
        <div className="grid gap-[var(--vds-space-4)]">
          <div
            className="grid gap-[var(--vds-space-5)] rounded-[var(--vds-radius-4)] border border-[var(--vds-border-default)] bg-[var(--vds-bg-page)] p-[var(--vds-space-5)] text-[var(--vds-text-primary)] shadow-[var(--vds-shadow-1-center)]"
            data-theme={scene}
          >
            <div className="grid gap-[var(--vds-space-2)]">
              <Badge variant="brand">{t(scene === 'dark' ? 'theme.dark' : 'theme.light')}</Badge>
              <h3 className="m-0 text-[length:var(--vds-font-title)] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-title)] text-[var(--vds-text-primary)]">
                {t('theme.title')}
              </h3>
              <p className="m-0 max-w-2xl text-[length:var(--vds-font-body-lv2)] leading-[var(--vds-lh-body-lv2)] text-[var(--vds-text-secondary)]">
                {t('theme.description')}
              </p>
            </div>

            <div className="grid grid-cols-3 gap-[var(--vds-space-3)] max-[960px]:grid-cols-1">
              <Card>
                <CardHeader>
                  <CardTitle>{t('theme.workspace')}</CardTitle>
                  <CardDescription>{t('theme.colors')}</CardDescription>
                </CardHeader>
                <CardContent>
                  <div className="grid gap-[var(--vds-space-2)]">
                    <ProgressBar label={t('theme.sync')} value={68} />
                    <Alert
                      description={t('theme.applied')}
                      title={t('theme.healthy')}
                      tone="success"
                    />
                  </div>
                </CardContent>
                <CardFooter>
                  <Button size="sm">{t('theme.primary')}</Button>
                  <Button size="sm" variant="secondary">
                    {t('theme.secondary')}
                  </Button>
                </CardFooter>
              </Card>

              <div className="grid content-start gap-[var(--vds-space-3)] rounded-[var(--vds-radius-4)] border border-[var(--vds-border-default)] bg-[var(--vds-bg-white-default)] p-[var(--vds-space-4)]">
                <h4 className="m-0 text-[length:var(--vds-font-body-lv1)] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-body-lv1)] text-[var(--vds-text-primary)]">
                  {t('theme.semantic')}
                </h4>
                <div className="flex min-w-0 flex-wrap gap-[var(--vds-space-2)]">
                  <Badge variant="brand">{t('generalPreview.colors.brand')}</Badge>
                  <Badge variant="success">{t('generalPreview.colors.success')}</Badge>
                  <Badge variant="warning">{t('generalPreview.colors.warning')}</Badge>
                  <Badge variant="danger">{t('generalPreview.colors.error')}</Badge>
                </div>
              </div>

              <div className="grid content-start gap-[var(--vds-space-3)] rounded-[var(--vds-radius-4)] border border-[var(--vds-border-default)] bg-[var(--vds-bg-white-default)] p-[var(--vds-space-4)]">
                <h4 className="m-0 text-[length:var(--vds-font-body-lv1)] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-body-lv1)] text-[var(--vds-text-primary)]">
                  {t('theme.palette')}
                </h4>
                <div className="grid grid-cols-4 gap-[var(--vds-space-2)]">
                  <span className="min-h-10 rounded-[var(--vds-radius-3)] border border-[var(--vds-border-default)] bg-[var(--vds-bg-white-default)]" />
                  <span className="min-h-10 rounded-[var(--vds-radius-3)] bg-[var(--vds-bg-gray-default)]" />
                  <span className="min-h-10 rounded-[var(--vds-radius-3)] bg-[var(--vds-brand-bg-default)]" />
                  <span className="min-h-10 rounded-[var(--vds-radius-3)] bg-[var(--vds-brand-light-bg-default)]" />
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    )
  return (
    <div
      data-testid="general-sample"
      className="grid grid-cols-5 gap-[var(--vds-space-2)] max-[860px]:grid-cols-2"
    >
      {COLOR_SWATCHES.filter((item) => scene === 'all' || item.id === scene).map((item) => (
        <div
          key={item.id}
          className={`grid min-h-14 place-items-end rounded-[var(--vds-radius-3)] p-[var(--vds-space-2)] text-[length:var(--vds-font-caption)] text-[var(--vds-static-white)] ${item.className}`}
        >
          {t(item.labelKey)}
        </div>
      ))}
    </div>
  )
}

export function GeneralScenes({
  kind,
  reference,
}: {
  kind: GeneralKind
  reference?: SceneReference
}): ReactNode {
  const { t } = useTranslation('examples')
  const [scene, setScene] = useState<GeneralScene>(GENERAL_SCENES[kind][0])
  const [size, setSize] = useState<IconButtonSize>('md')
  const [state, setState] = useState<GeneralState>('normal')
  const states =
    kind === 'link' ? STATES.slice(0, 2) : scene === 'ghost' ? STATES : STATES.slice(0, 3)
  return (
    <Scene
      tabsInHeader
      controls={
        <div
          role="group"
          aria-label={t('generalPreview.variants')}
          className="flex flex-wrap gap-[var(--vds-space-2)]"
        >
          {GENERAL_SCENES[kind].map((value) => (
            <Button
              key={value}
              size="sm"
              variant={scene === value ? 'primary' : 'outline'}
              aria-pressed={scene === value}
              onClick={() => {
                setScene(value)
                if (value !== 'ghost' && state === 'selected') setState('normal')
              }}
            >
              {t(generalVariant(value).labelKey)}
            </Button>
          ))}
        </div>
      }
      description={t(generalVariant(scene).descriptionKey)}
      options={
        (kind === 'icon-button' || kind === 'link') && (
          <div className="flex flex-wrap items-end gap-[var(--vds-space-4)]">
            {kind === 'icon-button' && (
              <div className="grid gap-[var(--vds-space-2)]">
                <Label>{t('buttonPreview.controls.size')}</Label>
                <Select
                  value={size}
                  onValueChange={(value) =>
                    setSize(ICON_SIZES.find((item) => item === value) ?? 'md')
                  }
                >
                  <SelectTrigger aria-label={t('buttonPreview.controls.size')}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {ICON_SIZES.map((value) => (
                      <SelectItem key={value} value={value}>
                        {t(GENERAL_SIZES[value])}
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
                  setState(STATES.find((item) => item === value) ?? 'normal')
                }
              >
                <SelectTrigger aria-label={t('buttonPreview.controls.state')}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {states.map((value) => (
                    <SelectItem key={value} value={value}>
                      {t(GENERAL_STATES[value])}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
        )
      }
      label={t(generalVariant(scene).labelKey)}
      code={instanceCode('GeneralSample', './General', {
        kind,
        scene,
        ...(kind === 'icon-button' ? { size, state } : kind === 'link' ? { state } : {}),
      })}
      reference={reference}
      onReset={() => {
        setSize('md')
        setState('normal')
      }}
      stageClassName="!min-h-80"
    >
      <GeneralSample kind={kind} scene={scene} size={size} state={state} />
    </Scene>
  )
}
