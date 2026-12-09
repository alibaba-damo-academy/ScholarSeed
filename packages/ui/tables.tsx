import React, { createContext, useContext, type ReactNode } from 'react'
import { defineComponent, type DefinedComponent } from '@openuidev/react-lang'
import type { z } from 'zod/v4'
import { datasetTSV, type DataValue } from '../../apps/desktop/src/web/components/ui/statistics'

export const CONVERSATION_TABLE = 'Table'

export interface ConversationTableProps {
  columns: string[]
  rows: ReactNode[][]
  /** Tab-separated source for the copy port; omitted when any cell renders a component. */
  copyText?: string
}
export const ConversationTableContext = createContext<React.ComponentType<ConversationTableProps> | null>(null)

interface ColumnElement {
  props?: { label?: unknown; data?: unknown }
}

type Literal = string | number | boolean | null | undefined

function literal(cell: unknown): cell is Literal {
  return cell === null || cell === undefined || ['string', 'number', 'boolean'].includes(typeof cell)
}

function value(cell: Literal): DataValue {
  if (cell === null || cell === undefined) return null
  return typeof cell === 'string' || (typeof cell === 'number' && Number.isFinite(cell)) ? cell : String(cell)
}

/** Lets the host own table layout while keeping the upstream Table/Col language contract. */
export function hostedTable(definition: DefinedComponent<z.ZodObject>) {
  const Original = definition.component
  return defineComponent({
    name: definition.name,
    props: definition.props,
    description: definition.description,
    component: context => {
      const Host = useContext(ConversationTableContext)
      if (!Host) return <Original {...context} />
      const columns = ((context.props as { columns?: ColumnElement[] }).columns ?? [])
        .filter(column => column?.props)
        .map(column => {
          const data = column.props?.data
          return { label: String(column.props?.label ?? ''), data: Array.isArray(data) ? data : data == null ? [] : [data] }
        })
      if (!columns.length) return null
      const count = Math.max(...columns.map(column => column.data.length))
      const cells = Array.from({ length: count }, (_, row) => columns.map(column => column.data[row]))
      const labels = columns.map(column => column.label)
      const copyText = cells.every(row => row.every(literal))
        ? datasetTSV({
          columns: labels.map((label, index) => ({ key: String(index), label })),
          rows: cells.map((row, index) => ({ id: String(index), values: (row as Literal[]).map(value) })),
        })
        : undefined
      return <Host
        columns={labels}
        rows={cells.map(row => row.map(cell => (literal(cell) ? String(cell ?? '') : context.renderNode(cell))))}
        copyText={copyText}
      />
    },
  })
}
