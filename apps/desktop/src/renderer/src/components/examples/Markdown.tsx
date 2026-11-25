import { useContext, useState, type JSX } from 'react'
import { useTranslation } from 'react-i18next'
import { MarkdownContent } from '../primitive/Markdown'
import { Formula } from '../primitive/Formula'
import { Plot } from '../primitive/Plot'
import { Tabulation } from '../primitive/Tabulation'
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '../ui'
import previewFirst from '../../assets/banner2.webp'
import previewSecond from '../../assets/banner3.webp'
import {
  upstreamCollection,
  upstreamEntries,
} from '../../../../../../../packages/ui/preview/upstream'
import { chartExamples } from '../../../../../../../packages/ui/preview/samples/charts.mjs'
import { CitationSample } from './Citations'
import { ExampleNavigationContext } from './context'
import { instanceCode, type SceneReference } from './Scene'
import { bilingualTitle, ExampleControls, ExampleGrid } from './Example'
import { markdownTypes, type MarkdownKind, type MarkdownVariant } from './prose'

const SAMPLE_CITATION = 'https://example.org/research'
const ignoreOpen = (): void => undefined

function TableCitations(): JSX.Element {
  const { t } = useTranslation('examples')
  const navigation = useContext(ExampleNavigationContext)
  const headers = [
    t('markdownExamples.tableExample.item'),
    t('markdownExamples.tableExample.value'),
    t('markdownExamples.tableExample.source'),
  ]
  const rows = [
    [t('markdownExamples.tableExample.first'), '12', t('citationPreview.sample.web')],
    [t('markdownExamples.tableExample.second'), '—', ''],
    [t('markdownExamples.tableExample.third'), '', t('markdownExamples.tableExample.pending')],
  ]
  const notes = t('markdownExamples.tableExample.notes')
  return (
    <>
      <Tabulation
        notes={notes}
        copyText={[headers.join('\t'), ...rows.map((row) => row.join('\t')), notes].join('\n')}
        onCopy={navigation?.writeCode}
      >
        <Table>
          <TableHeader>
            <TableRow>
              {headers.map((header) => (
                <TableHead key={header}>{header}</TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row, index) => (
              <TableRow key={index}>
                {row.map((value, column) => (
                  <TableCell key={column}>
                    {column === 2 && index === 0 ? (
                      <CitationSample kind="markers" scene="web" />
                    ) : (
                      value
                    )}
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Tabulation>
      <CitationSample kind="sources" sourceScene="web" />
    </>
  )
}

export function MarkdownSample({
  kind,
  scene,
}: {
  kind: MarkdownKind
  scene?: string
}): JSX.Element {
  const { t } = useTranslation('examples')
  const navigation = useContext(ExampleNavigationContext)
  const definition = markdownTypes.find((item) => item.id === kind) ?? markdownTypes[0]
  const selected: MarkdownVariant =
    definition.scenes.find((item) => item.id === scene) ?? definition.scenes[0]
  if (selected.chartName) {
    if (selected.chartName === 'AreaChart') {
      const entry = upstreamEntries.find((item) => item.name === selected.chartName)
      if (!entry) throw new Error('markdown_chart_example_missing')
      const Chart = upstreamCollection.render
      const data = upstreamCollection.examples?.[entry.name]?.[0]?.data
      if (!data) throw new Error('markdown_chart_data_missing')
      return (
        <div data-testid="markdown-chart">
          <Chart name={entry.name} data={data} onAction={ignoreOpen} surface="conversation" />
        </div>
      )
    }
    const chart = chartExamples[selected.chartName]?.[0]
    if (!chart) throw new Error('markdown_chart_example_missing')
    return (
      <div data-testid="markdown-chart">
        <Plot {...chart.data} title={t(selected.labelKey)} notes={undefined} />
      </div>
    )
  }
  if (kind === 'formulas' && selected.id === 'fallback') {
    return (
      <Formula
        source={t('markdownExamples.samples.formulas.fallback')}
        caption={t('markdownExamples.formulaCaption')}
      />
    )
  }
  if (kind === 'tables' && selected.id === 'citations') return <TableCitations />
  return (
    <div className="min-w-0" data-testid="markdown-sample">
      <MarkdownContent
        text={selected.textKey ? t(selected.textKey) : ''}
        math
        onCopy={navigation?.writeCode}
        onOpenExternal={ignoreOpen}
        onOpenSessionFile={ignoreOpen}
        resolveImage={(path) => (path.endsWith('banner3.webp') ? previewSecond : previewFirst)}
        citationUrls={selected.citationScene ? [SAMPLE_CITATION] : undefined}
        renderCitation={
          selected.citationScene
            ? () => (
                <span data-testid="markdown-citation" className="[&>span]:contents">
                  <CitationSample kind="markers" scene={selected.citationScene} />
                </span>
              )
            : undefined
        }
      />
    </div>
  )
}

export function MarkdownScenes({
  kind,
  reference,
}: {
  kind: MarkdownKind
  reference?: SceneReference
}): JSX.Element {
  const { t } = useTranslation('examples')
  const [revision, setRevision] = useState(0)
  const scenes = (markdownTypes.find((item) => item.id === kind) ?? markdownTypes[0]).scenes
  return (
    <div className="grid min-w-0 gap-[var(--vds-space-4)]">
      <ExampleControls onReset={() => setRevision((value) => value + 1)} />
      <ExampleGrid
        examples={scenes.map((item) => {
          const title = bilingualTitle(t(item.labelKey), t(item.labelKey, { lng: 'en' }))
          const code = instanceCode('MarkdownSample', './Markdown', { kind, scene: item.id })
          return {
            id: item.id,
            title,
            description: t(item.descriptionKey),
            code,
            wide: true,
            reference: reference?.(() => [title], code),
            preview: (
              <MarkdownSample key={`${kind}-${item.id}-${revision}`} kind={kind} scene={item.id} />
            ),
          }
        })}
      />
    </div>
  )
}
