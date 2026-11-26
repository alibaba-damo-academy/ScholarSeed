import type { ReactNode } from 'react'
import { ExampleCard, ExampleControls } from './Example'

export type SceneReference = (selected: () => string[], code: string) => ReactNode
type CodeValue =
  string | boolean | number | null | readonly CodeValue[] | { [key: string]: CodeValue | undefined }

export function instanceCode(
  name: string,
  module: string,
  props: Record<string, CodeValue | undefined>
): string {
  const attributes = Object.entries(props)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) =>
      typeof value === 'string'
        ? `${key}=${JSON.stringify(value)}`
        : `${key}={${JSON.stringify(value)}}`
    )
    .join(' ')
  return `import { ${name} } from '${module}'\n\nexport function Example() {\n  return <${name} ${attributes} />\n}`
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
  options?: ReactNode
  children: ReactNode
}): ReactNode {
  return (
    <div className="grid min-w-0 gap-[var(--vds-space-4)]" data-testid="example-scene">
      <ExampleControls onReset={onReset}>{controls}</ExampleControls>
      {options}
      <div data-testid={testId} className={stageClassName}>
        <ExampleCard
          example={{
            id: label,
            title: label,
            description,
            code,
            reference: reference?.(() => [label], code),
            preview: children,
          }}
        />
      </div>
    </div>
  )
}
