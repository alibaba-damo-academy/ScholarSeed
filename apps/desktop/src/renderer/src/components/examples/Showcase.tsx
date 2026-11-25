import { Children, Fragment, cloneElement, isValidElement, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { ExampleCard, ExampleCategories } from './Example'
import {
  categorizedComponentExamples,
  componentExampleCategoryKeys,
  componentNameKeys,
  wideComponentExamples,
} from './catalog'
import { ExampleResetTargetContext } from './context'

export { ExampleCode } from './Example'

const DEFAULT_EXAMPLE_CATEGORY = 'types'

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
  const [resetTarget, setResetTarget] = useState<HTMLDivElement | null>(null)
  const wide =
    wideComponentExamples.has(componentId) ||
    componentId.startsWith('markdown-') ||
    componentId.startsWith('openui-')
  const content = selectedContent(children, componentId) ?? children
  const categoryLabel = Object.hasOwn(componentExampleCategoryKeys, componentId)
    ? t(componentExampleCategoryKeys[componentId as keyof typeof componentExampleCategoryKeys])
    : t('detail.appearance')
  return (
    <div
      className="grid min-w-0 content-start gap-[var(--vds-space-8)]"
      data-testid="component-detail"
    >
      <div className="grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,calc(var(--vds-layout-reading-width)/3)),1fr))] items-start gap-[var(--vds-space-5)]">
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
        <div className="flex min-w-0 items-center justify-between gap-[var(--vds-space-3)]">
          <h2 className="m-0 [font-family:var(--vds-font-serif)] text-[length:var(--vds-font-subhead)] font-[var(--vds-fw-medium)] !text-[color:var(--vds-brand-text-primary)]">
            {t('detail.examples')}
          </h2>
          <div ref={setResetTarget} />
        </div>
        <ExampleResetTargetContext.Provider value={resetTarget}>
          <div className="grid min-w-0 gap-[var(--vds-space-4)]">
            {categorizedComponentExamples.has(componentId) ? (
              content
            ) : (
              <ExampleCategories
                label={t('detail.classification')}
                value={DEFAULT_EXAMPLE_CATEGORY}
                options={[{ value: DEFAULT_EXAMPLE_CATEGORY, label: categoryLabel }]}
                onChange={() => undefined}
              >
                <ExampleResetTargetContext.Provider value={resetTarget}>
                  {content}
                </ExampleResetTargetContext.Provider>
              </ExampleCategories>
            )}
          </div>
        </ExampleResetTargetContext.Provider>
      </section>
    </div>
  )
}
