import type { TextareaHTMLAttributes } from 'react'
import { forwardRef, useId, useState } from 'react'

import {
  fieldClassName,
  fieldLabelClassName,
  fieldMessageClassName,
  textareaClassName,
  textareaStyleClassName,
  type ComponentSize,
} from './classes'
import { cx } from './utils'
import type { LocalizationMetadata } from './metadata'
import { RequiredMark, type LabelVariant } from './Label'

export type TextareaSize = ComponentSize

export interface TextareaProps
  extends TextareaHTMLAttributes<HTMLTextAreaElement>, LocalizationMetadata {
  error?: string
  helperText?: string
  invalid?: boolean
  label?: string
  labelClassName?: string
  labelVariant?: LabelVariant
  size?: TextareaSize
  unstyled?: boolean
  showCount?: boolean
}

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(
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
    const textareaId = id ?? generatedId
    const message = error ?? helperText
    const labelSource = import.meta.env.DEV ? props['data-i18n-label'] : undefined
    const messageSource = import.meta.env.DEV
      ? error
        ? props['data-i18n-error']
        : props['data-i18n-helper-text']
      : undefined
    const isInvalid = Boolean(error) || invalid
    const messageId = message ? `${textareaId}-message` : undefined
    const textarea = (
      <textarea
        aria-invalid={isInvalid ? true : undefined}
        className={cx(
          textareaClassName({ invalid: isInvalid, size }),
          !unstyled && textareaStyleClassName({ invalid: isInvalid, size }),
          className,
          counter && 'pb-[var(--space-8)]'
        )}
        id={textareaId}
        ref={ref}
        {...props}
        aria-describedby={
          [props['aria-describedby'], messageId, counter ? `${textareaId}-count` : undefined]
            .filter(Boolean)
            .join(' ') || undefined
        }
        onChange={(event) => {
          setUncontrolledText(event.target.value)
          props.onChange?.(event)
        }}
      />
    )

    const control = counter ? (
      <span className="relative block min-w-0">
        {textarea}
        <span
          id={`${textareaId}-count`}
          data-slot="character-count"
          className="pointer-events-none absolute bottom-[var(--space-2)] right-[var(--space-4)] text-[length:var(--font-body-lv1)] leading-[var(--lh-body-lv1)] tabular-nums text-[var(--text-placeholder)]"
        >
          {counter}
        </span>
      </span>
    ) : (
      textarea
    )
    if (!label && !message) return control

    return (
      <label className={fieldClassName({})} htmlFor={textareaId}>
        {label ? (
          <span
            className={fieldLabelClassName({ className: labelClassName, variant: labelVariant })}
            {...(labelSource ? { 'data-i18n-text': labelSource } : {})}
          >
            {label}
            {props.required && <RequiredMark className="ml-[var(--space-1)]" />}
          </span>
        ) : null}
        {control}
        {message ? (
          <span
            className={fieldMessageClassName({})}
            id={messageId}
            {...(messageSource ? { 'data-i18n-text': messageSource } : {})}
          >
            {message}
          </span>
        ) : null}
      </label>
    )
  }
)

Textarea.displayName = 'Textarea'
