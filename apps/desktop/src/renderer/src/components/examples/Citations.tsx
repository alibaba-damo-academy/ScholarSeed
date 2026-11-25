import { useState, type JSX } from 'react'
import { useTranslation } from 'react-i18next'
import { CitationLink, CitationSources, WebCitationLink } from '../business/Citation'
import { groupCitationReferences } from '../business/grouping'
import { instanceCode, type SceneReference } from './Scene'
import {
  bilingualTitle,
  ExampleCategories,
  ExampleCompositions,
  ExampleControls,
  ExampleGrid,
} from './Example'
import { citationReferenceUrl, type CitationResolution } from '../../contracts/citations'
import type { AnswerSource } from '../../model'

const SCENES = [
  { id: 'web', labelKey: 'citationPreview.web', descriptionKey: 'citationPreview.usage.web' },
  { id: 'paper', labelKey: 'citationPreview.paper', descriptionKey: 'citationPreview.usage.paper' },
  { id: 'file', labelKey: 'citationPreview.file', descriptionKey: 'citationPreview.usage.file' },
  { id: 'group', labelKey: 'citationPreview.group', descriptionKey: 'citationPreview.usage.group' },
  { id: 'long', labelKey: 'citationPreview.long', descriptionKey: 'citationPreview.usage.long' },
] as const
type CitationScene = (typeof SCENES)[number]['id']
type SourceScene = 'mixed' | 'repeated' | 'web' | 'paper' | 'file'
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
    quote: t('conversationTemplate.fileQuote'),
    version_bound: true,
    state: 'exact',
    pages: [],
    matches: [],
    can_open_pdf: false,
    presentation: {
      version: 1,
      mode: 'structured_text',
      precision: 'source',
      text: t('conversationTemplate.fileQuote'),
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
    quote: t('conversationTemplate.paperQuote'),
    presentation: { ...file.presentation, text: t('conversationTemplate.paperQuote') },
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
    excerpt: t('conversationTemplate.webQuote'),
  }
  if (kind === 'sources') {
    const resolutions =
      sourceScene === 'repeated'
        ? [1, 2].map((page) => ({
            ...paper,
            handle: `sample-paper-page-${page}`,
            pages: [{ page, quads: [] }],
            quote: t(
              page === 1
                ? 'conversationTemplate.paperQuote'
                : 'conversationTemplate.secondFileQuote'
            ),
            presentation: {
              ...paper.presentation,
              text: t(
                page === 1
                  ? 'conversationTemplate.paperQuote'
                  : 'conversationTemplate.secondFileQuote'
              ),
            },
          }))
        : sourceScene === 'web'
          ? []
          : sourceScene === 'paper'
            ? [paper]
            : sourceScene === 'file'
              ? [file]
              : [paper, file]
    return (
      <CitationSources
        sourceKey={JSON.stringify([web, resolutions])}
        answerSources={[
          ...(sourceScene === 'mixed' || sourceScene === 'web' ? [web] : []),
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
      quote: t('conversationTemplate.secondFileQuote'),
      presentation: { ...file.presentation, text: t('conversationTemplate.secondFileQuote') },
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

export function CitationScenes({
  kind,
  reference,
}: {
  kind: CitationKind
  reference?: SceneReference
}): JSX.Element {
  const { t } = useTranslation('examples')
  const [revision, setRevision] = useState(0)
  const [category, setCategory] = useState('types')
  const scenes = kind === 'sources' ? [SCENES[1], SCENES[2]] : SCENES
  return (
    <div className="grid min-w-0 gap-[var(--vds-space-4)]">
      <ExampleControls onReset={() => setRevision((value) => value + 1)} />
      <ExampleCategories
        label={t('contextExamples.categories')}
        value={category}
        onChange={setCategory}
        options={[
          {
            value: 'types',
            label: t(
              kind === 'sources' ? 'contextExamples.types' : 'conversationTemplate.markerTypes'
            ),
          },
        ]}
      >
        <ExampleGrid
          examples={scenes.map((item) => {
            const titleKey =
              kind === 'sources'
                ? item.id === 'paper'
                  ? 'conversationTemplate.paperReference'
                  : 'conversationTemplate.fileReference'
                : item.labelKey
            const title = bilingualTitle(t(titleKey), t(titleKey, { lng: 'en' }))
            const code = instanceCode(
              'CitationSample',
              './Citations',
              kind === 'sources' ? { kind, sourceScene: item.id } : { kind, scene: item.id }
            )
            return {
              id: item.id,
              title,
              description: t(item.descriptionKey),
              code,
              wide: false,
              reference: reference?.(() => [title], code),
              preview: (
                <CitationSample
                  key={`${item.id}-${revision}`}
                  kind={kind}
                  scene={item.id}
                  sourceScene={item.id === 'paper' || item.id === 'file' ? item.id : 'mixed'}
                />
              ),
            }
          })}
        />
      </ExampleCategories>
      <ExampleCompositions
        examples={[
          kind === 'sources' ? 'mixed' : 'inline',
          ...(kind === 'sources' ? ['repeated'] : []),
        ].map((id) => ({
          id,
          fullWidth: true,
          title: t(
            kind === 'sources'
              ? id === 'repeated'
                ? 'citationPreview.repeated'
                : 'conversationTemplate.sourcesFooter'
              : 'conversationTemplate.inlineMarkers'
          ),
          description: t('citationPreview.usage.sources'),
          code: instanceCode('CitationComposition', './Citations', {
            kind,
            repeated: id === 'repeated',
          }),
          preview: (
            <CitationComposition
              key={`${id}-${revision}`}
              kind={kind}
              repeated={id === 'repeated'}
            />
          ),
        }))}
      />
    </div>
  )
}

export function CitationComposition({
  kind,
  repeated = false,
}: {
  kind: CitationKind
  repeated?: boolean
}): JSX.Element {
  const { t } = useTranslation('examples')
  return (
    <div className="grid min-w-0 gap-[var(--vds-conversation-block-gap)]">
      <p className="m-0 leading-[var(--vds-lh-body-lv2)]">
        {t('conversationTemplate.citedAnswer')}
        {kind === 'markers' && <CitationSample kind="markers" scene="paper" />}
      </p>
      {kind === 'markers' ? (
        <p className="m-0">
          {t('conversationTemplate.validationAnswer')} <CitationSample kind="markers" scene="web" />{' '}
          <CitationSample kind="markers" scene="file" />{' '}
          <CitationSample kind="markers" scene="group" />
        </p>
      ) : (
        <CitationSample kind="sources" sourceScene={repeated ? 'repeated' : 'mixed'} />
      )}
    </div>
  )
}
