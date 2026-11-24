import { useContext, useState, type JSX } from 'react'
import { useTranslation } from 'react-i18next'
import { MarkdownContent } from '../primitive/Markdown'
import { Formula } from '../primitive/Formula'
import { Plot } from '../primitive/Plot'
import { Tabulation } from '../primitive/Tabulation'
import { Button, Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '../ui'
import previewFirst from '../../assets/banner2.webp'
import previewSecond from '../../assets/banner3.webp'
import {
  upstreamCollection,
  upstreamEntries,
} from '../../../../../../../packages/ui/preview/upstream'
import { chartExamples } from '../../../../../../../packages/ui/preview/samples/charts.mjs'
import { CitationSample } from './Citations'
import { ExampleNavigationContext } from './context'
import { Scene, instanceCode, type SceneReference } from './Scene'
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
  const definition = markdownTypes.find((item) => item.id === kind) ?? markdownTypes[0]
  const [scene, setScene] = useState<string>(definition.scenes[0].id)
  const [revision, setRevision] = useState(0)
  const selected = definition.scenes.find((item) => item.id === scene) ?? definition.scenes[0]
  const code = instanceCode('MarkdownSample', './Markdown', { kind, scene })
  return (
    <Scene
      code={code}
      label={t(selected.labelKey)}
      description={t(selected.descriptionKey)}
      reference={reference}
      onReset={() => setRevision((value) => value + 1)}
      testId="markdown-scene"
      controls={
        definition.scenes.length > 1 ? (
          <div
            role="group"
            aria-label={t('markdownExamples.sceneLabel')}
            className="flex flex-wrap items-center gap-[var(--vds-space-2)]"
          >
            {definition.scenes.map((item) => (
              <Button
                key={item.id}
                size="sm"
                variant={scene === item.id ? 'primary' : 'outline'}
                aria-pressed={scene === item.id}
                onClick={() => setScene(item.id)}
              >
                {t(item.labelKey)}
              </Button>
            ))}
          </div>
        ) : null
      }
    >
      <MarkdownSample key={`${kind}-${scene}-${revision}`} kind={kind} scene={scene} />
    </Scene>
  )
}
