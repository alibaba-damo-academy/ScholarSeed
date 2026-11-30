import { useTranslation } from 'react-i18next'
import type { LabelHTMLAttributes } from 'react'
import { forwardRef } from 'react'

import { cx } from './utils'
import { labelStyleClassName, type LabelVariant } from './classes'

export type { LabelVariant }

export interface LabelProps extends LabelHTMLAttributes<HTMLLabelElement> {
  disabled?: boolean
  optional?: boolean
  required?: boolean
  variant?: LabelVariant
}

export function RequiredMark({ className }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cx('vds-label__required text-[var(--error-text-primary)]', className)}
    >
      *
    </span>
  )
}

export const Label = forwardRef<HTMLLabelElement, LabelProps>(
  (
    {
      children,
      className,
      disabled = false,
      optional = false,
      required = false,
      variant = 'form',
      ...props
    },
    ref
  ) => {
    const { t } = useTranslation('ui')
    return (
      <label
        className={cx(
          'vds-label inline-flex items-center gap-[var(--label-gap)]',
          labelStyleClassName(variant),
          disabled && 'vds-label--disabled cursor-default text-[var(--text-disabled)]',
          className
        )}
        ref={ref}
        {...props}
      >
        <span className="vds-label__text">{children}</span>
        {required && <RequiredMark />}
        {!required && optional ? (
          <span className="vds-label__optional text-[length:var(--font-body-lv1)] font-[var(--fw-regular)] text-[var(--text-tertiary)]">
            {t('optional')}
          </span>
        ) : null}
      </label>
    )
  }
)

Label.displayName = 'Label'
