import type { ParseKeys } from 'i18next'

export interface MarkdownVariant {
  id: string
  labelKey: Extract<ParseKeys<'examples'>, `markdownExamples.scenes.${string}`>
  descriptionKey: Extract<ParseKeys<'examples'>, `markdownExamples.usage.${string}`>
  textKey?: Extract<ParseKeys<'examples'>, `markdownExamples.samples.${string}`>
  chartName?: string
  citationScene?: 'web' | 'paper' | 'file' | 'group' | 'long'
}

export const markdownTypes = [
  {
    id: 'text',
    labelKey: 'markdownExamples.types.text',
    descriptionKey: 'markdownExamples.descriptions.text',
    compositionKey: 'markdownExamples.composition.samples.text',
    scenes: [
      {
        id: 'headings',
        labelKey: 'markdownExamples.scenes.text.headings',
        descriptionKey: 'markdownExamples.usage.text.headings',
        textKey: 'markdownExamples.samples.text.headings',
      },
      {
        id: 'paragraphs',
        labelKey: 'markdownExamples.scenes.text.paragraphs',
        descriptionKey: 'markdownExamples.usage.text.paragraphs',
        textKey: 'markdownExamples.samples.text.paragraphs',
      },
      {
        id: 'emphasis',
        labelKey: 'markdownExamples.scenes.text.emphasis',
        descriptionKey: 'markdownExamples.usage.text.emphasis',
        textKey: 'markdownExamples.samples.text.emphasis',
      },
    ],
  },
  {
    id: 'lists',
    labelKey: 'markdownExamples.types.lists',
    descriptionKey: 'markdownExamples.descriptions.lists',
    compositionKey: 'markdownExamples.composition.samples.lists',
    scenes: [
      {
        id: 'unordered',
        labelKey: 'markdownExamples.scenes.lists.unordered',
        descriptionKey: 'markdownExamples.usage.lists.unordered',
        textKey: 'markdownExamples.samples.lists.unordered',
      },
      {
        id: 'ordered',
        labelKey: 'markdownExamples.scenes.lists.ordered',
        descriptionKey: 'markdownExamples.usage.lists.ordered',
        textKey: 'markdownExamples.samples.lists.ordered',
      },
      {
        id: 'nested',
        labelKey: 'markdownExamples.scenes.lists.nested',
        descriptionKey: 'markdownExamples.usage.lists.nested',
        textKey: 'markdownExamples.samples.lists.nested',
      },
      {
        id: 'tasks',
        labelKey: 'markdownExamples.scenes.lists.tasks',
        descriptionKey: 'markdownExamples.usage.lists.tasks',
        textKey: 'markdownExamples.samples.lists.tasks',
      },
    ],
  },
  {
    id: 'quotes',
    labelKey: 'markdownExamples.types.quotes',
    descriptionKey: 'markdownExamples.descriptions.quotes',
    compositionKey: 'markdownExamples.composition.samples.quotes',
    scenes: [
      {
        id: 'single',
        labelKey: 'markdownExamples.scenes.quotes.single',
        descriptionKey: 'markdownExamples.usage.quotes.single',
        textKey: 'markdownExamples.samples.quotes.single',
      },
      {
        id: 'nested',
        labelKey: 'markdownExamples.scenes.quotes.nested',
        descriptionKey: 'markdownExamples.usage.quotes.nested',
        textKey: 'markdownExamples.samples.quotes.nested',
      },
    ],
  },
  {
    id: 'links',
    labelKey: 'markdownExamples.types.links',
    descriptionKey: 'markdownExamples.descriptions.links',
    compositionKey: 'markdownExamples.composition.samples.links',
    scenes: [
      {
        id: 'text',
        labelKey: 'markdownExamples.scenes.links.text',
        descriptionKey: 'markdownExamples.usage.links.text',
        textKey: 'markdownExamples.samples.links.text',
      },
      {
        id: 'url',
        labelKey: 'markdownExamples.scenes.links.url',
        descriptionKey: 'markdownExamples.usage.links.url',
        textKey: 'markdownExamples.samples.links.url',
      },
      {
        id: 'file',
        labelKey: 'markdownExamples.scenes.links.file',
        descriptionKey: 'markdownExamples.usage.links.file',
        textKey: 'markdownExamples.samples.links.file',
      },
    ],
  },
  {
    id: 'images',
    labelKey: 'markdownExamples.types.images',
    descriptionKey: 'markdownExamples.descriptions.images',
    compositionKey: 'markdownExamples.composition.samples.images',
    scenes: [
      {
        id: 'single',
        labelKey: 'markdownExamples.scenes.images.single',
        descriptionKey: 'markdownExamples.usage.images.single',
        textKey: 'markdownExamples.samples.images.single',
      },
      {
        id: 'multiple',
        labelKey: 'markdownExamples.scenes.images.multiple',
        descriptionKey: 'markdownExamples.usage.images.multiple',
        textKey: 'markdownExamples.samples.images.multiple',
      },
    ],
  },
  {
    id: 'formulas',
    labelKey: 'markdownExamples.types.formulas',
    descriptionKey: 'markdownExamples.descriptions.formulas',
    compositionKey: 'markdownExamples.composition.samples.formulas',
    scenes: [
      {
        id: 'inline',
        labelKey: 'markdownExamples.scenes.formulas.inline',
        descriptionKey: 'markdownExamples.usage.formulas.inline',
        textKey: 'markdownExamples.samples.formulas.inline',
      },
      {
        id: 'block',
        labelKey: 'markdownExamples.scenes.formulas.block',
        descriptionKey: 'markdownExamples.usage.formulas.block',
        textKey: 'markdownExamples.samples.formulas.block',
      },
      {
        id: 'matrix',
        labelKey: 'markdownExamples.scenes.formulas.matrix',
        descriptionKey: 'markdownExamples.usage.formulas.matrix',
        textKey: 'markdownExamples.samples.formulas.matrix',
      },
      {
        id: 'long',
        labelKey: 'markdownExamples.scenes.formulas.long',
        descriptionKey: 'markdownExamples.usage.formulas.long',
        textKey: 'markdownExamples.samples.formulas.long',
      },
      {
        id: 'fallback',
        labelKey: 'markdownExamples.scenes.formulas.fallback',
        descriptionKey: 'markdownExamples.usage.formulas.fallback',
        textKey: 'markdownExamples.samples.formulas.fallback',
      },
    ],
  },
  {
    id: 'tables',
    labelKey: 'markdownExamples.types.tables',
    descriptionKey: 'markdownExamples.descriptions.tables',
    compositionKey: 'markdownExamples.composition.samples.tables',
    scenes: [
      {
        id: 'basic',
        labelKey: 'markdownExamples.scenes.tables.basic',
        descriptionKey: 'markdownExamples.usage.tables.basic',
        textKey: 'markdownExamples.samples.tables.basic',
      },
      {
        id: 'wide',
        labelKey: 'markdownExamples.scenes.tables.wide',
        descriptionKey: 'markdownExamples.usage.tables.wide',
        textKey: 'markdownExamples.samples.tables.wide',
      },
      {
        id: 'citations',
        labelKey: 'markdownExamples.scenes.tables.citations',
        descriptionKey: 'markdownExamples.usage.tables.citations',
      },
    ],
  },
  {
    id: 'charts',
    labelKey: 'markdownExamples.types.charts',
    descriptionKey: 'markdownExamples.descriptions.charts',
    compositionKey: 'markdownExamples.composition.samples.charts',
    scenes: [
      {
        id: 'bar',
        labelKey: 'markdownExamples.scenes.charts.bar',
        descriptionKey: 'markdownExamples.usage.charts.bar',
        chartName: 'BarChart',
      },
      {
        id: 'grouped',
        labelKey: 'markdownExamples.scenes.charts.grouped',
        descriptionKey: 'markdownExamples.usage.charts.grouped',
        chartName: 'GroupedBarChart',
      },
      {
        id: 'stacked',
        labelKey: 'markdownExamples.scenes.charts.stacked',
        descriptionKey: 'markdownExamples.usage.charts.stacked',
        chartName: 'StackedBarChart',
      },
      {
        id: 'line',
        labelKey: 'markdownExamples.scenes.charts.line',
        descriptionKey: 'markdownExamples.usage.charts.line',
        chartName: 'LineChart',
      },
      {
        id: 'area',
        labelKey: 'markdownExamples.scenes.charts.area',
        descriptionKey: 'markdownExamples.usage.charts.area',
        chartName: 'AreaChart',
      },
      {
        id: 'scatter',
        labelKey: 'markdownExamples.scenes.charts.scatter',
        descriptionKey: 'markdownExamples.usage.charts.scatter',
        chartName: 'ScatterChart',
      },
      {
        id: 'pie',
        labelKey: 'markdownExamples.scenes.charts.pie',
        descriptionKey: 'markdownExamples.usage.charts.pie',
        chartName: 'PieChart',
      },
      {
        id: 'donut',
        labelKey: 'markdownExamples.scenes.charts.donut',
        descriptionKey: 'markdownExamples.usage.charts.donut',
        chartName: 'DonutChart',
      },
      {
        id: 'histogram',
        labelKey: 'markdownExamples.scenes.charts.histogram',
        descriptionKey: 'markdownExamples.usage.charts.histogram',
        chartName: 'Histogram',
      },
      {
        id: 'box',
        labelKey: 'markdownExamples.scenes.charts.box',
        descriptionKey: 'markdownExamples.usage.charts.box',
        chartName: 'BoxPlot',
      },
      {
        id: 'heatmap',
        labelKey: 'markdownExamples.scenes.charts.heatmap',
        descriptionKey: 'markdownExamples.usage.charts.heatmap',
        chartName: 'Heatmap',
      },
    ],
  },
  {
    id: 'citations',
    labelKey: 'markdownExamples.types.citations',
    descriptionKey: 'markdownExamples.descriptions.citations',
    compositionKey: 'markdownExamples.composition.samples.citations',
    scenes: [
      {
        id: 'web',
        labelKey: 'markdownExamples.scenes.citations.web',
        descriptionKey: 'markdownExamples.usage.citations.web',
        textKey: 'markdownExamples.samples.citations.web',
        citationScene: 'web',
      },
      {
        id: 'paper',
        labelKey: 'markdownExamples.scenes.citations.paper',
        descriptionKey: 'markdownExamples.usage.citations.paper',
        textKey: 'markdownExamples.samples.citations.paper',
        citationScene: 'paper',
      },
      {
        id: 'file',
        labelKey: 'markdownExamples.scenes.citations.file',
        descriptionKey: 'markdownExamples.usage.citations.file',
        textKey: 'markdownExamples.samples.citations.file',
        citationScene: 'file',
      },
      {
        id: 'group',
        labelKey: 'markdownExamples.scenes.citations.group',
        descriptionKey: 'markdownExamples.usage.citations.group',
        textKey: 'markdownExamples.samples.citations.group',
        citationScene: 'group',
      },
      {
        id: 'long',
        labelKey: 'markdownExamples.scenes.citations.long',
        descriptionKey: 'markdownExamples.usage.citations.long',
        textKey: 'markdownExamples.samples.citations.long',
        citationScene: 'long',
      },
    ],
  },
  {
    id: 'code',
    labelKey: 'markdownExamples.types.code',
    descriptionKey: 'markdownExamples.descriptions.code',
    compositionKey: 'markdownExamples.composition.samples.code',
    scenes: [
      {
        id: 'inline',
        labelKey: 'markdownExamples.scenes.code.inline',
        descriptionKey: 'markdownExamples.usage.code.inline',
        textKey: 'markdownExamples.samples.code.inline',
      },
      {
        id: 'block',
        labelKey: 'markdownExamples.scenes.code.block',
        descriptionKey: 'markdownExamples.usage.code.block',
        textKey: 'markdownExamples.samples.code.block',
      },
      {
        id: 'long',
        labelKey: 'markdownExamples.scenes.code.long',
        descriptionKey: 'markdownExamples.usage.code.long',
        textKey: 'markdownExamples.samples.code.long',
      },
      {
        id: 'command',
        labelKey: 'markdownExamples.scenes.code.command',
        descriptionKey: 'markdownExamples.usage.code.command',
        textKey: 'markdownExamples.samples.code.command',
      },
      {
        id: 'output',
        labelKey: 'markdownExamples.scenes.code.output',
        descriptionKey: 'markdownExamples.usage.code.output',
        textKey: 'markdownExamples.samples.code.output',
      },
    ],
  },
  {
    id: 'mermaid',
    labelKey: 'markdownExamples.types.mermaid',
    descriptionKey: 'markdownExamples.descriptions.mermaid',
    compositionKey: 'markdownExamples.composition.samples.mermaid',
    scenes: [
      {
        id: 'flow',
        labelKey: 'markdownExamples.scenes.mermaid.flow',
        descriptionKey: 'markdownExamples.usage.mermaid.flow',
        textKey: 'markdownExamples.samples.mermaid.flow',
      },
      {
        id: 'sequence',
        labelKey: 'markdownExamples.scenes.mermaid.sequence',
        descriptionKey: 'markdownExamples.usage.mermaid.sequence',
        textKey: 'markdownExamples.samples.mermaid.sequence',
      },
      {
        id: 'state',
        labelKey: 'markdownExamples.scenes.mermaid.state',
        descriptionKey: 'markdownExamples.usage.mermaid.state',
        textKey: 'markdownExamples.samples.mermaid.state',
      },
      {
        id: 'fallback',
        labelKey: 'markdownExamples.scenes.mermaid.fallback',
        descriptionKey: 'markdownExamples.usage.mermaid.fallback',
        textKey: 'markdownExamples.samples.mermaid.fallback',
      },
    ],
  },
  {
    id: 'divider',
    labelKey: 'markdownExamples.types.divider',
    descriptionKey: 'markdownExamples.descriptions.divider',
    compositionKey: 'markdownExamples.composition.samples.divider',
    scenes: [
      {
        id: 'default',
        labelKey: 'markdownExamples.scenes.divider.default',
        descriptionKey: 'markdownExamples.usage.divider.default',
        textKey: 'markdownExamples.samples.divider.default',
      },
    ],
  },
] as const
export type MarkdownKind = (typeof markdownTypes)[number]['id']
