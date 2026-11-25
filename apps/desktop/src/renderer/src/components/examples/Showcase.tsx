import { Children, Fragment, cloneElement, isValidElement, useRef, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { ExampleCard } from './Example'
import { componentNameKeys, wideComponentExamples } from './catalog'

export { ExampleCode } from './Example'

export function selectedContent(children: ReactNode, id: string): ReactNode {
  for (const child of Children.toArray(children)) {
    if (!isValidElement<{ id?: string; children?: ReactNode; className?: string }>(child)) continue
    if (child.type === 'section' && child.props.id === id) {
      return cloneElement(child, {
        className: 'grid min-w-0 gap-[var(--vds-space-4)]',
        children: Children.toArray(child.props.children).filter(
          (item) => !isValidElement(item) || item.type !== 'h2'
        ),
      })
    }
    if (child.props.children) {
      const nested = selectedContent(child.props.children, id)
      if (nested)
        return typeof child.type === 'string' || child.type === Fragment
          ? nested
          : cloneElement(child, { children: nested })
    }
  }
  return null
}

export function Showcase({
  componentId = '',
  title,
  description,
  sample,
  code,
  children,
  reference,
  usageReference,
}: {
  componentId?: string
  title: string
  description: string
  sample: ReactNode
  code: string
  children: ReactNode
  reference?: ReactNode
  usageReference?: (selected: () => string[]) => ReactNode
}): ReactNode {
  const { t } = useTranslation('examples')
  const name = Object.hasOwn(componentNameKeys, componentId)
    ? t(componentNameKeys[componentId as keyof typeof componentNameKeys])
    : title
  const usage = useRef<HTMLDivElement>(null)
  const wide =
    wideComponentExamples.has(componentId) ||
    componentId.startsWith('markdown-') ||
    componentId.startsWith('openui-')
  const content = selectedContent(children, componentId) ?? children
  const selectedUsage = () =>
    Array.from(
      usage.current?.querySelectorAll(
        '[role="tab"][aria-selected="true"], button[aria-pressed="true"]'
      ) ?? []
    )
      .filter((element) => element.getClientRects().length > 0)
      .map((element) => element.textContent?.trim() ?? '')
      .filter(Boolean)
  return (
    <div
      className="grid min-w-0 content-start gap-[var(--vds-space-8)]"
      data-testid="component-detail"
    >
      <div
        className={
          wide
            ? 'grid min-w-0 gap-[var(--vds-space-5)]'
            : 'grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,calc(var(--vds-layout-reading-width)/3)),1fr))] items-start gap-[var(--vds-space-5)]'
        }
      >
        <header className="grid min-w-0 gap-[var(--vds-space-3)]">
          <h1 className="m-0 [font-family:var(--vds-font-serif)] text-[length:var(--vds-font-headline)] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-headline)] !text-[color:var(--vds-brand-text-primary)]">
            {name}
          </h1>
          <p className="m-0 text-[length:var(--vds-font-body-lv2)] leading-[var(--vds-lh-body-lv2)] text-[var(--vds-text-primary)]">
            {description}
          </p>
        </header>
        <section className="min-w-0" aria-label={t('detail.preview')}>
          <ExampleCard
            basic
            example={{
              id: componentId + ':basic',
              title,
              preview: (
                <div
                  className={
                    wide
                      ? 'grid w-full min-w-0 [&>div]:min-w-0 [&>div]:max-w-full'
                      : 'flex min-w-0 items-center justify-center [&>div]:min-w-0 [&>div]:max-w-full'
                  }
                >
                  {sample}
                </div>
              ),
              code,
              reference,
            }}
          />
        </section>
      </div>
      <section className="grid min-w-0 gap-[var(--vds-space-4)]" aria-label={t('detail.examples')}>
        <h2 className="m-0 [font-family:var(--vds-font-serif)] text-[length:var(--vds-font-subhead)] font-[var(--vds-fw-medium)] !text-[color:var(--vds-brand-text-primary)]">
          {t('detail.examples')}
        </h2>
        <div ref={usage} className="grid min-w-0 gap-[var(--vds-space-4)]">
          {content}
        </div>
        {usageReference?.(selectedUsage)}
      </section>
    </div>
  )
}
