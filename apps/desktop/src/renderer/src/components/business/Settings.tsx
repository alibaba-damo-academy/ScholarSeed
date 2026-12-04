import type { HTMLAttributes, ReactNode } from 'react'

import { Alert, Card, Page, PageBody, PageHeader, ScrollArea } from '../ui'
import { cx } from '../ui/utils'

export const SETTINGS_CARD_CLASS_NAME =
  'overflow-hidden rounded-[var(--settings-card-radius)] border border-[color-mix(in_srgb,var(--border)_86%,transparent)] bg-[var(--bg-white-default)] shadow-none'
export const SETTINGS_ROW_CARD_CLASS_NAME = `${SETTINGS_CARD_CLASS_NAME} px-[calc(var(--space-4)+var(--space-half))]`
export const SETTINGS_ROW_CLASS_NAME =
  'flex min-h-[var(--space-9)] items-center gap-[var(--space-4)] border-b border-[var(--divider-menu)] py-[var(--space-4)] last:border-b-0 [&>button]:shrink-0 max-[760px]:gap-[var(--space-2)]'
export const SETTINGS_ROW_COPY_CLASS_NAME = 'min-w-0 flex-1'
export const SETTINGS_ROW_TITLE_CLASS_NAME =
  'text-[length:var(--font-body-lv2)] font-[var(--fw-regular)] leading-[var(--lh-body-lv2)] text-[var(--text-primary)]'
export const SETTINGS_ROW_DESCRIPTION_CLASS_NAME =
  'mt-[var(--space-1)] text-[length:var(--font-body-lv1)] font-[var(--fw-regular)] leading-[var(--lh-body-lv1)] text-[var(--text-tertiary)] [overflow-wrap:anywhere]'

export function SettingsRow({
  title,
  description,
  children,
  titleClassName = SETTINGS_ROW_TITLE_CLASS_NAME,
  descriptionClassName = SETTINGS_ROW_DESCRIPTION_CLASS_NAME,
  testid,
}: {
  title: string
  description: string
  children: ReactNode
  titleClassName?: string
  descriptionClassName?: string
  testid?: string
}): React.JSX.Element {
  return (
    <div className={SETTINGS_ROW_CLASS_NAME} data-testid={testid}>
      <div className={SETTINGS_ROW_COPY_CLASS_NAME}>
        <div className={titleClassName}>{title}</div>
        <div className={descriptionClassName}>{description}</div>
      </div>
      {children}
    </div>
  )
}

interface SettingsPageProps {
  title: ReactNode
  description: ReactNode
  leading?: ReactNode
  children: ReactNode
  className?: string
  scroll?: 'content' | 'none'
  descriptionAsNotice?: boolean
  overlayScroll?: boolean
  'data-testid'?: string
}

export function SettingsPage({
  title,
  description,
  leading,
  children,
  className,
  scroll = 'content',
  descriptionAsNotice = false,
  overlayScroll = false,
  ...props
}: SettingsPageProps): React.JSX.Element {
  return (
    <Page
      {...props}
      padding="none"
      className={cx(
        'font-[var(--fw-regular)] [&_[data-slot=page-section]>p]:text-[length:var(--font-body-lv1)] [&_[data-slot=page-section]>p]:font-[var(--fw-regular)] [&_[data-slot=page-section]>p]:text-[var(--text-tertiary)]',
        'h-full overflow-hidden bg-[var(--bg-gray-light-default)] pt-[var(--space-3)] [&_[data-slot=page-section]>h2]:text-[length:var(--font-body-lv2)] [&_[data-slot=page-section]>h2]:font-[var(--fw-regular)] [&_[data-slot=page-section]>h2]:text-[var(--text-tertiary)] [&_.vds-card]:bg-[var(--bg-white-default)] [&_.vds-card__title]:text-[length:var(--font-body-lv2)] [&_.vds-card__title]:font-[var(--fw-regular)] [&_.vds-card__description]:text-[length:var(--font-body-lv1)] [&_.vds-card__description]:font-[var(--fw-regular)] [&_.vds-card__description]:text-[var(--text-tertiary)]',
        className
      )}
    >
      <PageHeader
        actions={leading}
        className={cx(
          'shrink-0 [&>div>h1]:flex [&>div>h1]:min-h-[var(--control-height-md)] [&>div>h1]:items-center [&>div>h1]:text-[length:var(--font-subhead)] [&>div>h1]:leading-[var(--lh-subhead)] [&>div>p]:text-[length:var(--font-body-lv1)] [&>div>p]:font-[var(--fw-regular)] [&>div>p]:text-[var(--text-tertiary)]',
          '[&>div>h1>.vds-breadcrumb]:[font-size:inherit] [&>div>h1>.vds-breadcrumb]:[line-height:inherit]',
          Boolean(leading) && 'gap-[var(--space-2)] [&>div:last-child]:order-first'
        )}
        title={title}
        description={descriptionAsNotice ? undefined : description}
      />
      {descriptionAsNotice && <Alert tone="info" className="shrink-0" description={description} />}
      <PageBody
        scroll={overlayScroll ? 'none' : scroll}
        className={cx(
          'min-h-0 flex-1 pb-[var(--layout-page-padding)]',
          !overlayScroll && scroll === 'content' && 'auto-rows-max',
          (overlayScroll || scroll === 'none') && 'overflow-hidden grid-rows-[minmax(0,1fr)]'
        )}
      >
        {overlayScroll ? (
          <ScrollArea overlay className="min-h-0">
            <div className="grid auto-rows-max gap-[var(--space-5)]">{children}</div>
          </ScrollArea>
        ) : (
          children
        )}
      </PageBody>
    </Page>
  )
}

export function SettingsGroup({
  children,
  className,
  ...props
}: HTMLAttributes<HTMLDivElement>): React.JSX.Element {
  return (
    <Card
      {...props}
      padding="none"
      className={cx(
        'overflow-hidden rounded-[var(--radius-4)] bg-[var(--bg-white-default)] shadow-none [&>*+*]:border-t [&>*+*]:border-[var(--divider-menu)]',
        className
      )}
    >
      {children}
    </Card>
  )
}

export function SettingsField({
  title,
  description,
  variant = 'default',
  children,
}: {
  title: ReactNode
  description?: ReactNode
  variant?: 'default' | 'panel'
  children: ReactNode
}): React.JSX.Element {
  return (
    <div className="flex min-w-0 items-center justify-between gap-[var(--space-2)] p-[var(--space-3)]">
      <div
        className={cx(
          'grid min-w-0 flex-1',
          variant === 'panel' ? 'gap-[var(--space-2)]' : 'gap-[var(--space-1)]'
        )}
      >
        <div
          className={cx(
            'text-[length:var(--font-body-lv2)] font-[var(--fw-regular)] text-[var(--text-primary)]',
            variant === 'panel'
              ? 'leading-[var(--control-label-line-height)]'
              : 'leading-[var(--lh-body-lv2)]'
          )}
        >
          {title}
        </div>
        {description && (
          <div className="text-[length:var(--font-body-lv1)] font-[var(--fw-regular)] leading-[var(--lh-body-lv1)] text-[var(--text-tertiary)]">
            {description}
          </div>
        )}
      </div>
      <div className="flex min-w-0 shrink-0 items-center justify-end gap-[var(--space-2)]">
        {children}
      </div>
    </div>
  )
}
