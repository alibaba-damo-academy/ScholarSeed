import { useState, type JSX } from 'react'
import { useTranslation } from 'react-i18next'
import { Artifact, ArtifactGroup, type ArtifactProps } from '../business/Artifact'
import { instanceCode, type SceneReference } from './Scene'
import {
  bilingualTitle,
  ExampleCategories,
  ExampleCompositions,
  ExampleControls,
  ExampleGrid,
} from './Example'
import type { SessionArtifact } from '../../model'
import previewFirst from '../../assets/papers/alphafold.png'
import previewSecond from '../../assets/papers/graphcast.png'
import previewThird from '../../assets/papers/psydepth.png'
import previewFourth from '../../assets/papers/magic.png'

const SCENES = {
  files: [
    {
      id: 'single',
      labelKey: 'artifactPreview.singleFile',
      descriptionKey: 'artifactPreview.usage.file',
    },
    {
      id: 'group',
      labelKey: 'artifactPreview.fileGroup',
      descriptionKey: 'artifactPreview.usage.files',
    },
  ],
  images: [
    {
      id: 'single',
      labelKey: 'artifactPreview.singleImage',
      descriptionKey: 'artifactPreview.usage.image',
    },
    {
      id: 'group',
      labelKey: 'artifactPreview.imageGroup',
      descriptionKey: 'artifactPreview.usage.images',
    },
    {
      id: 'scroll',
      labelKey: 'artifactPreview.scrolling',
      descriptionKey: 'artifactPreview.usage.scroll',
    },
  ],
} as const
type ArtifactKind = keyof typeof SCENES
type ArtifactScene = 'single' | 'group' | 'scroll' | 'mixed'
const FILE_TYPES = ['md', 'folder', 'ppt', 'image', 'pdf', 'csv'] as const
type FileType = (typeof FILE_TYPES)[number]
const IMAGE_COUNTS = { single: 1, group: 3, scroll: 4, mixed: 3 } as const
const ignoreAction = (): void => undefined

export function ArtifactSample({
  kind,
  scene = 'single',
  fileType = 'md',
}: {
  kind: ArtifactKind
  scene?: ArtifactScene
  fileType?: FileType
}): JSX.Element {
  const { t } = useTranslation('examples')
  if (kind === 'images' || fileType === 'image')
    return (
      <ArtifactGroup
        images={Array.from({ length: IMAGE_COUNTS[scene] }, (_, index) => ({
          id: `artifact-image-${index}`,
          title: t(
            index === 0
              ? 'conversationTemplate.imageProtein'
              : index === 1
                ? 'conversationTemplate.imageWeather'
                : index === 2
                  ? 'conversationTemplate.imageDepth'
                  : 'conversationTemplate.imageGeneration'
          ),
          url: [previewFirst, previewSecond, previewThird, previewFourth][index],
        }))}
      />
    )
  const files: SessionArtifact[] = [
    {
      artifact_id: 'report',
      name: t('artifactPreview.report'),
      path: '/preview/report.md',
      media_type: 'text/markdown',
    },
    {
      artifact_id: 'data',
      name: t('artifactPreview.data'),
      path: '/preview/data.csv',
      media_type: 'text/csv',
    },
    {
      artifact_id: 'folder',
      name: t('artifactPreview.folder'),
      path: '/preview/research',
      kind: 'directory',
    },
    {
      artifact_id: 'slides',
      name: t('conversationTemplate.slides'),
      path: '/preview/lab-meeting.pptx',
      media_type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    },
    {
      artifact_id: 'paper',
      name: t('conversationTemplate.paper'),
      path: '/preview/structure-validation.pdf',
      media_type: 'application/pdf',
    },
  ]
  const menuProps: ArtifactProps['menuProps'] = {
    apps: [],
    appsLoading: false,
    canSaveAs: true,
    canUsePath: true,
    downloading: false,
    loadApps: ignoreAction,
    onCopyPath: ignoreAction,
    onOpenWith: ignoreAction,
    onReveal: ignoreAction,
    onSaveAs: ignoreAction,
    revealLabel: t('artifactPreview.reveal'),
  }
  return (
    <div className="grid min-w-0 gap-[var(--vds-space-3)]">
      <ArtifactGroup>
        {(scene === 'single'
          ? [files[{ md: 0, csv: 1, folder: 2, ppt: 3, pdf: 4 }[fileType]]]
          : files
        ).map((primary) => (
          <Artifact
            key={primary.artifact_id}
            primary={primary}
            versions={[primary]}
            primaryMeta={
              primary.kind === 'directory'
                ? t('artifactPreview.folderMeta')
                : primary.media_type === 'text/csv'
                  ? t('artifactPreview.dataMeta')
                  : primary.media_type === 'text/markdown'
                    ? t('artifactPreview.reportMeta')
                    : (primary.name.split('.').pop()?.toUpperCase() ?? '')
            }
            canImport={primary.kind !== 'directory'}
            menuProps={{ ...menuProps, directory: primary.kind === 'directory' }}
            preview={ignoreAction}
            previewVersion={ignoreAction}
            openImport={ignoreAction}
          />
        ))}
      </ArtifactGroup>
      {scene === 'mixed' && <ArtifactSample kind="images" scene="group" />}
    </div>
  )
}

export function ArtifactScenes({
  kind,
  reference,
}: {
  kind: ArtifactKind
  reference?: SceneReference
}): JSX.Element {
  const { t } = useTranslation('examples')
  const [revision, setRevision] = useState(0)
  const [category, setCategory] = useState('types')
  const scenes = SCENES[kind]
  const sample = (
    id: string,
    title: string,
    props: { kind: ArtifactKind; scene?: ArtifactScene; fileType?: FileType }
  ) => ({
    id,
    title,
    description: t(
      props.kind === 'images' || props.fileType === 'image'
        ? 'artifactPreview.usage.images'
        : 'artifactPreview.usage.files'
    ),
    code: instanceCode('ArtifactSample', './Artifacts', props),
    preview: <ArtifactSample key={`${id}-${revision}`} {...props} />,
  })
  if (kind === 'files')
    return (
      <div className="grid min-w-0 gap-[var(--vds-space-8)]">
        <ExampleControls onReset={() => setRevision((value) => value + 1)} />
        <ExampleCategories
          label={t('contextExamples.categories')}
          value={category}
          options={[
            { value: 'types', label: t('conversationTemplate.fileTypes') },
            { value: 'counts', label: t('conversationTemplate.fileCounts') },
          ]}
          onChange={setCategory}
        >
          <ExampleGrid
            examples={
              category === 'types'
                ? FILE_TYPES.map((fileType) =>
                    sample(
                      fileType,
                      fileType === 'folder'
                        ? t('artifactPreview.folderMeta')
                        : fileType === 'image'
                          ? t('contextExamples.items.image')
                          : fileType.toUpperCase(),
                      { kind: 'files', fileType }
                    )
                  )
                : [
                    sample('single', t('artifactPreview.singleFile'), { kind: 'files' }),
                    sample('group', t('conversationTemplate.multipleFiles'), {
                      kind: 'files',
                      scene: 'group',
                    }),
                    sample('images', t('contextExamples.items.images'), {
                      kind: 'images',
                      scene: 'group',
                    }),
                    sample('scroll', t('artifactPreview.scrolling'), {
                      kind: 'images',
                      scene: 'scroll',
                    }),
                  ].map((item) => ({ ...item, fullWidth: true }))
            }
          />
        </ExampleCategories>
        <ExampleCompositions
          examples={[
            {
              ...sample('mixed', t('conversationTemplate.artifactMixed'), {
                kind: 'files',
                scene: 'mixed',
              }),
              fullWidth: true,
            },
          ]}
        />
      </div>
    )
  return (
    <div className="grid min-w-0 gap-[var(--vds-space-4)]">
      <ExampleControls onReset={() => setRevision((value) => value + 1)} />
      <ExampleGrid
        examples={scenes.map((item) => {
          const title = bilingualTitle(t(item.labelKey), t(item.labelKey, { lng: 'en' }))
          const code = instanceCode('ArtifactSample', './Artifacts', { kind, scene: item.id })
          return {
            id: item.id,
            title,
            description: t(item.descriptionKey),
            code,
            wide: false,
            reference: reference?.(() => [title], code),
            preview: <ArtifactSample key={`${item.id}-${revision}`} kind={kind} scene={item.id} />,
          }
        })}
      />
    </div>
  )
}
