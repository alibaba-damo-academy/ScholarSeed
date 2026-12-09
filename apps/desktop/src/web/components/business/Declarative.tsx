import React, { useContext, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { ConversationSurface } from '../../../../../../packages/ui/renderer'
import { conversationLibrary } from '../../../../../../packages/ui/library'
import {
  chartDataset,
  ConversationChartContext,
  type ConversationChartProps,
} from '../../../../../../packages/ui/charts'
import {
  OPENUI_SLOT,
  type ConversationDocument,
  type ConversationLayout,
} from '../../../../../../packages/ui/document'
import {
  ConversationTableContext,
  type ConversationTableProps,
} from '../../../../../../packages/ui/tables'
import { bindConversationLayout } from '../../../../../../packages/ui/layout'
import { validateEnvelope } from '../../../../../../packages/ui/validation'
import type { PublicComponentProps } from '../../contracts/components'
import { conversationTheme, useConversationMode } from '../../design/conversation'
import { PublicComponentsContext } from './publicComponents'
import { PlotFrame } from '../primitive/Plot'
import { Tabulation } from '../primitive/Tabulation'
import { writeClipboard } from '../primitive/clipboard'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../ui'

export const registeredConversationLibrary = conversationLibrary

function ConversationChart(props: ConversationChartProps): React.JSX.Element {
  const { t } = useTranslation('ui')
  const dataset = chartDataset(
    props.data,
    { category: t('chart.category'), value: t('chart.value'), series: t('chart.series') },
    props.horizontal
  )
  return (
    <PlotFrame dataset={dataset} title={props.title || t('chart.label')} onCopy={writeClipboard}>
      {props.children}
    </PlotFrame>
  )
}

function ConversationTable({ columns, rows, copyText }: ConversationTableProps): React.JSX.Element {
  return (
    <Tabulation copyText={copyText} onCopy={writeClipboard}>
      <Table density="compact">
        <TableHeader>
          <TableRow>
            {columns.map((label, index) => (
              <TableHead key={index}>{label}</TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((cells, row) => (
            <TableRow key={row}>
              {cells.map((cell, column) => (
                <TableCell key={column}>{cell}</TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Tabulation>
  )
}

export function DeclarativeContent({
  data,
  layout,
}: {
  data: Record<string, unknown>
  layout?: ConversationLayout
}): React.JSX.Element {
  const { t } = useTranslation('skills')
  const mode = useConversationMode()
  const errorLabel = t('plugin.conversationContentFailed')
  const description = useMemo<ConversationDocument | null>(() => {
    try {
      return validateEnvelope(
        layout
          ? bindConversationLayout(
              layout,
              data,
              Object.keys(registeredConversationLibrary.components)
            )
          : (data.document ?? data)
      )
    } catch {
      return null
    }
  }, [data, layout])
  if (!description) return <p role="alert">{errorLabel}</p>
  return (
    <ConversationChartContext.Provider value={ConversationChart}>
      <ConversationTableContext.Provider value={ConversationTable}>
        <ConversationSurface
          document={description}
          library={registeredConversationLibrary}
          mode={mode}
          theme={conversationTheme}
          loadingLabel={t('plugin.loading')}
          errorLabel={errorLabel}
          onError={(code) => console.info('[conversation-ui]', { code })}
        />
      </ConversationTableContext.Provider>
    </ConversationChartContext.Provider>
  )
}

export function RegisteredContent(props: PublicComponentProps): React.JSX.Element {
  const { t } = useTranslation('skills')
  const registered = useContext(PublicComponentsContext)
  if (props.slot === OPENUI_SLOT) return <DeclarativeContent {...props} />
  const component = registered.get(props.slot)
  return component ? (
    <>{component.render({ ...props, data: { ...props.data, ...props.draft } })}</>
  ) : (
    <p role="alert">{t('plugin.unavailable')}</p>
  )
}
