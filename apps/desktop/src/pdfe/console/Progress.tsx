import React from 'react'
import {
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../renderer/src/components/ui'
import type { PdfeTranslate } from './collaboration.ts'

export const PDFE_STAGES = [
  'prototypeComplete',
  'designComplete',
  'developmentComplete',
  'reviewComplete',
] as const

export function PdfeProgressSelect({
  value,
  onChange,
  translate,
  id,
  label,
  all = false,
}: {
  value: string
  onChange: (value: string) => void
  translate: PdfeTranslate
  id: string
  label: string
  all?: boolean
}): React.JSX.Element {
  return (
    <div className="grid min-w-0 gap-[var(--space-1)]">
      <Label htmlFor={id}>{label}</Label>
      <Select value={value} onValueChange={onChange} size="standard">
        <SelectTrigger id={id}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent className="!z-[var(--z-modal-nested-flyout)]">
          {all && <SelectItem value="all">{translate('iterationAny')}</SelectItem>}
          {PDFE_STAGES.map((stage) => (
            <SelectItem key={stage} value={stage}>
              {translate(stage)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}
