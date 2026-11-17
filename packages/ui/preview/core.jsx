import React from 'react'
import { entries } from './inventory'
import { registeredExamples } from './samples/registered.mjs'
import { generate } from './schema.mjs'
import { rules } from './rules.mjs'
import { RegisteredPreview, Boundary } from './bindings'

const presets = registeredExamples(entries)
const entryFor = name => entries.find(entry => entry.name === name || entry.aliases.includes(name))
export function coreData(name) {
  const entry = entryFor(name)
  return entry ? structuredClone(presets[entry.name]?.[0]?.data ?? entry.initial ?? generate(entry.schema, `${entry.name}:42`, rules, 'normal')) : {}
}
export function CorePreview({ name }) {
  const entry = entryFor(name)
  const [draft, setDraft] = React.useState({})
  const data = React.useMemo(() => coreData(name), [name])
  if (!entry) return null
  return <Boundary key={name}><RegisteredPreview name={entry.name} contract={entry} data={data} draft={draft} onDraft={setDraft} onAction={() => undefined} onOpenSidebar={() => undefined} onOpenWebSource={() => undefined} /></Boundary>
}
