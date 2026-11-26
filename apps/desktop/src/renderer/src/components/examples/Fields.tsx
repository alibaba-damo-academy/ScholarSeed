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
  FormField,
  FormLabel,
  FormControl,
  Label,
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
  checkbox: ['normal', 'checked', 'disabled'],
  radio: ['normal', 'checked', 'disabled', 'disabledChecked'],
  switch: ['normal', 'checked', 'disabled', 'disabledChecked'],
  slider: ['normal', 'disabled'],
  loading: ['normal'],
  'input-otp': ['normal', 'disabled', 'error'],
}
const STATE_LABELS = {
  normal: 'buttonPreview.stateLabels.normal',
  disabled: 'buttonPreview.stateLabels.disabled',
  invalid: 'atomicRevision.error',
  checked: 'atomicPreview.checkbox.v1.label',
  disabledChecked: 'atomicPreview.switch.v5.label',
} as const
const SIZE_LABELS = {
  sm: 'atomicRevision.fieldSizes.sm',
  md: 'atomicRevision.fieldSizes.md',
  standard: 'atomicRevision.fieldSizes.standard',
} as const

export function FieldSample({
  kind,
  variant,
  size = 'md',
  state = 'normal',
  showLimit = false,
  labelSize = 'medium',
}: {
  kind: FieldKind
  variant: string
  size?: FieldSize
  state?: FieldState
  showLimit?: boolean
  labelSize?: 'small' | 'medium'
}): ReactNode {
  const { t } = useTranslation('examples')
  const [checked, setChecked] = useState<boolean | 'mixed'>(
    variant === 'v3' && kind === 'checkbox'
      ? 'mixed'
      : (kind === 'checkbox' && variant === 'v1') ||
          state === 'checked' ||
          state === 'disabledChecked'
  )
  const [selected, setSelected] = useState(
    state === 'checked' || state === 'disabledChecked' ? 'second' : 'first'
  )
  const disabled = state === 'disabled' || state === 'disabledChecked'
  const error = state === 'error' ? t('elements.invalidName') : undefined
  const [otp, setOtp] = useState('135')
  const [text, setText] = useState(
    variant === 'v2'
      ? t(kind === 'textarea' ? 'atomicRevision.objectiveSample' : 'atomicRevision.study')
      : ''
  )
  const limit = kind === 'textarea' ? 300 : 80
  const counter = showLimit
    ? t('atomicRevision.characterCount', { count: text.length, limit })
    : undefined
  const labelVariant = labelSize === 'small' ? 'display' : 'form'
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
        />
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
        label={t('atomicRevision.sliderLabels.v1')}
      />
    ) : (
      <Slider
        defaultValue={variant === 'v2' ? 80 : 34}
        step={variant === 'v2' ? 5 : undefined}
        disabled={disabled}
        label={t(
          variant === 'v2' ? 'atomicRevision.sliderLabels.v2' : 'atomicRevision.sliderLabels.v0'
        )}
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
        <div className="grid gap-[var(--vds-space-2)]">
          <SearchBox
            size={size}
            disabled={disabled}
            aria-label={t('elements.searchPlaceholder')}
            placeholder={t('elements.searchPlaceholder')}
            value={text}
            onChange={(event) => setText(event.target.value)}
            maxLength={showLimit ? limit : undefined}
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
          {counter && (
            <p className="m-0 text-[length:var(--vds-font-caption)] text-[var(--vds-text-tertiary)]">
              {counter}
            </p>
          )}
        </div>
      )
    const props = {
      size,
      disabled,
      error,
      label: t(variant === 'v3' ? 'elements.password' : 'atomicRevision.researchTitle'),
      value: text,
      onChange: (event: React.ChangeEvent<HTMLInputElement>) => setText(event.target.value),
      maxLength: showLimit ? limit : undefined,
      placeholder: t(
        variant === 'v3' ? 'elements.passwordPlaceholder' : 'elements.namePlaceholder'
      ),
    }
    return (
      <div className="grid gap-[var(--vds-space-2)]">
        {variant === 'v3' ? <PasswordInput {...props} /> : <Input {...props} />}
        {counter && (
          <p className="m-0 text-[length:var(--vds-font-caption)] text-[var(--vds-text-tertiary)]">
            {counter}
          </p>
        )}
      </div>
    )
  }
  if (kind === 'textarea')
    return (
      <div className="grid gap-[var(--vds-space-2)]">
        <Textarea
          size={size === 'standard' ? 'lg' : size}
          disabled={disabled}
          error={error}
          label={variant === 'v0' ? undefined : t('atomicRevision.objective')}
          aria-label={t('atomicRevision.objective')}
          placeholder={t('atomicRevision.objectivePlaceholder')}
          value={text}
          onChange={(event) => setText(event.target.value)}
          maxLength={showLimit ? limit : undefined}
        />
        {counter && (
          <p className="m-0 text-[length:var(--vds-font-caption)] text-[var(--vds-text-tertiary)]">
            {counter}
          </p>
        )}
      </div>
    )
  if (kind === 'select' && variant === 'v0')
    return (
      <Select
        size={size}
        disabled={disabled}
        error={error}
        label={t('atomicRevision.method')}
        labelVariant={labelVariant}
        defaultValue="first"
      >
        <option value="first">
          {t(
            variant === 'v0'
              ? 'atomicRevision.methodOptions.singleCell'
              : variant === 'v1'
                ? 'atomicRevision.methodOptions.proteomics'
                : variant === 'v2'
                  ? 'atomicRevision.methodOptions.cohort'
                  : 'atomicRevision.methodOptions.validation'
          )}
        </option>
        <option value="second">
          {t(
            variant === 'v0'
              ? 'atomicRevision.methodOptions.spatial'
              : variant === 'v1'
                ? 'atomicRevision.methodOptions.metabolomics'
                : variant === 'v2'
                  ? 'atomicRevision.methodOptions.caseControl'
                  : 'atomicRevision.methodOptions.replication'
          )}
        </option>
      </Select>
    )
  if (kind === 'select')
    return (
      <Select
        size={size}
        disabled={disabled}
        error={error}
        label={t('atomicRevision.method')}
        labelVariant={labelVariant}
        defaultValue="first"
      >
        <SelectTrigger variant={variant === 'v3' ? 'toolbar' : 'outline'}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent sizing={variant === 'v2' ? 'content' : undefined}>
          <SelectItem value="first">
            {t(
              variant === 'v0'
                ? 'atomicRevision.methodOptions.singleCell'
                : variant === 'v1'
                  ? 'atomicRevision.methodOptions.proteomics'
                  : variant === 'v2'
                    ? 'atomicRevision.methodOptions.cohort'
                    : 'atomicRevision.methodOptions.validation'
            )}
          </SelectItem>
          <SelectItem value="second">
            {t(
              variant === 'v0'
                ? 'atomicRevision.methodOptions.spatial'
                : variant === 'v1'
                  ? 'atomicRevision.methodOptions.metabolomics'
                  : variant === 'v2'
                    ? 'atomicRevision.methodOptions.caseControl'
                    : 'atomicRevision.methodOptions.replication'
            )}
          </SelectItem>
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
        label={t(variant === 'v3' ? 'atomicRevision.mixed' : 'atomicRevision.include')}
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
        <Radio value="first" label={t('atomicRevision.manualReview')} />
        <Radio value="second" label={t('atomicRevision.autoScreen')} />
        <Radio value="disabled" label={t('disclosure.disabled')} />
      </RadioGroup>
    ) : (
      <Radio
        checked={checked === true}
        onCheckedChange={setChecked}
        disabled={disabled}
        align={variant === 'v2' ? 'first-line' : 'center'}
        label={t(
          variant === 'v2' ? 'atomicRevision.radioDescription' : 'atomicRevision.manualReview'
        )}
      />
    )
  return (
    <div className="flex items-center gap-[var(--vds-space-2)]">
      <Switch
        variant={variant === 'v2' ? 'text' : variant === 'v3' ? 'icon' : 'default'}
        checked={checked === true}
        onCheckedChange={setChecked}
        disabled={disabled}
        label={t(
          variant === 'v2'
            ? 'atomicRevision.switchLabels.v2'
            : variant === 'v3'
              ? 'atomicRevision.switchLabels.v3'
              : 'atomicRevision.switchLabels.v0'
        )}
      />
      <span>
        {t(
          variant === 'v2'
            ? 'atomicRevision.switchLabels.v2'
            : variant === 'v3'
              ? 'atomicRevision.switchLabels.v3'
              : 'atomicRevision.switchLabels.v0'
        )}
      </span>
    </div>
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
  const [showLimit, setShowLimit] = useState(false)
  const [labelSize, setLabelSize] = useState<'small' | 'medium'>('medium')
  const sized = kind !== 'radio' && kind !== 'switch' && kind !== 'slider' && kind !== 'input-otp'
  const sizes = kind === 'checkbox' ? FIELD_SIZES.slice(0, 2) : FIELD_SIZES
  return (
    <div className="grid min-w-0 gap-[var(--vds-space-4)]">
      <ExampleControls
        onReset={() => {
          setSize('md')
          setState('normal')
          setShowLimit(false)
          setLabelSize('medium')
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
          <ExampleChoice
            label={t('buttonPreview.controls.state')}
            value={state}
            options={FIELD_STATES[kind].map((value) => ({
              value,
              label: t(STATE_LABELS[value === 'error' ? 'invalid' : value]),
            }))}
            onChange={(value) =>
              setState(FIELD_STATES[kind].find((item) => item === value) ?? 'normal')
            }
          />
        )}
        {(kind === 'input' || kind === 'textarea') && (
          <ExampleChoice
            label={t('atomicRevision.counter')}
            value={showLimit ? 'on' : 'off'}
            options={[
              { value: 'off', label: t('atomicRevision.off') },
              { value: 'on', label: t('atomicRevision.on') },
            ]}
            onChange={(value) => setShowLimit(value === 'on')}
          />
        )}
        {kind === 'select' && (
          <ExampleChoice
            label={t('atomicRevision.labelSize')}
            value={labelSize}
            options={['small', 'medium'].map((value) => ({
              value,
              label: t(value === 'small' ? 'atomicRevision.small' : 'atomicRevision.medium'),
            }))}
            onChange={(value) => setLabelSize(value === 'small' ? 'small' : 'medium')}
          />
        )}
      </ExampleControls>
      <ExampleGrid
        examples={(kind === 'checkbox' && state === 'disabled'
          ? [...FIELD_VARIANTS[kind], 'v1']
          : FIELD_VARIANTS[kind]
        ).map((variant) => {
          const labelKey = `atomicPreview.${kind}.${variant}.label` as Extract<
            ParseKeys<'examples'>,
            `atomicPreview.${string}.label`
          >
          const descriptionKey = `atomicPreview.${kind}.${variant}.description` as Extract<
            ParseKeys<'examples'>,
            `atomicPreview.${string}.description`
          >
          const title = t(labelKey)
          const effectiveState =
            kind === 'input' && (variant === 'v6' || variant === 'v7') && state === 'error'
              ? 'normal'
              : state
          const props = { kind, variant, size, state: effectiveState, showLimit, labelSize }
          const code = instanceCode('FieldSample', './Fields', props)
          return {
            id: `${kind}:${variant}`,
            title: kind === 'switch' && variant === 'v0' ? t('atomicRevision.normalSwitch') : title,
            description: t(descriptionKey),
            code,
            reference: reference?.(() => [title], code),
            preview: <FieldSample key={`${revision}-${size}-${state}-${labelSize}`} {...props} />,
          }
        })}
      />
    </div>
  )
}

export function LabelFormSample({
  size = 'medium',
  required = false,
  form = true,
}: {
  size?: 'small' | 'medium'
  required?: boolean
  form?: boolean
}): ReactNode {
  const { t } = useTranslation('examples')
  const variant = size === 'small' ? 'display' : 'form'
  return form ? (
    <FormField>
      <FormLabel variant={variant} required={required}>
        {t('atomicRevision.researchTitle')}
      </FormLabel>
      <FormControl>
        <Input required={required} placeholder={t('atomicRevision.researchPlaceholder')} />
      </FormControl>
    </FormField>
  ) : (
    <Label variant={variant} required={required}>
      {t('atomicRevision.researchTitle')}
    </Label>
  )
}

export function LabelFormScenes({ reference }: { reference?: SceneReference }): ReactNode {
  const { t } = useTranslation('examples')
  const [size, setSize] = useState<'small' | 'medium'>('medium')
  const [required, setRequired] = useState(false)
  return (
    <>
      <ExampleControls
        onReset={() => {
          setSize('medium')
          setRequired(false)
        }}
      >
        <ExampleChoice
          label={t('buttonPreview.controls.size')}
          value={size}
          options={['small', 'medium'].map((value) => ({
            value,
            label: t(value === 'small' ? 'atomicRevision.small' : 'atomicRevision.medium'),
          }))}
          onChange={(value) => setSize(value === 'small' ? 'small' : 'medium')}
        />
        <div className="flex items-center gap-[var(--vds-space-2)]">
          <span>{t('atomicRevision.required')}</span>
          <Switch
            label={t('atomicRevision.required')}
            checked={required}
            onCheckedChange={setRequired}
          />
        </div>
      </ExampleControls>
      <ExampleGrid
        examples={[false, true].map((form) => {
          const title = t(form ? 'atomicRevision.form' : 'atomicRevision.label')
          const code = instanceCode('LabelFormSample', './Fields', { size, required, form })
          return {
            id: String(form),
            title,
            code,
            reference: reference?.(() => [title], code),
            preview: <LabelFormSample size={size} required={required} form={form} />,
          }
        })}
      />
    </>
  )
}
