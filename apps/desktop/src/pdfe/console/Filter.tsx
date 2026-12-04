import React from 'react'
import {
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../web/components/ui'
import type { PdfeIteration, PdfeIterationManifest } from '../../common/contracts/iterations.ts'
import { PDFE_ITERATION_SCOPES, type PdfeIterationFilter } from './iterations.ts'
import type { PdfeTranslate } from './collaboration.ts'

export function iterationLabel(iteration: PdfeIteration, _translate: PdfeTranslate): string {
  return 'v' + iteration.version
}

export function PdfeIterationFilter({
  manifest,
  value,
  pending,
  translate,
  onChange,
}: {
  manifest: PdfeIterationManifest
  value: PdfeIterationFilter
  pending: boolean
  translate: PdfeTranslate
  onChange: (value: PdfeIterationFilter) => void
}): React.JSX.Element {
  return (
    <section
      aria-label={translate('iterationFilter')}
      className="col-span-2 grid min-w-0 grid-cols-1 gap-[var(--space-1)]"
    >
      <div className="grid min-w-0 grid-cols-2 gap-[var(--space-2)]">
        <div className="grid min-w-0 gap-[var(--space-1)]">
          <Label htmlFor="preview-iteration">{translate('iteration')}</Label>
          <Select
            value={value.version}
            onValueChange={(version) => onChange({ version, scope: 'any' })}
            disabled={pending}
            size="standard"
          >
            <SelectTrigger id="preview-iteration">
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="!z-[var(--z-modal-nested-flyout)]">
              <SelectItem value="all">{translate('iterationAny')}</SelectItem>
              <SelectItem value="unconfirmed">{translate('iterationPending')}</SelectItem>
              {manifest.iterations.map((iteration) => (
                <SelectItem key={iteration.version} value={iteration.version}>
                  {iterationLabel(iteration, translate)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="grid min-w-0 gap-[var(--space-1)]">
          <Label htmlFor="preview-iteration-scope">{translate('iterationScope')}</Label>
          <Select
            value={value.scope}
            onValueChange={(scope) => {
              if (PDFE_ITERATION_SCOPES.includes(scope as PdfeIterationFilter['scope']))
                onChange({ ...value, scope: scope as PdfeIterationFilter['scope'] })
            }}
            disabled={pending || ['all', 'unconfirmed'].includes(value.version)}
            size="standard"
          >
            <SelectTrigger id="preview-iteration-scope">
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="!z-[var(--z-modal-nested-flyout)]">
              <SelectItem value="any">{translate('iterationAny')}</SelectItem>
              <SelectItem value="added">{translate('iterationAdded')}</SelectItem>
              <SelectItem value="updated">{translate('iterationUpdated')}</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>
    </section>
  )
}
