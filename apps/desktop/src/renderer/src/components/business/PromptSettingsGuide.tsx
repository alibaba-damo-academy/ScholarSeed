import type { ReactNode } from 'react'

import { Button } from '../ui'
import { Icon } from '../../icons'
import { useApp } from '../../store'

export function PromptSettingsGuide({
  className,
  linkLabel,
  linkPrefix,
  prefix,
  suffix,
  page = 'prompts',
}: {
  className?: string
  linkLabel: string
  linkPrefix?: ReactNode
  prefix: ReactNode
  suffix?: ReactNode
  page?: 'prompts' | 'translation'
}): React.JSX.Element {
  const { act } = useApp()

  return (
    <div
      className={`flex flex-wrap items-center gap-x-[var(--space-1)] text-[length:var(--font-body-lv1)] leading-[var(--control-label-line-height)] text-[var(--text-tertiary)]${className ? ` ${className}` : ''}`}
    >
      <span className="whitespace-nowrap">{prefix}</span>
      <span className="inline-flex whitespace-nowrap items-center gap-x-[var(--space-1)]">
        {linkPrefix ? <span>{linkPrefix}</span> : null}
        <Button
          aria-label={linkLabel}
          className="gap-[var(--space-1)] text-[length:var(--font-body-lv1)] leading-[var(--control-label-line-height)]"
          size="content"
          variant="link"
          onClick={() => act.openSettings(page)}
        >
          {linkLabel}
          <Icon name="external" size={12} />
        </Button>
        {suffix ? <span>{suffix}</span> : null}
      </span>
    </div>
  )
}
