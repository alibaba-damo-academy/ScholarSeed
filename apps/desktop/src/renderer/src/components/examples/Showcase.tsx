import { useRef, useState, type ReactNode } from 'react'
import { Copy } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { SceneHeaderContext } from './context'
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
  Tabs,
  TabsList,
  TabsTrigger,
  TabsContent,
  CopyButton,
} from '../ui'

export function ExampleCode({ code }: { code: string }): ReactNode {
  return (
    <pre className="m-0 w-full min-w-0 max-w-full whitespace-pre-wrap break-words font-[var(--vds-font-mono)] text-[length:var(--vds-font-body-lv1)] leading-[var(--vds-lh-body-lv1)] text-[var(--vds-text-primary)]">
      <code>{code}</code>
    </pre>
  )
}

export function Showcase({
  title,
  description,
  descriptionClassName,
  previewOnly = false,
  sample,
  code,
  children,
  usageLabel,
  reference,
  usageReference,
  writeCode,
}: {
  title: string
  description: string
  descriptionClassName?: string
  previewOnly?: boolean
  sample: ReactNode
  code: string
  children: ReactNode
  usageLabel: string
  reference?: ReactNode
  usageReference?: (selected: () => string[]) => ReactNode
  writeCode?: (text: string) => Promise<void>
}): ReactNode {
  const { t } = useTranslation('examples')
  const [mode, setMode] = useState('preview')
  const [sceneHeader, setSceneHeader] = useState<HTMLDivElement | null>(null)
  const usage = useRef<HTMLDivElement>(null)
  const selectedUsage = () =>
    [
      ...(usage.current?.querySelectorAll(
        '[role="tab"][aria-selected="true"], button[aria-pressed="true"]'
      ) ?? []),
    ]
      .filter((element) => element.getClientRects().length > 0)
      .map((element) => element.textContent?.trim() ?? '')
      .filter(Boolean)
  const previewContent = (
    <div
      className="mx-auto grid min-h-40 w-full max-w-4xl content-center justify-items-stretch"
      data-testid="component-core"
    >
      {sample}
    </div>
  )
  return (
    <SceneHeaderContext.Provider value={sceneHeader}>
      <div
        className="grid min-w-0 content-start gap-[var(--vds-space-6)]"
        data-testid="component-detail"
      >
        <Card className="!gap-0 !p-0 !shadow-none overflow-hidden">
          <Tabs value={mode} onValueChange={setMode} className="!gap-0">
            <div className="group/component relative bg-[var(--vds-bg-page)] p-[var(--vds-space-6)]">
              <div className="pointer-events-none absolute bottom-[var(--vds-space-2)] right-[var(--vds-space-2)] z-[var(--vds-z-local-control)] opacity-0 group-hover/component:pointer-events-auto group-hover/component:opacity-[var(--vds-opacity-full)] group-focus-within/component:pointer-events-auto group-focus-within/component:opacity-[var(--vds-opacity-full)]">
                {reference}
              </div>
              {previewOnly ? (
                previewContent
              ) : (
                <TabsContent value="preview">{previewContent}</TabsContent>
              )}
              {!previewOnly && (
                <TabsContent value="code">
                  <CopyButton
                    data-testid="component-copy-code"
                    value={code}
                    writeText={writeCode}
                    icon={<Copy className="size-[var(--vds-icon-8)]" />}
                  />
                  <div className="max-h-96 overflow-auto">
                    <ExampleCode code={code} />
                  </div>
                </TabsContent>
              )}
            </div>
            <div className="grid gap-[var(--vds-space-3)] border-t border-[var(--vds-border-default)] bg-[var(--vds-surface-muted)] p-[var(--vds-space-5)]">
              <div className="flex flex-wrap items-start justify-between gap-[var(--vds-space-4)]">
                <CardTitle>{title}</CardTitle>
                {!previewOnly && (
                  <TabsList aria-label={t('shell.preview')}>
                    <TabsTrigger value="preview">{t('shell.preview')}</TabsTrigger>
                    <TabsTrigger value="code">{t('shell.code')}</TabsTrigger>
                  </TabsList>
                )}
              </div>
              <CardDescription className={descriptionClassName}>{description}</CardDescription>
            </div>
          </Tabs>
        </Card>
        <Card className="!bg-[var(--vds-surface-muted)] !shadow-none">
          <CardHeader className="!flex flex-row flex-wrap items-center justify-between">
            <CardTitle>{usageLabel}</CardTitle>
            <div ref={setSceneHeader} data-testid="scene-header-controls" />
          </CardHeader>
          <CardContent
            ref={usage}
            className="group/usage relative min-h-80 [&>div]:min-h-0 [&>div>section]:!border-0 [&>div>section]:!bg-transparent [&>div>section]:!p-0 [&>div>section]:!shadow-none [&>div>section>h2]:hidden"
          >
            {children}
            <div className="pointer-events-none absolute bottom-[var(--vds-space-2)] right-[var(--vds-space-2)] z-[var(--vds-z-local-control)] opacity-0 group-hover/usage:pointer-events-auto group-hover/usage:opacity-[var(--vds-opacity-full)] group-focus-within/usage:pointer-events-auto group-focus-within/usage:opacity-[var(--vds-opacity-full)]">
              {usageReference?.(selectedUsage)}
            </div>
          </CardContent>
        </Card>
      </div>
    </SceneHeaderContext.Provider>
  )
}
