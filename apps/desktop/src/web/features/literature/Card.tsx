import { registeredProjects } from '../../project'
import React, { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { WebNavigationContext } from '../../contracts/navigation'
import { activeThread, useApp } from '../../store'
import { openByDefault } from '../../fileOpen'
import type { PluginReference } from '../../../common/contracts/plugins'
import { PluginInteraction } from '../../components/business/Frame'
import { Alert, Button, Sheet } from '../../components/ui'
import { parseReview } from './projection'
import { LiteratureResults, literatureResultTitle, parseResult } from './Summary'
import { LiteratureReviewCard } from './Review'
import { LiteratureComponent } from './Component'
import { catalogue } from './catalog'
import { searchPapersBibtex, conversationSearchSource } from './result'
import {
  createLiteratureCollection,
  importBibliography,
  listLiteratureCollections,
  requestConversationSearch,
} from './api'
import { CARD_ALLOWED_OPERATIONS, CARD_CAPABILITIES, type LiteratureCardPorts } from './ports'
import { cardRequest } from './operations'
import { literatureAuthorizationRequest, literatureResultAuthorization } from './interaction'
import { LiteratureAuthorizationNode } from './Authorization'
import { LiteratureDetail } from './LiteratureDetail'

const SCOPE_CHANGED = 'plugin_card_scope_changed'
const ITEM_UNAVAILABLE = 'plugin_card_item_unavailable'
const BIBLIOGRAPHY_FILENAME = 'references.bib'
const BIBLIOGRAPHY_MIME = 'application/x-bibtex'
const LOCAL_CARD_AUTHORIZATION = async (): Promise<void> => undefined
const REVIEW_PLUGIN = 'literature-review'
const REVIEW_COMPONENT = 'review'
const REVIEW_SLOT = 'display.literature-review'

export const LITERATURE_CARD_VIEWS: Record<
  string,
  React.ComponentType<{
    content: Record<string, unknown>
    cardId: string
    ports: LiteratureCardPorts
  }>
> = {
  'literature-search': LiteratureResults,
  'literature-review': LiteratureReviewCard,
}

export function LiteratureCard({
  type,
  content,
  cardId,
  component,
  detail = false,
}: {
  type: string
  content: Record<string, unknown>
  cardId: string
  component?: PluginReference
  detail?: boolean
}): React.JSX.Element {
  const { state, act } = useApp()
  const openWebPage = React.useContext(WebNavigationContext)
  const { t } = useTranslation('literature')
  const [libraryItem, setLibraryItem] = useState<string | null>(null)
  const { t: ui } = useTranslation('ui')
  const [attempt, setAttempt] = useState(0)
  const [preview, setPreview] = useState<{
    source: Record<string, unknown>
    cardId: string
    result?: Record<string, unknown>
    failed?: boolean
  } | null>(null)
  useEffect(() => {
    const result = parseResult(content)
    if (type !== 'literature-search' || !result || result.papers.length >= result.retained) return
    const controller = new AbortController()
    void requestConversationSearch(result.session_id, cardId, controller.signal)
      .then((loaded) => {
        const complete = loaded as unknown as Record<string, unknown>
        if (
          !parseResult(complete) ||
          loaded.run_id !== result.run_id ||
          loaded.round !== result.round ||
          loaded.metadata?.artifact_id !== result.metadata?.artifact_id ||
          loaded.retained !== result.retained ||
          loaded.papers.length !== result.retained
        )
          throw new Error(ITEM_UNAVAILABLE)
        if (!controller.signal.aborted) setPreview({ source: content, cardId, result: complete })
      })
      .catch(() => {
        if (!controller.signal.aborted) setPreview({ source: content, cardId, failed: true })
      })
    return () => controller.abort()
  }, [content, cardId, type, attempt])
  const currentPreview = preview?.source === content && preview.cardId === cardId ? preview : null
  const cardContent = useMemo(
    () => (currentPreview?.result ? { ...content, ...currentPreview.result } : content),
    [content, currentPreview]
  )
  const thread = activeThread(state)
  const searchResult = parseResult(cardContent)
  const authorizationRequest = literatureAuthorizationRequest(thread.conversation, cardId)
  const abstractOnly =
    searchResult?.origin === 'literature-review' &&
    searchResult.fulltext_authorization?.disposition === 'not_required' &&
    searchResult.fulltext_authorization.evidence_kind === 'abstract'
  const authorizationPreview =
    type === 'literature-search' &&
    Boolean(authorizationRequest || (searchResult?.selection?.artifact_id && !abstractOnly))
  const { projects, sessionProjects } = state
  const registry = useMemo(
    () => registeredProjects({ projects, sessionProjects }),
    [projects, sessionProjects]
  )
  const project = thread.projectPath
    ? registry.find((item) => item.path === thread.projectPath)
    : undefined
  const projectId = project?.id
  const projectName = project?.name
  const createPorts = useMemo(
    () =>
      (authorize: () => Promise<void>): LiteratureCardPorts => {
        const result = parseResult(cardContent)
        const review = parseReview(cardContent)
        const sessionId = typeof cardContent.session_id === 'string' ? cardContent.session_id : ''
        const reference = (id: string) => {
          const found = result?.papers.find((candidate) => candidate.id === id)
          if (!found) throw new Error(ITEM_UNAVAILABLE)
          return found
        }
        const targetProject = (id: string | undefined): string | undefined => {
          if (id && !registry.some((candidate) => candidate.id === id))
            throw new Error(SCOPE_CHANGED)
          return id
        }
        const collection = async (id?: string, selectedProjectId = projectId): Promise<void> => {
          if (
            id &&
            !(await listLiteratureCollections(targetProject(selectedProjectId))).some(
              (candidate) => candidate.id === id
            )
          )
            throw new Error(SCOPE_CHANGED)
        }
        return {
          projectId,
          projectName,
          projects: state.projects.map(({ id, name }) => ({ id, name })),
          async openSource(refId) {
            if (review) {
              const target = review.references.rows.find(
                (row) => row.citation_key === refId
              )?.target
              if (!target || thread.sessionId !== review.session_id)
                throw new Error(ITEM_UNAVAILABLE)
              await authorize()
              if (target.kind === 'library') setLibraryItem(target.item_id)
              else openWebPage(target.url)
              return
            }
            const url = result ? conversationSearchSource(result.papers, refId) : null
            if (!url) throw new Error(ITEM_UNAVAILABLE)
            await authorize()
            openWebPage(url)
          },
          async addReference(refId, collectionId) {
            await collection(collectionId)
            const file = new File([searchPapersBibtex([reference(refId)])], BIBLIOGRAPHY_FILENAME, {
              type: BIBLIOGRAPHY_MIME,
            })
            await authorize()
            const imported = await importBibliography([file], { projectId, collectionId })
            catalogue.reload()
            return { id: imported.items[0]?.id ?? '' }
          },
          collections: async (selectedProjectId = projectId) => {
            await authorize()
            return listLiteratureCollections(targetProject(selectedProjectId))
          },
          async createCollection(name, parentId) {
            await collection(parentId)
            await authorize()
            const created = await createLiteratureCollection(name, projectId, parentId)
            catalogue.reload()
            return created
          },
          async openResults() {
            if (!result && !review) throw new Error(ITEM_UNAVAILABLE)
            await authorize()
            act.openLiteratureResult({
              session_id: result?.session_id ?? sessionId,
              card_id: cardId,
              title: result ? literatureResultTitle(result, t) : (review?.title ?? ''),
              ...(review ? { review: content } : {}),
            })
          },
          async openArtifact(artifactId) {
            const artifact = review?.artifacts.find(
              (candidate) => candidate.artifact_id === artifactId
            )
            if (!review || !artifact || thread.sessionId !== review.session_id)
              throw new Error(ITEM_UNAVAILABLE)
            await authorize()
            const absolute = thread.workdir
              ? `${thread.workdir.replace(/\/$/, '')}/${artifact.path.replace(/^\//, '')}`
              : artifact.path
            await openByDefault(
              { relative: artifact.path, absolute, title: artifact.title },
              {
                openPreview: (target) =>
                  act.openFilePreview({
                    ...target,
                    absolutePath: absolute,
                    sessionId: review.session_id,
                    artifactId: artifact.artifact_id,
                    mediaType: artifact.media_type,
                    size: artifact.size,
                  }),
                onFailed: (_context, note) =>
                  act.openFilePreview({
                    path: artifact.path,
                    absolutePath: absolute,
                    sessionId: review.session_id,
                    artifactId: artifact.artifact_id,
                    title: artifact.title,
                    mediaType: artifact.media_type,
                    size: artifact.size,
                    content: note,
                  }),
              }
            )
          },
        }
      },
    [
      cardContent,
      cardId,
      projectId,
      projectName,
      state.projects,
      registry,
      thread.projectPath,
      thread.sessionId,
      thread.workdir,
      act,
      openWebPage,
      t,
    ]
  )
  const componentData = useMemo(
    () => ({
      ...cardContent,
      context: {
        projectId,
        projectName,
        cardId,
        authorization: literatureResultAuthorization(thread.conversation, cardId),
        authorizationPreview,
      },
    }),
    [
      cardContent,
      type,
      projectId,
      projectName,
      state.projects,
      thread.conversation,
      cardId,
      authorizationPreview,
    ]
  )
  const View = LITERATURE_CARD_VIEWS[type]
  const hostedReview =
    type === REVIEW_PLUGIN &&
    component?.plugin === REVIEW_PLUGIN &&
    component.component === REVIEW_COMPONENT
  const card = detail ? (
    <LiteratureReviewCard
      content={componentData}
      ports={createPorts(LOCAL_CARD_AUTHORIZATION)}
      detail
    />
  ) : component && !authorizationPreview ? (
    <PluginInteraction
      reference={component}
      data={componentData}
      status="resolved"
      onAction={() => undefined}
      hostedPrivateSlot={hostedReview ? REVIEW_SLOT : undefined}
      renderHosted={
        hostedReview
          ? (props) => <LiteratureComponent {...props} slot={REVIEW_SLOT} data={componentData} />
          : undefined
      }
      onRequest={async (action, values, capability, authorize) => {
        if (thread.projectPath && !project) throw new Error(SCOPE_CHANGED)
        if (
          !CARD_ALLOWED_OPERATIONS[type]?.includes(action) ||
          CARD_CAPABILITIES[action] !== capability
        )
          throw new Error('plugin_capability_undeclared')
        return cardRequest(createPorts(authorize))(action, values)
      }}
    />
  ) : (
    <View content={componentData} cardId={cardId} ports={createPorts(LOCAL_CARD_AUTHORIZATION)} />
  )
  return (
    <>
      {authorizationPreview ? (
        <LiteratureAuthorizationNode cardId={cardId}>{card}</LiteratureAuthorizationNode>
      ) : (
        card
      )}
      {currentPreview?.failed && (
        <Alert
          tone="warning"
          description={t('result.retryDescription')}
          action={
            <Button
              variant="secondary"
              onClick={() => {
                setPreview(null)
                setAttempt((value) => value + 1)
              }}
            >
              {ui('retry')}
            </Button>
          }
        />
      )}
      {libraryItem && (
        <Sheet
          open
          onOpenChange={(open) => {
            if (!open) setLibraryItem(null)
          }}
        >
          <LiteratureDetail
            noteProjectId={projectId ?? ''}
            id={libraryItem}
            attachmentId={null}
            onClose={() => setLibraryItem(null)}
            onItemUpdated={() => catalogue.reload()}
          />
        </Sheet>
      )}
    </>
  )
}
