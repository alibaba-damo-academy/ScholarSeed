import { Copy } from 'lucide-react'
import { CopyButton } from '../../renderer/src/components/ui'
import type { PdfeTranslate } from './collaboration'

export interface ComponentReference {
  sceneId: string
  componentId: string
  title: string
  description: string
  usage?: string[]
  code?: string
}

export function formatComponentReference(reference: ComponentReference, guidance: string): string {
  const { sceneId, componentId, title, description, usage, code } = reference
  return [
    title,
    description,
    ...(usage?.length ? [usage.join(' / ')] : []),
    guidance,
    'apps/desktop/src/renderer/src/components/examples/ComponentsPage.tsx',
    'PDFE-COMPONENT/1',
    JSON.stringify({
      pageId: 'development-components',
      sceneId,
      componentId,
      ...(usage?.length ? { usage } : {}),
    }),
    ...(code ? ['```tsx', code, '```'] : []),
  ].join('\n')
}

export function ComponentReferenceButton({
  reference,
  usage,
  translate,
}: {
  reference: ComponentReference
  usage?: () => string[]
  translate: PdfeTranslate
}) {
  return (
    <CopyButton
      data-testid={usage ? 'component-copy-usage' : 'component-copy-' + reference.componentId}
      icon={<Copy className="size-[var(--icon-8)]" />}
      iconOnly={Boolean(usage)}
      size="sm"
      tooltip={Boolean(usage)}
      idleLabel={translate(usage ? 'materialsCopyUsage' : 'materialsCopy')}
      copiedLabel={translate('materialsCopied')}
      errorLabel={translate('sceneCopyFailed')}
      stableLabelWidth={false}
      variant="outline"
      getValue={() =>
        formatComponentReference(
          { ...reference, ...(usage ? { usage: usage() } : {}) },
          translate('materialsReferenceGuidance')
        )
      }
      writeText={window.pdfe?.copyComponent}
    />
  )
}
