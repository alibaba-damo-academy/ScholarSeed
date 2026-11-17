import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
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
} from '../ui'

export function Showcase({
  title,
  description,
  sample,
  code,
  children,
  usageLabel,
}: {
  title: string
  description: string
  sample: ReactNode
  code: string
  children: ReactNode
  usageLabel: string
}): ReactNode {
  const { t } = useTranslation('examples')
  const [mode, setMode] = useState('preview')
  return (
    <div className="grid min-w-0 gap-[var(--vds-space-6)]" data-testid="component-detail">
      <Card className="!p-0 !shadow-none">
        <Tabs value={mode} onValueChange={setMode}>
          <div className="grid gap-[var(--vds-space-3)] border-b border-[var(--vds-border-default)] p-[var(--vds-space-5)]">
            <div className="flex flex-wrap items-start justify-between gap-[var(--vds-space-4)]">
              <CardTitle>{title}</CardTitle>
              <TabsList aria-label={t('shell.preview')}>
                <TabsTrigger value="preview">{t('shell.preview')}</TabsTrigger>
                <TabsTrigger value="code">{t('shell.code')}</TabsTrigger>
              </TabsList>
            </div>
            <CardDescription>{description}</CardDescription>
          </div>
          <div className="p-[var(--vds-space-6)]">
            <TabsContent value="preview">
              <div
                className="mx-auto grid min-h-40 w-full max-w-4xl content-center justify-items-stretch"
                data-testid="component-core"
              >
                {sample}
              </div>
            </TabsContent>
            <TabsContent value="code">
              <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-words font-[var(--vds-font-mono)] text-[length:var(--vds-font-caption)]">
                <code>{code}</code>
              </pre>
            </TabsContent>
          </div>
        </Tabs>
      </Card>
      <Card className="!shadow-none">
        <CardHeader>
          <CardTitle>{usageLabel}</CardTitle>
        </CardHeader>
        <CardContent className="min-h-80 [&>div]:min-h-0 [&>div>section]:!border-0 [&>div>section]:!p-0 [&>div>section]:!shadow-none [&>div>section>h2]:hidden">
          {children}
        </CardContent>
      </Card>
    </div>
  )
}
