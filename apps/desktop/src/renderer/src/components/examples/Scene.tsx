import { useContext, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Check, Copy, RotateCcw } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import {
  CopyButton,
  IconButton,
  Tabs,
  TabsList,
  TabsTrigger,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '../ui'
import { ExampleCode } from './Showcase'
import { ExampleNavigationContext, SceneHeaderContext } from './context'

export type SceneReference = (selected: () => string[], code: string) => ReactNode

export function SceneCode({ code }: { code: string }): ReactNode {
  const navigation = useContext(ExampleNavigationContext)
  const { t } = useTranslation('examples')
  return (
    <div className="min-w-0" data-testid="scene-code">
      <div className="pointer-events-none absolute right-[var(--vds-space-4)] top-[var(--vds-space-4)] z-[var(--vds-z-local-control)] opacity-0 group-hover/code-stage:pointer-events-auto group-hover/code-stage:opacity-[var(--vds-opacity-full)] group-focus-within/code-stage:pointer-events-auto group-focus-within/code-stage:opacity-[var(--vds-opacity-full)]">
        <CopyButton
          data-testid="component-copy-code"
          value={code}
          idleLabel={t('shell.copyCode')}
          writeText={navigation?.writeCode}
          icon={<Copy className="size-[var(--vds-icon-8)]" />}
          copiedIcon={<Check className="size-[var(--vds-icon-8)]" />}
        />
      </div>
      <ExampleCode code={code} />
    </div>
  )
}

export function instanceCode(
  name: string,
  module: string,
  props: Record<string, string | boolean>
): string {
  const attributes = Object.entries(props)
    .map(([key, value]) =>
      typeof value === 'boolean' ? `${key}={${value}}` : `${key}=${JSON.stringify(value)}`
    )
    .join(' ')
  return `import { ${name} } from '${module}'\n\nexport function Example() {\n  return <${name} ${attributes} />\n}`
}

export function ResetExample({ onReset }: { onReset: () => void }): ReactNode {
  const { t } = useTranslation('examples')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <IconButton
          size="sm"
          variant="outline"
          label={t('authorization.reset')}
          title={undefined}
          icon={<RotateCcw />}
          onClick={onReset}
        />
      </TooltipTrigger>
      <TooltipContent side="top">{t('authorization.reset')}</TooltipContent>
    </Tooltip>
  )
}

export function Scene({
  controls,
  description,
  code,
  label,
  reference,
  onReset,
  testId,
  stageClassName = '',
  tabsInHeader = false,
  options,
  children,
}: {
  controls: ReactNode
  description: string
  code: string
  label: string
  reference?: SceneReference
  onReset: () => void
  testId?: string
  stageClassName?: string
  tabsInHeader?: boolean
  options?: ReactNode
  children: ReactNode
}): ReactNode {
  const { t } = useTranslation('examples')
  const [mode, setMode] = useState('preview')
  const header = useContext(SceneHeaderContext)
  const tabs = (
    <Tabs className="ml-auto w-fit shrink-0" value={mode} onValueChange={setMode}>
      <TabsList aria-label={t('shell.preview')}>
        <TabsTrigger value="preview">{t('shell.preview')}</TabsTrigger>
        <TabsTrigger value="code">{t('shell.code')}</TabsTrigger>
      </TabsList>
    </Tabs>
  )
  return (
    <div className="grid min-w-0 gap-[var(--vds-space-4)]" data-testid="example-scene">
      <div className="flex flex-wrap items-center gap-[var(--vds-space-2)]">
        {controls}
        {tabsInHeader && header ? createPortal(tabs, header) : tabs}
      </div>
      <p className="m-0 text-[length:var(--vds-font-body-lv2)] leading-[var(--vds-lh-body-lv2)] text-[var(--vds-text-primary)]">
        {description}
      </p>
      {options}
      <div
        data-testid="example-stage"
        className={`group/code-stage group/scene relative grid min-h-[var(--vds-component-preview-height)] min-w-0 content-center rounded-[var(--vds-radius-4)] border border-[var(--vds-divider-default)] bg-[var(--vds-bg-page)] p-[var(--vds-space-4)] pb-[calc(var(--vds-control-height-sm)+var(--vds-space-4))] ${stageClassName}`}
      >
        <div data-testid={testId} className="min-w-0">
          {mode === 'code' ? <SceneCode key={code} code={code} /> : children}
        </div>
        <div className="pointer-events-none absolute bottom-[var(--vds-space-2)] right-[var(--vds-space-2)] z-[var(--vds-z-local-control)] flex items-center gap-[var(--vds-space-2)] opacity-0 group-hover/scene:pointer-events-auto group-hover/scene:opacity-[var(--vds-opacity-full)] group-focus-within/scene:pointer-events-auto group-focus-within/scene:opacity-[var(--vds-opacity-full)]">
          {reference?.(() => [label], code)}
          <ResetExample onReset={onReset} />
        </div>
      </div>
    </div>
  )
}
