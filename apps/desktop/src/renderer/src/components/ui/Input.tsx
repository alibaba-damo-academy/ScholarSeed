import { useTranslation } from 'react-i18next'
import type { InputHTMLAttributes, ReactNode } from 'react'
import { forwardRef, useId, useState } from 'react'

import {
  fieldClassName,
  fieldLabelClassName,
  fieldMessageClassName,
  inputClassName,
  inputStyleClassName,
  type ControlSize,
} from './classes'
import { cx } from './utils'
import { IconFont } from '../primitive/Iconfont'
import type { LocalizationMetadata } from './metadata'
import type { LabelVariant } from './Label'

export type InputSize = ControlSize

export interface InputProps
  extends Omit<InputHTMLAttributes<HTMLInputElement>, 'size'>, LocalizationMetadata {
  error?: string
  helperText?: string
  invalid?: boolean
  label?: string
  labelClassName?: string
  labelVariant?: LabelVariant
  size?: InputSize
  unstyled?: boolean
  /** Content before the editable text, wrapping inside the shared input outline. */
  startContent?: ReactNode
  /** Display the current length and maxLength inside the control. */
  showCount?: boolean
}

export interface PasswordInputProps extends Omit<InputProps, 'type' | 'startContent'> {
  hideLabel?: string
  showLabel?: string
  toggleClassName?: string
}

const PASSWORD_INPUT_WRAP_CLASS_NAME = 'relative min-w-0'
const PASSWORD_INPUT_CLASS_NAME = 'pr-[calc(var(--vds-space-8)+var(--vds-space-2))]'
const PASSWORD_TOGGLE_CLASS_NAME = [
  'absolute right-[var(--vds-space-2)] top-1/2 inline-flex size-7 -translate-y-1/2 items-center justify-center',
  'rounded-[var(--vds-radius-2)] border-0 bg-transparent p-0',
  'text-base leading-none text-[var(--vds-text-tertiary)]',
  'hover:text-[var(--vds-text-primary)] focus-visible:outline-none focus-visible:shadow-[var(--vds-focus-brand)]',
  'disabled:cursor-not-allowed disabled:text-[var(--vds-text-disabled)]',
].join(' ')

export const Input = forwardRef<HTMLInputElement, InputProps>(
  (
    {
      className,
      error,
      helperText,
      id,
      invalid = false,
      label,
      labelClassName,
      labelVariant,
      size = 'md',
      unstyled = false,
      startContent,
      showCount = false,
      ...props
    },
    ref
  ) => {
    const generatedId = useId()
    const [uncontrolledText, setUncontrolledText] = useState(props.defaultValue ?? '')
    const counter =
      showCount && props.maxLength !== undefined
        ? `${String(props.value ?? uncontrolledText).length} / ${props.maxLength}`
        : undefined
    const inputId = id ?? generatedId
    const message = error ?? helperText
    const labelSource = import.meta.env.DEV ? props['data-i18n-label'] : undefined
    const messageSource = import.meta.env.DEV
      ? error
        ? props['data-i18n-error']
        : props['data-i18n-helper-text']
      : undefined
    const isInvalid = Boolean(error) || invalid
    const messageId = message ? `${inputId}-message` : undefined

    return (
      <div className={fieldClassName({})}>
        {label ? (
          <label
            htmlFor={inputId}
            className={fieldLabelClassName({ className: labelClassName, variant: labelVariant })}
            {...(labelSource ? { 'data-i18n-text': labelSource } : {})}
          >
            {label}
            {props.required ? (
              <span
                aria-hidden="true"
                className="ml-[var(--vds-space-1)] text-[var(--vds-error-text-primary)]"
              >
                *
              </span>
            ) : null}
          </label>
        ) : null}
        <div
          className={
            startContent !== undefined
              ? cx(
                  !unstyled && inputStyleClassName({ invalid: isInvalid, size }),
                  'relative flex !h-auto flex-wrap items-center gap-[var(--vds-space-1)] py-[var(--vds-space-1)] focus-within:border-[var(--vds-border-brand)]',
                  props.disabled && 'pointer-events-none opacity-[var(--vds-opacity-disabled)]'
                )
              : counter
                ? 'relative min-w-0'
                : 'contents'
          }
        >
          {startContent}
          <input
            aria-invalid={isInvalid ? true : undefined}
            className={cx(
              inputClassName({ invalid: isInvalid, size }),
              !unstyled &&
                startContent === undefined &&
                inputStyleClassName({ invalid: isInvalid, size }),
              startContent !== undefined &&
                'min-w-[var(--vds-space-8)] flex-1 basis-[var(--vds-space-8)] border-0 bg-transparent p-0 text-inherit [font:inherit] outline-none placeholder:text-[var(--vds-text-placeholder)]',
              className,
              counter && 'pr-[calc(var(--vds-space-10)+var(--vds-space-8))]'
            )}
            id={inputId}
            ref={ref}
            {...props}
            aria-describedby={
              [props['aria-describedby'], messageId, counter ? `${inputId}-count` : undefined]
                .filter(Boolean)
                .join(' ') || undefined
            }
            onChange={(event) => {
              setUncontrolledText(event.target.value)
              props.onChange?.(event)
            }}
          />
          {counter && (
            <span
              id={`${inputId}-count`}
              data-slot="character-count"
              className="pointer-events-none absolute right-[var(--vds-space-3)] top-1/2 -translate-y-1/2 text-[length:var(--vds-font-body-lv1)] leading-[var(--vds-lh-body-lv1)] tabular-nums text-[var(--vds-text-placeholder)]"
            >
              {counter}
            </span>
          )}
        </div>
        {message ? (
          <span
            className={cx(
              fieldMessageClassName({}),
              !isInvalid && '!text-[var(--vds-text-secondary)]'
            )}
            id={messageId}
            {...(messageSource ? { 'data-i18n-text': messageSource } : {})}
          >
            {message}
          </span>
        ) : null}
      </div>
    )
  }
)

Input.displayName = 'Input'

export const PasswordInput = forwardRef<HTMLInputElement, PasswordInputProps>(
  (
    {
      className,
      disabled,
      error,
      helperText,
      hideLabel,
      id,
      invalid = false,
      label,
      labelClassName,
      labelVariant,
      showLabel,
      size = 'md',
      toggleClassName,
      unstyled = false,
      showCount = false,
      ...props
    },
    ref
  ) => {
    const { t } = useTranslation('ui')
    const generatedId = useId()
    const inputId = id ?? generatedId
    const message = error ?? helperText
    const labelSource = import.meta.env.DEV ? props['data-i18n-label'] : undefined
    const isInvalid = Boolean(error) || invalid
    const messageId = message ? `${inputId}-message` : undefined
    const [visible, setVisible] = useState(false)
    const [uncontrolledText, setUncontrolledText] = useState(props.defaultValue ?? '')
    const counter =
      showCount && props.maxLength !== undefined
        ? `${String(props.value ?? uncontrolledText).length} / ${props.maxLength}`
        : undefined
    const toggleLabel = visible
      ? (hideLabel ?? t('password.hide'))
      : (showLabel ?? t('password.show'))

    return (
      <label className={fieldClassName({})} htmlFor={inputId}>
        {label ? (
          <span
            className={fieldLabelClassName({ className: labelClassName, variant: labelVariant })}
            {...(labelSource ? { 'data-i18n-text': labelSource } : {})}
          >
            {label}
          </span>
        ) : null}
        <span className={PASSWORD_INPUT_WRAP_CLASS_NAME}>
          <input
            aria-invalid={isInvalid ? true : undefined}
            className={cx(
              inputClassName({ invalid: isInvalid, size }),
              !unstyled && inputStyleClassName({ invalid: isInvalid, size }),
              PASSWORD_INPUT_CLASS_NAME,
              counter && 'pr-[calc(var(--vds-space-10)*2+var(--vds-space-8))]',
              className
            )}
            disabled={disabled}
            id={inputId}
            ref={ref}
            type={visible ? 'text' : 'password'}
            {...props}
            aria-describedby={
              [props['aria-describedby'], messageId, counter ? `${inputId}-count` : undefined]
                .filter(Boolean)
                .join(' ') || undefined
            }
            onChange={(event) => {
              setUncontrolledText(event.target.value)
              props.onChange?.(event)
            }}
          />
          {counter && (
            <span
              id={`${inputId}-count`}
              data-slot="character-count"
              className="pointer-events-none absolute right-[var(--vds-space-10)] top-1/2 -translate-y-1/2 text-[length:var(--vds-font-body-lv1)] leading-[var(--vds-lh-body-lv1)] tabular-nums text-[var(--vds-text-placeholder)]"
            >
              {counter}
            </span>
          )}
          <button
            aria-controls={inputId}
            aria-label={toggleLabel}
            className={cx(PASSWORD_TOGGLE_CLASS_NAME, toggleClassName)}
            disabled={disabled}
            type="button"
            onClick={() => setVisible((current) => !current)}
          >
            <IconFont
              className="text-base leading-none"
              type={visible ? 'line-operation-hide' : 'line-yulan'}
            />
          </button>
        </span>
        {message ? (
          <span className={fieldMessageClassName({})} id={messageId}>
            {message}
          </span>
        ) : null}
      </label>
    )
  }
)

PasswordInput.displayName = 'PasswordInput'
