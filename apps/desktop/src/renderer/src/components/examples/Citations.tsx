import { useState, type JSX } from 'react'
import { useTranslation } from 'react-i18next'
import { CitationLink, CitationSources, WebCitationLink } from '../business/Citation'
import { groupCitationReferences } from '../business/grouping'
import { Button } from '../ui'
import { citationReferenceUrl, type CitationResolution } from '../../contracts/citations'
import type { AnswerSource } from '../../model'

const SCENES = [
  { id: 'web', labelKey: 'citationPreview.web', descriptionKey: 'citationPreview.usage.web' },
  { id: 'paper', labelKey: 'citationPreview.paper', descriptionKey: 'citationPreview.usage.paper' },
  { id: 'file', labelKey: 'citationPreview.file', descriptionKey: 'citationPreview.usage.file' },
  { id: 'group', labelKey: 'citationPreview.group', descriptionKey: 'citationPreview.usage.group' },
  { id: 'long', labelKey: 'citationPreview.long', descriptionKey: 'citationPreview.usage.long' },
] as const
const SOURCE_SCENES = [
  {
    id: 'mixed',
    labelKey: 'citationPreview.mixed',
    descriptionKey: 'citationPreview.usage.sources',
  },
  {
    id: 'repeated',
    labelKey: 'citationPreview.repeated',
    descriptionKey: 'citationPreview.usage.repeated',
  },
] as const
type CitationScene = (typeof SCENES)[number]['id']
type SourceScene = (typeof SOURCE_SCENES)[number]['id']
type CitationKind = 'sources' | 'markers'
const ignoreOpen = (): void => undefined
const ignoreReveal = async (): Promise<void> => undefined

export function CitationSample({
  kind,
  scene = 'web',
  sourceScene = 'mixed',
}: {
  kind: CitationKind
  scene?: CitationScene
  sourceScene?: SourceScene
}): JSX.Element {
  const { t } = useTranslation('examples')
  const file: CitationResolution = {
    handle: 'sample-notes',
    source_kind: 'file',
    source_id: 'sample-notes',
    content_level: 'source_excerpt',
    project_id: 'citation-example',
    path: 'preview/notes.md',
    title: t('citationPreview.sample.file'),
    revision: 'sample-v1',
    quote: t('citationPreview.sample.quote'),
    version_bound: true,
    state: 'exact',
    pages: [],
    matches: [],
    can_open_pdf: false,
    presentation: {
      version: 1,
      mode: 'structured_text',
      precision: 'source',
      text: t('citationPreview.sample.quote'),
      quality_reasons: [],
      manual_check: false,
    },
  }
  const paper: CitationResolution = {
    ...file,
    handle: 'sample-paper',
    source_kind: 'literature',
    source_id: 'sample-paper',
    path: 'preview/review.pdf',
    title: t('citationPreview.sample.paper'),
    pages: [{ page: 1, quads: [] }],
    bibliography: {
      version: 1,
      title: t('citationPreview.sample.paper'),
      authors: t('citationPreview.sample.author'),
      year: '2026',
      publication: t('citationPreview.sample.publication'),
      url: 'https://example.org/study',
      doi: '',
    },
  }
  const web: Extract<AnswerSource, { kind: 'searched' }> = {
    number: 1,
    kind: 'searched',
    url: 'https://example.org/research',
    title: t('citationPreview.sample.web'),
    search_kind: 'web',
    search_id: 'sample-web',
    citation_urls: ['https://example.org/research'],
    excerpt: t('citationPreview.sample.quote'),
  }
  if (kind === 'sources') {
    const resolutions =
      sourceScene === 'repeated'
        ? [1, 2].map((page) => ({
            ...paper,
            handle: `sample-paper-page-${page}`,
            pages: [{ page, quads: [] }],
            quote: t('citationPreview.sample.pageQuote', { page }),
            presentation: {
              ...paper.presentation,
              text: t('citationPreview.sample.pageQuote', { page }),
            },
          }))
        : [paper, file]
    return (
      <CitationSources
        sourceKey={JSON.stringify([web, resolutions])}
        answerSources={[
          ...(sourceScene === 'mixed' ? [web] : []),
          ...resolutions.map((source, index) => ({
            number: index + (sourceScene === 'mixed' ? 2 : 1),
            kind: 'receipt' as const,
            handle: source.handle,
            citation_urls: [citationReferenceUrl(source.handle)],
          })),
        ]}
        loadSources={async () => ({ count: resolutions.length, sources: resolutions })}
        resolveSource={async (handle) => {
          const source = resolutions.find((item) => item.handle === handle)
          if (!source) throw new Error('citation_example_source_missing')
          return source
        }}
        reveal={ignoreReveal}
        previewUrl={() => ''}
        openWebSource={ignoreOpen}
      />
    )
  }
  if (scene === 'web')
    return (
      <span className="inline-flex max-w-full align-baseline">
        <WebCitationLink source={web} openWebSource={ignoreOpen} />
      </span>
    )
  const selected =
    scene === 'paper'
      ? paper
      : scene === 'long'
        ? { ...file, title: t('citationPreview.sample.longFile'), path: 'preview/long-notes.md' }
        : file
  const files = [
    file,
    {
      ...file,
      handle: 'sample-records',
      source_id: 'sample-records',
      path: 'preview/records.md',
      title: t('citationPreview.sample.secondFile'),
    },
  ]
  const references =
    scene === 'group'
      ? groupCitationReferences(
          files.map((source, index) => ({
            href: citationReferenceUrl(source.handle),
            start: index,
            end: index + 1,
            label: source.title,
          })),
          files,
          async (source) => source
        )
      : undefined
  return (
    <span className="inline-flex max-w-full align-baseline">
      <CitationLink
        identity={selected}
        resolve={async () => selected}
        reveal={ignoreReveal}
        previewUrl={() => ''}
        references={references}
      >
        {selected.title}
      </CitationLink>
    </span>
  )
}

export function CitationScenes({ kind }: { kind: CitationKind }): JSX.Element {
  const { t } = useTranslation('examples')
  const [scene, setScene] = useState<CitationScene | SourceScene>(
    kind === 'sources' ? 'mixed' : 'web'
  )
  const [revision, setRevision] = useState(0)
  const scenes = kind === 'sources' ? SOURCE_SCENES : SCENES
  const selected = scenes.find((item) => item.id === scene) ?? scenes[0]
  return (
    <div className="grid min-w-0 gap-[var(--vds-space-4)]">
      <div
        role="group"
        aria-label={t('citationPreview.scenes')}
        className="flex flex-wrap items-center gap-[var(--vds-space-2)]"
      >
        {scenes.map((item) => (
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
        <Button
          className="ml-auto w-fit shrink-0"
          size="sm"
          variant="outline"
          onClick={() => setRevision((value) => value + 1)}
        >
          {t('authorization.reset')}
        </Button>
      </div>
      <p className="m-0 text-[length:var(--vds-font-body-lv2)] leading-[var(--vds-lh-body-lv2)] text-[var(--vds-text-primary)]">
        {t(selected.descriptionKey)}
      </p>
      <div
        data-testid="citation-scene"
        className="grid min-h-[var(--vds-component-preview-height)] min-w-0 content-center rounded-[var(--vds-radius-4)] border border-[var(--vds-divider-default)] bg-[var(--vds-bg-page)] p-[var(--vds-space-4)]"
      >
        <CitationSample
          key={`${scene}-${revision}`}
          kind={kind}
          scene={scene === 'mixed' || scene === 'repeated' ? undefined : scene}
          sourceScene={scene === 'repeated' ? 'repeated' : 'mixed'}
        />
      </div>
    </div>
  )
}
