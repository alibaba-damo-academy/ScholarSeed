import { Children, Fragment, isValidElement, useContext, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Code2, Copy, Eye, RotateCcw } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import {
  Button,
  Card,
  CopyButton,
  EllipsisText,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '../ui'
import { ExampleNavigationContext, ExampleResetTargetContext } from './context'

export interface ExampleDefinition {
  id: string
  title: string
  description?: string
  preview: ReactNode
  code: string
  wide?: boolean
  fullWidth?: boolean
  reference?: ReactNode
}

export function bilingualTitle(localized: string, english: string): string {
  return localized === english ? localized : `${localized}/${english}`
}

export function ExampleCode({ code }: { code: string }): ReactNode {
  return (
    <pre className="m-0 min-w-0 max-w-full whitespace-pre-wrap break-words font-[var(--vds-font-mono)] text-[length:var(--vds-font-body-lv1)] leading-[var(--vds-lh-body-lv1)] text-[var(--vds-text-primary)]">
      <code>{code}</code>
    </pre>
  )
}

export function ExampleCard({
  example,
  basic = false,
  branded = false,
  brandBackground = branded,
}: {
  example: ExampleDefinition
  basic?: boolean
  branded?: boolean
  brandBackground?: boolean
}): ReactNode {
  const { t } = useTranslation('examples')
  const navigation = useContext(ExampleNavigationContext)
  const [mode, setMode] = useState('preview')
  return (
    <Card
      padding="none"
      className={`group/example relative h-full min-w-0 overflow-hidden !gap-0 !shadow-none ${branded ? '!rounded-[var(--vds-radius-6)] !border-0' : ''}`}
      data-testid={basic ? 'component-basic-preview' : 'component-example-card'}
      data-example-id={example.id}
    >
      <Tabs
        value={mode}
        onValueChange={setMode}
        className={`h-full !gap-0 ${basic ? 'grid-rows-[minmax(0,1fr)]' : 'grid-rows-[auto_minmax(0,1fr)]'}`}
      >
        <div
          className={`${basic ? 'absolute right-[var(--vds-space-3)] top-[var(--vds-space-3)] z-[var(--vds-z-local-control)]' : 'grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-[var(--vds-space-3)] gap-y-[var(--vds-space-1)] bg-[var(--vds-bg-white-default)] p-[var(--vds-space-4)]'}`}
        >
          {!basic && (
            <div className="min-w-0">
              <h3 className="m-0 min-w-0 text-[length:var(--vds-font-body-lv2)] font-[var(--vds-fw-medium)] text-[var(--vds-text-primary)]">
                <EllipsisText tooltipPortalled>{example.title}</EllipsisText>
              </h3>
            </div>
          )}
          <div className="opacity-0 group-hover/example:opacity-[var(--vds-opacity-full)] group-focus-within/example:opacity-[var(--vds-opacity-full)]">
            <TabsList aria-label={example.title} className="!h-[var(--vds-control-height-sm)]">
              <TabsTrigger
                value="preview"
                aria-label={t('shell.preview')}
                className="!h-full !min-h-0 !py-0"
              >
                <Eye aria-hidden className="size-[var(--vds-icon-8)]" />
              </TabsTrigger>
              <TabsTrigger
                value="code"
                aria-label={t('shell.code')}
                className="!h-full !min-h-0 !py-0"
              >
                <Code2 aria-hidden className="size-[var(--vds-icon-8)]" />
              </TabsTrigger>
            </TabsList>
          </div>
          {!basic && example.description && (
            <p className="col-span-full m-0 min-w-0 text-[length:var(--vds-font-body-lv1)] leading-[var(--vds-lh-body-lv1)] text-[var(--vds-text-secondary)]">
              <EllipsisText tooltipPortalled>{example.description}</EllipsisText>
            </p>
          )}
        </div>
        <div
          className={`relative grid min-w-0 content-center ${
            branded
              ? `min-h-[var(--vds-component-stage-min-height)] p-[var(--vds-space-8)] ${mode === 'code' ? 'bg-[var(--vds-bg-gray-default)]' : brandBackground ? 'bg-[image:var(--vds-component-stage-background)] bg-cover bg-center' : 'bg-[light-dark(var(--vds-fill-2),var(--vds-bg-page))]'}`
              : 'min-h-[var(--vds-component-preview-height)] bg-[light-dark(var(--vds-fill-2),var(--vds-bg-page))] p-[var(--vds-space-5)] pb-[calc(var(--vds-control-height-sm)+var(--vds-space-5))]'
          }`}
          data-testid="example-stage"
        >
          <TabsContent
            value="preview"
            hidden={false}
            aria-hidden={mode !== 'preview'}
            inert={mode !== 'preview'}
            className={`min-w-0 !m-0 ${mode === 'code' ? 'invisible pointer-events-none' : ''}`}
            data-testid={basic ? 'component-core' : 'example-preview'}
          >
            {example.preview}
          </TabsContent>
          <TabsContent
            value="code"
            className={`absolute inset-[var(--vds-space-5)] bottom-[calc(var(--vds-control-height-sm)+var(--vds-space-5))] min-w-0 !m-0 overflow-auto ${branded ? 'rounded-[var(--vds-radius-4)] bg-[var(--vds-bg-gray-default)] p-[var(--vds-space-4)]' : ''}`}
            data-testid="scene-code"
          >
            <ExampleCode code={example.code} />
          </TabsContent>
          <div className="absolute bottom-[var(--vds-space-2)] right-[var(--vds-space-2)] z-[var(--vds-z-local-control)] flex gap-[var(--vds-space-2)] opacity-0 group-hover/example:opacity-[var(--vds-opacity-full)] group-focus-within/example:opacity-[var(--vds-opacity-full)]">
            <CopyButton
              iconOnly
              tooltip
              size="sm"
              variant="outline"
              data-testid="component-copy-code"
              value={example.code}
              idleLabel={t('shell.copyCode')}
              writeText={navigation?.writeCode}
              icon={<Copy />}
            />
          </div>
        </div>
      </Tabs>
    </Card>
  )
}

export function ExampleGrid({ examples }: { examples: ExampleDefinition[] }): ReactNode {
  return (
    <div
      className="grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,max(calc((100%_-_var(--vds-space-4))_/_2),calc(var(--vds-layout-reading-width)_/_3))),1fr))] gap-[var(--vds-space-4)]"
      data-testid="component-example-grid"
    >
      {examples.map((example) => (
        <div
          key={example.id}
          className={example.fullWidth ? 'col-span-full grid min-w-0' : 'grid min-w-0'}
        >
          <ExampleCard example={example} />
        </div>
      ))}
    </div>
  )
}

export function ExampleChoice({
  label,
  value,
  options,
  onChange,
}: {
  label: string
  value: string
  options: readonly { value: string; label: string; hint?: string }[]
  onChange: (value: string) => void
}): ReactNode {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-[var(--vds-space-2)]">
      <span className="text-[length:var(--vds-font-body-lv2)] text-[var(--vds-text-secondary)]">
        {label}
      </span>
      <Tabs value={value} onValueChange={onChange} className="w-fit !gap-0">
        <TabsList aria-label={label} className="!h-[var(--vds-control-height-sm)]">
          {options.map((option) => (
            <TabsTrigger
              key={option.value}
              value={option.value}
              hint={option.hint}
              className="!min-h-0 !h-full !py-0"
            >
              {option.label}
            </TabsTrigger>
          ))}
        </TabsList>
        {options.map((option) => (
          <TabsContent key={option.value} value={option.value} className="sr-only">
            {option.label}
          </TabsContent>
        ))}
      </Tabs>
    </div>
  )
}

export function ExampleCategories({
  label,
  value,
  options,
  onChange,
  children,
  wrap = false,
}: {
  label: string
  value: string
  options: readonly { value: string; label: string }[]
  onChange: (value: string) => void
  children: ReactNode
  wrap?: boolean
}): ReactNode {
  if (options.length <= 1)
    return <div className="grid min-w-0 gap-[var(--vds-space-4)]">{children}</div>
  return (
    <Tabs value={value} onValueChange={onChange} className="!gap-[var(--vds-space-4)]">
      <TabsList
        aria-label={label}
        appearance="navigation"
        className={
          wrap
            ? '!max-w-full !flex-wrap !gap-y-[var(--vds-space-2)]'
            : '!max-w-full !flex-nowrap !overflow-x-auto !whitespace-nowrap'
        }
      >
        {options.map((option) => (
          <TabsTrigger
            key={option.value}
            value={option.value}
            className="shrink-0 !h-auto !px-[var(--vds-space-1)] !pt-[var(--vds-space-2)] !pb-[var(--vds-space-4)]"
          >
            {option.label}
          </TabsTrigger>
        ))}
      </TabsList>
      <TabsContent value={value} className="grid min-w-0 gap-[var(--vds-space-4)]">
        {children}
      </TabsContent>
    </Tabs>
  )
}

export function ExampleControls({
  children,
  onReset,
}: {
  children?: ReactNode
  onReset: () => void
}): ReactNode {
  const { t } = useTranslation('examples')
  const headerTarget = useContext(ExampleResetTargetContext)
  const containsControls = (nodes: ReactNode): boolean =>
    Children.toArray(nodes).some((node) =>
      isValidElement<{ children?: ReactNode }>(node) && node.type === Fragment
        ? containsControls(node.props.children)
        : true
    )
  const hasControls = containsControls(children)
  const resetTarget = hasControls ? null : headerTarget
  const reset = (
    <Button className="ml-auto" size="sm" variant="ghost" icon={<RotateCcw />} onClick={onReset}>
      {t('detail.reset')}
    </Button>
  )
  return (
    <>
      {(hasControls || !resetTarget) && (
        <div
          className="flex min-w-0 flex-wrap items-center gap-[var(--vds-space-3)]"
          data-testid="component-example-controls"
        >
          {children}
          {!resetTarget && reset}
        </div>
      )}
      {resetTarget && createPortal(reset, resetTarget)}
    </>
  )
}

export function ExampleCompositions({ examples }: { examples: ExampleDefinition[] }): ReactNode {
  const { t } = useTranslation('examples')
  if (!examples.length) return null
  return (
    <section
      className="grid min-w-0 gap-[var(--vds-space-8)]"
      aria-label={t('detail.combinations')}
    >
      <h2 className="m-0 [font-family:var(--vds-font-serif)] text-[length:var(--vds-font-subhead)] font-[var(--vds-fw-medium)] !text-[color:var(--vds-brand-text-primary)]">
        {t('detail.combinations')}
      </h2>
      <ExampleGrid examples={examples} />
    </section>
  )
}
