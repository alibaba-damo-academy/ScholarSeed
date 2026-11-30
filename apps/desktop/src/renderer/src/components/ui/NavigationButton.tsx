import { ChevronDown } from 'lucide-react'
import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { IconFont } from '../primitive/Iconfont'

import { Button } from './Button'
import { cx } from './utils'

export type NavigationButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> & {
  label: string
  icon?: ReactNode
  contentSized?: boolean
  disclosureOnHover?: boolean
} & ({ onBack: () => void; backLabel: string } | { onBack?: never; backLabel?: never })

const ICON_CLASS_NAME =
  'flex size-[var(--navigation-button-icon-size)] shrink-0 items-center justify-center text-[var(--text-tertiary)] [&_.iconfont]:!text-[length:var(--navigation-button-icon-size)] [&_.iconfont]:!leading-none [&_svg]:!size-[var(--navigation-button-icon-size)]'
const SURFACE_CLASS_NAME =
  'flex h-[var(--control-height-md)] w-[var(--navigation-button-width)] min-w-0 shrink-0 items-center rounded-[var(--radius-4)] text-[length:var(--font-body-lv2)] leading-[var(--control-label-line-height)] font-[var(--fw-medium)] text-[var(--text-primary)]'
const INTERACTION_CLASS_NAME =
  'rounded-[var(--radius-4)] hover:bg-[var(--bg-gray-hover-transparent)] focus-visible:shadow-[var(--focus-brand)] disabled:text-[var(--text-disabled)] disabled:hover:bg-transparent'

export const NavigationButton = forwardRef<HTMLButtonElement, NavigationButtonProps>(
  (
    {
      label,
      icon = <IconFont type="a-line-switch-arrow-left-s" />,
      contentSized = false,
      disclosureOnHover = false,
      onBack,
      backLabel,
      className,
      ...props
    },
    ref
  ) => {
    const leading = icon !== null && (
      <span aria-hidden="true" className={ICON_CLASS_NAME}>
        {icon}
      </span>
    )
    const trigger = (
      <Button
        unstyled
        ref={ref}
        className={cx(
          onBack
            ? 'flex h-full min-w-0 flex-1 items-center gap-[var(--navigation-button-gap)] [padding:var(--navigation-button-gap)_var(--navigation-button-gap)_var(--navigation-button-gap)_0] [font:inherit] text-inherit'
            : cx(
                SURFACE_CLASS_NAME,
                'gap-[var(--navigation-button-gap)] p-[var(--navigation-button-gap)]'
              ),
          INTERACTION_CLASS_NAME,
          contentSized && '!w-auto max-w-full !shrink',
          disclosureOnHover && 'group/navigation',
          !onBack && className
        )}
        {...props}
      >
        {!onBack && leading}
        <span
          className={cx('min-w-0 truncate text-left', contentSized ? 'flex-initial' : 'flex-1')}
          data-slot="navigation-label"
        >
          {label}
        </span>
        <span
          aria-hidden="true"
          className={cx(
            ICON_CLASS_NAME,
            disclosureOnHover &&
              'opacity-0 group-hover/navigation:opacity-[var(--opacity-full)] group-focus-within/navigation:opacity-[var(--opacity-full)]'
          )}
        >
          <ChevronDown className="![stroke-width:var(--navigation-button-disclosure-stroke)] [&_path]:[vector-effect:non-scaling-stroke]" />
        </span>
      </Button>
    )
    return onBack ? (
      <div
        className={cx(SURFACE_CLASS_NAME, 'gap-0 p-0', className)}
        data-slot="navigation-control"
      >
        <Button
          unstyled
          aria-label={backLabel}
          disabled={props.disabled}
          onClick={onBack}
          className={cx(
            'flex h-full w-[calc(var(--navigation-button-icon-size)+var(--navigation-button-gap)*2)] shrink-0 items-center justify-center py-[var(--navigation-button-gap)] px-[var(--navigation-button-gap)]',
            INTERACTION_CLASS_NAME
          )}
        >
          {leading}
        </Button>
        {trigger}
      </div>
    ) : (
      trigger
    )
  }
)

NavigationButton.displayName = 'NavigationButton'
