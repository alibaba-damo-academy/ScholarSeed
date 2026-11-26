import { useState, type ReactNode } from 'react'
import { RotateCw } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { ParseKeys } from 'i18next'
import {
  Checkbox,
  IconButton,
  Input,
  PasswordInput,
  Radio,
  RadioGroup,
  SearchBox,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Switch,
  Textarea,
  Slider,
  Spinner,
  Skeleton,
  LoadingFallback,
  InputOTP,
  InputOTPGroup,
  InputOTPSlot,
  InputOTPSeparator,
} from '../ui'
import aiThinking from '../../assets/ai-thinking.gif'
import { ExampleChoice, ExampleControls, ExampleGrid } from './Example'
import { instanceCode, type SceneReference } from './Scene'

const FIELD_VARIANTS = {
  input: ['v1', 'v2', 'v3', 'v6', 'v7'],
  textarea: ['v0', 'v1', 'v2'],
  select: ['v0', 'v1', 'v2', 'v3'],
  checkbox: ['v0', 'v3'],
  radio: ['v0', 'v2', 'v5'],
  switch: ['v0', 'v2', 'v3'],
  slider: ['v0', 'v1', 'v2'],
  loading: ['v0', 'v2', 'v4', 'v5'],
  'input-otp': ['v0', 'v1', 'v3'],
} as const
export type FieldKind = keyof typeof FIELD_VARIANTS
type FieldState = 'normal' | 'disabled' | 'error' | 'checked' | 'disabledChecked'
type FieldSize = 'sm' | 'md' | 'standard'
const FIELD_SIZES: readonly FieldSize[] = ['sm', 'md', 'standard']
const FIELD_STATES: Record<FieldKind, readonly FieldState[]> = {
  input: ['normal', 'disabled', 'error'],
  textarea: ['normal', 'disabled', 'error'],
  select: ['normal', 'disabled', 'error'],
  checkbox: ['normal', 'checked', 'disabled', 'disabledChecked'],
  radio: ['normal', 'checked', 'disabled', 'disabledChecked'],
  switch: ['normal', 'checked', 'disabled', 'disabledChecked'],
  slider: ['normal', 'disabled'],
  loading: ['normal'],
  'input-otp': ['normal', 'disabled', 'error'],
}
const STATE_LABELS = {
  normal: 'buttonPreview.stateLabels.normal',
  disabled: 'buttonPreview.stateLabels.disabled',
  invalid: 'elements.errorState',
  checked: 'atomicPreview.checkbox.v1.label',
  disabledChecked: 'atomicPreview.switch.v5.label',
} as const
const SIZE_LABELS = {
  sm: 'atomicPreview.dimensions.small',
  md: 'atomicPreview.dimensions.standard',
  standard: 'atomicPreview.dimensions.large',
} as const

export function FieldSample({
  kind,
  variant,
  size = 'md',
  state = 'normal',
}: {
  kind: FieldKind
  variant: string
  size?: FieldSize
  state?: FieldState
}): ReactNode {
  const { t } = useTranslation('examples')
  const [checked, setChecked] = useState<boolean | 'mixed'>(
    variant === 'v3' && kind === 'checkbox'
      ? 'mixed'
      : state === 'checked' || state === 'disabledChecked'
  )
  const [selected, setSelected] = useState(
    state === 'checked' || state === 'disabledChecked' ? 'second' : 'first'
  )
  const disabled = state === 'disabled' || state === 'disabledChecked'
  const error = state === 'error' ? t('elements.invalidName') : undefined
  const [otp, setOtp] = useState('135')
  if (kind === 'input-otp') {
    const status = {
      disabled,
      invalid: state === 'error',
      error: state === 'error' ? t('controls.otpError') : undefined,
    }
    if (variant === 'v3')
      return (
        <InputOTP
          {...status}
          label={t('controls.controlled')}
          maxLength={3}
          value={otp}
          onChange={setOtp}
        >
          <InputOTPGroup>
            <InputOTPSlot index={0} />
            <InputOTPSlot index={1} />
            <InputOTPSlot index={2} />
          </InputOTPGroup>
          <InputOTPSeparator />
        </InputOTP>
      )
    return variant === 'v1' ? (
      <InputOTP
        {...status}
        defaultValue="AB"
        inputMode="text"
        label={t('controls.textCode')}
        length={4}
        separatorEvery={2}
      />
    ) : (
      <InputOTP
        {...status}
        defaultValue="123"
        description={t('controls.otpHelp')}
        label={t('controls.otp')}
      />
    )
  }
  if (kind === 'slider')
    return variant === 'v1' ? (
      <Slider
        defaultValue={[21, 75]}
        disabled={disabled}
        label={t('atomicPreview.slider.v1.label')}
      />
    ) : (
      <Slider
        defaultValue={variant === 'v2' ? 80 : 34}
        step={variant === 'v2' ? 5 : undefined}
        disabled={disabled}
        label={t(variant === 'v2' ? 'controls.opacity' : 'atomicPreview.slider.v0.label')}
      />
    )
  if (kind === 'loading')
    return variant === 'v0' ? (
      <LoadingFallback className="py-[var(--vds-space-4)]" />
    ) : variant === 'v5' ? (
      <div className="grid gap-[var(--vds-space-3)]">
        <Skeleton width="80%" />
        <Skeleton height={24} />
        <Skeleton height={48} width="60%" />
      </div>
    ) : (
      <Spinner
        size={size === 'standard' ? 'lg' : size}
        imageSrc={variant === 'v4' ? aiThinking : undefined}
      />
    )
  if (kind === 'input') {
    if (variant === 'v6' || variant === 'v7')
      return (
        <SearchBox
          size={size}
          disabled={disabled}
          aria-label={t('elements.searchPlaceholder')}
          placeholder={t('elements.searchPlaceholder')}
          trailing={
            variant === 'v7' ? (
              <IconButton
                size="xs"
                variant="ghost"
                label={t('elements.refresh')}
                icon={<RotateCw />}
              />
            ) : undefined
          }
        />
      )
    const props = {
      size,
      disabled,
      error,
      label: t(variant === 'v3' ? 'elements.password' : 'elements.input'),
      placeholder: t(
        variant === 'v3' ? 'elements.passwordPlaceholder' : 'elements.namePlaceholder'
      ),
    }
    return variant === 'v3' ? (
      <PasswordInput {...props} />
    ) : (
      <Input
        {...props}
        defaultValue={variant === 'v2' ? t('atomicPreview.samples.filled') : undefined}
      />
    )
  }
  if (kind === 'textarea')
    return (
      <Textarea
        size={size === 'standard' ? 'lg' : size}
        disabled={disabled}
        error={error}
        label={variant === 'v0' ? undefined : t('elements.bio')}
        aria-label={t('elements.bio')}
        placeholder={t('elements.bioPlaceholder')}
        defaultValue={variant === 'v2' ? t('atomicPreview.samples.biography') : undefined}
      />
    )
  if (kind === 'select' && variant === 'v0')
    return (
      <Select
        size={size}
        disabled={disabled}
        error={error}
        label={t('elements.standardSelect')}
        defaultValue="first"
      >
        <option value="first">{t('elements.firstOption')}</option>
        <option value="second">{t('elements.secondOption')}</option>
      </Select>
    )
  if (kind === 'select')
    return (
      <Select
        size={size}
        disabled={disabled}
        error={error}
        label={t('elements.standardSelect')}
        defaultValue="first"
      >
        <SelectTrigger variant={variant === 'v3' ? 'toolbar' : 'outline'}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent sizing={variant === 'v2' ? 'content' : undefined}>
          <SelectItem value="first">{t('elements.firstOption')}</SelectItem>
          <SelectItem value="second">{t('elements.secondOption')}</SelectItem>
        </SelectContent>
      </Select>
    )
  if (kind === 'checkbox')
    return (
      <Checkbox
        align={variant === 'v3' ? 'first-line' : 'center'}
        size={size === 'sm' ? 'small' : 'medium'}
        checked={checked}
        onCheckedChange={setChecked}
        disabled={disabled}
        label={t(variant === 'v3' ? 'atomicPreview.samples.mixed' : 'elements.terms')}
      />
    )
  if (kind === 'radio')
    return variant === 'v5' ? (
      <RadioGroup
        aria-label={t('elements.mode')}
        orientation="horizontal"
        value={selected}
        onValueChange={setSelected}
        disabled={disabled}
      >
        <Radio value="first" label={t('elements.manual')} />
        <Radio value="second" label={t('elements.auto')} />
        <Radio value="disabled" disabled label={t('disclosure.disabled')} />
      </RadioGroup>
    ) : (
      <Radio
        checked={checked === true}
        onCheckedChange={setChecked}
        disabled={disabled}
        align={variant === 'v2' ? 'first-line' : 'center'}
        label={t(variant === 'v2' ? 'elements.longRadio' : 'elements.manual')}
      />
    )
  return (
    <Switch
      variant={variant === 'v2' ? 'text' : variant === 'v3' ? 'icon' : 'default'}
      checked={checked === true}
      onCheckedChange={setChecked}
      disabled={disabled}
      label={t('elements.push')}
    />
  )
}

export function FieldScenes({
  kind,
  reference,
}: {
  kind: FieldKind
  reference?: SceneReference
}): ReactNode {
  const { t } = useTranslation('examples')
  const [size, setSize] = useState<FieldSize>('md')
  const [state, setState] = useState<FieldState>('normal')
  const [revision, setRevision] = useState(0)
  const sized = kind !== 'radio' && kind !== 'switch' && kind !== 'slider' && kind !== 'input-otp'
  const sizes = kind === 'checkbox' ? FIELD_SIZES.slice(0, 2) : FIELD_SIZES
  return (
    <div className="grid min-w-0 gap-[var(--vds-space-4)]">
      <ExampleControls
        onReset={() => {
          setSize('md')
          setState('normal')
          setRevision((value) => value + 1)
        }}
      >
        {sized && (
          <ExampleChoice
            label={t('buttonPreview.controls.size')}
            value={size}
            options={sizes.map((value) => ({ value, label: t(SIZE_LABELS[value]) }))}
            onChange={(value) => setSize(FIELD_SIZES.find((size) => size === value) ?? 'md')}
          />
        )}
        {FIELD_STATES[kind].length > 1 && (
          <div className="flex items-center gap-[var(--vds-space-2)]">
            <span>{t('buttonPreview.controls.state')}</span>
            <Select
              size="sm"
              value={state}
              onValueChange={(value) =>
                setState(FIELD_STATES[kind].find((state) => state === value) ?? 'normal')
              }
            >
              <SelectTrigger aria-label={t('buttonPreview.controls.state')}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {FIELD_STATES[kind].map((value) => (
                  <SelectItem key={value} value={value}>
                    {t(STATE_LABELS[value === 'error' ? 'invalid' : value])}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}
      </ExampleControls>
      <ExampleGrid
        examples={FIELD_VARIANTS[kind].map((variant) => {
          const labelKey = `atomicPreview.${kind}.${variant}.label` as Extract<
            ParseKeys<'examples'>,
            `atomicPreview.${string}.label`
          >
          const descriptionKey = `atomicPreview.${kind}.${variant}.description` as Extract<
            ParseKeys<'examples'>,
            `atomicPreview.${string}.description`
          >
          const title = `${t(labelKey)}/${t(labelKey, { lng: 'en' })}`
          const effectiveState =
            kind === 'input' && (variant === 'v6' || variant === 'v7') && state === 'error'
              ? 'normal'
              : state
          const props = { kind, variant, size, state: effectiveState }
          const code = instanceCode('FieldSample', './Fields', props)
          return {
            id: `${kind}:${variant}`,
            title,
            description: t(descriptionKey),
            code,
            reference: reference?.(() => [title], code),
            preview: <FieldSample key={`${revision}-${size}-${state}`} {...props} />,
          }
        })}
      />
    </div>
  )
}
