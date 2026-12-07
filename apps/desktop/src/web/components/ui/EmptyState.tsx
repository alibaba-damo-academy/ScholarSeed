import type { HTMLAttributes, ImgHTMLAttributes, ReactNode } from 'react'
import { forwardRef } from 'react'

import { emptyStateClassName } from './classes'
import { cx } from './utils'
import type { LocalizationMetadata } from './metadata'

export interface EmptyStateProps
  extends Omit<HTMLAttributes<HTMLDivElement>, 'title'>, LocalizationMetadata {
  icon?: ReactNode
  iconTone?: 'default' | 'subtle'
  variant?: 'default' | 'compact' | 'panel'
  image?: Pick<ImgHTMLAttributes<HTMLImageElement>, 'alt' | 'src'> & {
    className?: string
  }
  title: ReactNode
  description?: ReactNode
  action?: ReactNode
}

export const EmptyState = forwardRef<HTMLDivElement, EmptyStateProps>(
  (
    {
      action,
      className,
      description,
      icon,
      iconTone = 'default',
      image,
      title,
      variant = 'default',
      ...props
    },
    ref
  ) => {
    const compact = variant === 'compact'
    const panel = variant === 'panel'
    const titleSource = import.meta.env.DEV ? props['data-i18n-title'] : undefined
    const descriptionSource = import.meta.env.DEV ? props['data-i18n-description'] : undefined
    return (
      <div
        className={cx(
          emptyStateClassName({ className }),
          'grid justify-items-center p-[var(--empty-state-padding)] text-center text-[var(--text-secondary)]',
          compact ? 'content-center gap-[var(--space-4)]' : 'gap-[var(--space-2)]'
        )}
        data-variant={variant}
        ref={ref}
        {...props}
      >
        {image ? (
          <img
            alt={image.alt ?? ''}
            aria-hidden={image.alt ? undefined : true}
            className={cx(
              'vds-empty-state__image h-[var(--empty-state-image-height)] w-[var(--empty-state-image-width)] object-contain',
              image.className
            )}
            draggable={false}
            src={image.src}
          />
        ) : null}
        {icon ? (
          <div
            aria-hidden="true"
            className={cx(
              'vds-empty-state__icon grid place-items-center text-[var(--text-tertiary)]',
              iconTone === 'subtle'
                ? 'bg-[var(--other-overlay-1)]'
                : panel
                  ? 'bg-[var(--surface-active)]'
                  : 'bg-[var(--surface-muted)]',
              panel
                ? 'size-[var(--space-9)] rounded-[var(--radius-4)] text-[length:var(--icon-7)] leading-none [&>*]:size-[var(--icon-7)] [&>*]:!text-[length:var(--icon-7)]'
                : compact
                  ? 'size-[var(--space-9)] rounded-[var(--radius-4)] text-[length:var(--icon-8)] leading-none [&>*]:size-[var(--icon-8)] [&>*]:!text-[length:var(--icon-8)]'
                  : 'size-[var(--empty-state-icon-size)] rounded-[var(--radius-4)] text-[length:var(--font-title)] leading-[var(--lh-title)]'
            )}
          >
            {icon}
          </div>
        ) : null}
        <div
          className={cx(
            'vds-empty-state__content grid max-w-[var(--empty-state-content-width)]',
            panel ? 'gap-[var(--space-2)]' : 'gap-[var(--space-1)]'
          )}
        >
          <div
            className={cx(
              'vds-empty-state__title',
              panel
                ? 'text-[length:var(--font-body-lv2)] font-[var(--fw-medium)] leading-[var(--lh-body-lv2)] text-[var(--text-primary)]'
                : compact
                  ? 'text-[length:var(--font-body-lv2)] font-[var(--fw-regular)] leading-[var(--lh-body-lv2)] text-[var(--text-tertiary)]'
                  : 'text-[length:var(--font-subhead)] font-medium leading-[var(--lh-subhead)] text-[var(--text-primary)]'
            )}
            {...(titleSource ? { 'data-i18n-text': titleSource } : {})}
          >
            {title}
          </div>
          {description ? (
            <div
              className={cx(
                'vds-empty-state__description text-[length:var(--font-body-lv2)] leading-[var(--lh-body-lv2)]',
                compact || panel
                  ? 'font-[var(--fw-regular)] text-[var(--text-tertiary)]'
                  : 'text-[var(--text-secondary)]'
              )}
              {...(descriptionSource ? { 'data-i18n-text': descriptionSource } : {})}
            >
              {description}
            </div>
          ) : null}
        </div>
        {action ? (
          <div className="vds-empty-state__action inline-flex justify-center">{action}</div>
        ) : null}
      </div>
    )
  }
)

EmptyState.displayName = 'EmptyState'
