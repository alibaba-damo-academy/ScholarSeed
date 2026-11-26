import type { JSX } from 'react'
import { Divider } from '../../components/ui'

export function SessionDropIndicator({
  nested = false,
  after = false,
  label,
}: {
  nested?: boolean
  after?: boolean
  label?: string
}): JSX.Element {
  return (
    <div
      aria-hidden={label ? undefined : true}
      className={`pointer-events-none absolute right-0 z-[var(--z-local-control)] h-0 ${nested ? 'left-[calc(var(--space-10)+var(--space-2))]' : 'left-0'} ${after ? 'bottom-0' : 'top-0'}`}
    >
      <Divider
        aria-hidden="true"
        className="[--divider-color:var(--border-brand)] [--divider-margin-horizontal:0]"
      />
      <span
        aria-hidden="true"
        className="absolute left-0 top-0 size-[var(--space-1)] -translate-y-1/2 rounded-full bg-[var(--border-brand)]"
      />
      {label && (
        <span
          role="status"
          className="absolute bottom-[var(--space-half)] right-0 max-w-full rounded-[var(--radius-4)] bg-[var(--surface-raised)] px-[var(--space-2)] py-[var(--space-half)] text-[length:var(--font-caption)] leading-[var(--lh-caption)] text-[var(--text-primary)] shadow-[var(--shadow-1-center)]"
        >
          {label}
        </span>
      )}
    </div>
  )
}
