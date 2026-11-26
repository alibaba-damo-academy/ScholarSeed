import { Children, Fragment, cloneElement, isValidElement, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Card } from '../ui'
import { ExampleCard } from './Example'
import {
  businessMenuItems,
  componentNameKeys,
  contentSizedComponentExamples,
  surfaceComponentExamples,
  wideComponentExamples,
} from './catalog'
import { ExampleResetTargetContext } from './context'
import { conversationEntries } from './navigation'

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
  const business = businessMenuItems.some((entry) => entry.id === componentId)
  const branded =
    business ||
    conversationEntries.some((entry) => entry.id === componentId) ||
    componentId.startsWith('conversation-')
  const withSurface =
    branded && (surfaceComponentExamples.has(componentId) || componentId.startsWith('markdown-'))
  return (
    <div
      className="grid min-w-0 content-start gap-[var(--vds-space-8)]"
      data-testid="component-detail"
    >
      <div className={branded ? '@container/component-preview min-w-0' : 'min-w-0'}>
        <div
          className={
            componentId === 'composer'
              ? 'grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,calc(var(--vds-layout-reading-width)/3)),1fr))] items-start gap-[var(--vds-space-5)]'
              : branded
                ? 'grid min-w-0 grid-cols-1 items-start gap-[var(--vds-space-8)] preview-wide:grid-cols-[minmax(var(--vds-component-description-min-width),2fr)_minmax(var(--vds-component-stage-min-width),3fr)]'
                : 'grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,calc(var(--vds-layout-reading-width)/3)),1fr))] items-start gap-[var(--vds-space-5)]'
          }
          data-testid="component-preview-layout"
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
              branded={branded}
              brandBackground={!business}
              example={{
                id: componentId + ':basic',
                title,
                preview: (
                  <div
                    className={
                      wide && !withSurface && !contentSizedComponentExamples.has(componentId)
                        ? 'grid w-full min-w-0 [&>div]:w-full [&>div]:min-w-0 [&>div]:max-w-full'
                        : 'flex min-w-0 items-center justify-center [&>div]:min-w-0 [&>div]:max-w-full'
                    }
                  >
                    {withSurface ? (
                      <Card
                        padding="none"
                        className="mx-auto w-fit min-w-0 max-w-full !gap-0 !rounded-[var(--vds-radius-6)] !border-[length:var(--vds-border-width-1)] !border-[var(--vds-border-default)] !bg-[var(--vds-bg-gray-default)] !px-[var(--vds-space-4)] !py-[var(--vds-space-3)] !shadow-none [&>div]:min-w-0 [&>div]:max-w-full"
                        data-testid="component-preview-surface"
                      >
                        {sample}
                      </Card>
                    ) : (
                      sample
                    )}
                  </div>
                ),
                code,
                reference,
              }}
            />
          </section>
        </div>
      </div>
      <section className="grid min-w-0 gap-[var(--vds-space-4)]" aria-label={t('detail.examples')}>
        <div className="flex min-w-0 items-center justify-between gap-[var(--vds-space-3)]">
          <h2 className="m-0 [font-family:var(--vds-font-serif)] text-[length:var(--vds-font-subhead)] font-[var(--vds-fw-medium)] !text-[color:var(--vds-brand-text-primary)]">
            {t('detail.examples')}
          </h2>
          <div ref={setResetTarget} />
        </div>
        <ExampleResetTargetContext.Provider value={resetTarget}>
          <div className="grid min-w-0 gap-[var(--vds-space-4)]">{content}</div>
        </ExampleResetTargetContext.Provider>
      </section>
    </div>
  )
}
