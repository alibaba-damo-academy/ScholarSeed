import { useState, type JSX } from 'react'
import { useTranslation } from 'react-i18next'
import { Artifact, ArtifactGroup, type ArtifactProps } from '../business/Artifact'
import { instanceCode, type SceneReference } from './Scene'
import { bilingualTitle, ExampleControls, ExampleGrid } from './Example'
import type { SessionArtifact } from '../../model'
import previewFirst from '../../assets/banner2.webp'
import previewSecond from '../../assets/banner3.webp'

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
type ArtifactScene = 'single' | 'group' | 'scroll'
const IMAGE_COUNTS = { single: 1, group: 3, scroll: 10 } as const
const ignoreAction = (): void => undefined

export function ArtifactSample({
  kind,
  scene = 'single',
}: {
  kind: ArtifactKind
  scene?: ArtifactScene
}): JSX.Element {
  const { t } = useTranslation('examples')
  if (kind === 'images')
    return (
      <ArtifactGroup
        images={Array.from({ length: IMAGE_COUNTS[scene] }, (_, index) => ({
          id: `artifact-image-${index}`,
          title: t('artifactPreview.imageName', { index: index + 1 }),
          url: index % 2 ? previewSecond : previewFirst,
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
    <ArtifactGroup>
      {(scene === 'single' ? files.slice(0, 1) : files).map((primary) => (
        <Artifact
          key={primary.artifact_id}
          primary={primary}
          versions={[primary]}
          primaryMeta={
            primary.kind === 'directory'
              ? t('artifactPreview.folderMeta')
              : primary.media_type === 'text/csv'
                ? t('artifactPreview.dataMeta')
                : t('artifactPreview.reportMeta')
          }
          canImport={primary.kind !== 'directory'}
          menuProps={{ ...menuProps, directory: primary.kind === 'directory' }}
          preview={ignoreAction}
          previewVersion={ignoreAction}
          openImport={ignoreAction}
        />
      ))}
    </ArtifactGroup>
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
  const scenes = SCENES[kind]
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
