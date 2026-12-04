import React, { useLayoutEffect } from 'react'
import { FileText, Info, List } from 'lucide-react'

import { useApp } from '../../store'
import { catalogue, useCatalogue } from './catalog'
import { literatureJoinTasks, runLiteratureJoinTask } from './admission'
import { searchResultPapers } from './result'

import {
  createLiteratureSearch,
  fetchArxivFulltext,
  getLiterature,
  getLiteratureProjects,
  linkLiteraturesToProject,
  listLiteratureSearches,
} from './api'
import {
  discoveryWorkbenchTools,
  fulltextWorkbenchTools,
  literatureListWorkbenchTools,
  literatureWorkbenchTools,
  projectLiteratureWorkbenchTools,
} from './tools'
import type { FeatureModule } from '../../contracts/features'
import { LiteratureList } from './LiteratureList'
import { Discovery } from './Discovery'
import { LiteraturePanel } from './LiteraturePanel'
import { LiteratureCard } from './Card'
import { literaturePublicComponents } from './Component'
import { LiteratureResultTab, literatureResultArtifacts } from './Results'
import { isLiteratureResultTab } from '../workbench/tabs'
import { LiteratureSearchTab } from './Search'
import {
  literatureRetrievalAuthorization,
  literatureCurationInteraction,
  literatureOutlineConfirmation,
  preciseSearchStartInteraction,
  literatureReviewInteraction,
  preciseFulltextSubsetAuthorization,
} from './interaction'
import { LiteratureNotesPanel, LiteratureNotesTitle } from './ReaderNotes'
import { LiteratureAuthorizationReceipt } from './Authorization'
import { GenerateNoteAction } from './Generate'
import {
  LITERATURE_INFORMATION_PANEL_ID,
  LiteratureInformationPanel,
  LiteratureInformationTitle,
} from './ReaderInformation'
import { LITERATURE_NOTES_PANEL_ID, literatureIdFromDocument } from './note'
import { reviewSupersessionKey, searchSupersessionKey } from './projection'
import { VersionComparisonPanel, VersionComparisonTitle } from './ComparisonReader'
import { matchesVersionComparison, VERSION_COMPARISON_PANEL } from './placement'

function LiteratureOverview(): React.JSX.Element {
  return <LiteratureList />
}

function LiteratureScope({ children }: { children: React.ReactNode }): React.JSX.Element | null {
  const { state } = useApp()
  const { projectId } = useCatalogue()
  const target = state.homeSelectedProjectId
  useLayoutEffect(() => catalogue.scope(target), [target])
  return projectId === target ? <React.Fragment key={target}>{children}</React.Fragment> : null
}

async function readDiscoveryResults(searchId: string) {
  const tasks = await listLiteratureSearches()
  const search = tasks.find(
    (task) => task.id === searchId && task.origin === 'discovery' && task.status === 'completed'
  )
  return search ? searchResultPapers(search.result?.papers ?? []) : undefined
}

export function literatureFeature(): FeatureModule {
  return {
    id: 'literature',
    workbenchTools: (environment) => [
      ...literatureWorkbenchTools(environment),
      ...literatureListWorkbenchTools(environment),
      ...discoveryWorkbenchTools({
        submitSearch: createLiteratureSearch,
        readResults: readDiscoveryResults,
        async saveResult(searchId, paperId, projectId, stillCurrent) {
          const [papers, projects] = await Promise.all([
            readDiscoveryResults(searchId),
            getLiteratureProjects(),
          ])
          const paper = papers?.find((item) => item.paper_id === paperId)
          const project = projects.projects.find((item) => item.id === projectId)
          if (!paper || !project || !stillCurrent()) return
          const outcome = await runLiteratureJoinTask(
            [paper],
            'metadata',
            {
              projectId,
              path: [project.name],
            },
            project.name
          )
          const [id] = outcome.ids
          if (!id) return
          const saved = await getLiterature(id, projectId)
          if (saved.id !== id || !saved.projects.some((item) => item.id === projectId)) return
          catalogue.reload()
          return id
        },
      })(environment),
      ...fulltextWorkbenchTools(getLiterature, fetchArxivFulltext)(environment),
      ...projectLiteratureWorkbenchTools(getLiterature, linkLiteraturesToProject)(environment),
    ],
    taskSources: [literatureJoinTasks],
    publicComponents: literaturePublicComponents,
    activityItems: [
      {
        key: 'discovery',
        shell: {
          header: 'window-controls',
          assistantAvailable: (kind) => kind !== 'literature_search',
        },
        label: (i18n) => i18n.getFixedT(null, 'literature')('discovery.title'),
        icon: 'search',
        order: 20,
      },
      {
        key: 'literature',
        shell: {
          header: 'overview',
          title: (i18n) => i18n.getFixedT(null, 'layout')('literature'),
        },
        label: (i18n) => i18n.getFixedT(null, 'layout')('literature'),
        icon: 'books',
        order: 30,
      },
    ],
    panels: [
      {
        key: 'literature-filters',
        route: 'literature',
        title: (i18n) => i18n.getFixedT(null, 'literature')('navigation.overview'),
        slot: 'module',
        render: () => (
          <LiteratureScope>
            <LiteraturePanel />
          </LiteratureScope>
        ),
      },
    ],
    viewerPlugins: [
      {
        kind: 'discovery',
        render: () => (
          <LiteratureScope>
            <Discovery />
          </LiteratureScope>
        ),
      },
      {
        kind: 'project-literature',
        render: () => (
          <LiteratureScope>
            <LiteratureList presentation="project" />
          </LiteratureScope>
        ),
      },
      {
        kind: 'literature',
        render: () => (
          <LiteratureScope>
            <LiteratureOverview />
          </LiteratureScope>
        ),
      },
      {
        kind: 'literature_search',
        dockable: isLiteratureResultTab,
        duplicable: false,
        render: ({ tabId, path, active }) =>
          isLiteratureResultTab(tabId ?? path) ? (
            <LiteratureResultTab tabId={tabId ?? path} active={active} />
          ) : (
            <LiteratureSearchTab tabId={tabId ?? path} />
          ),
      },
    ],
    documentPanels: [
      {
        id: VERSION_COMPARISON_PANEL,
        label: (i18n) => i18n.getFixedT(null, 'literature')('versions.comparison.points'),
        title: <VersionComparisonTitle />,
        placement: 'viewer',
        floating: true,
        icon: <List size={16} />,
        matches: matchesVersionComparison,
        render: (context) => <VersionComparisonPanel key={context.tabId} context={context} />,
      },
      {
        id: LITERATURE_INFORMATION_PANEL_ID,
        label: (i18n) => i18n.getFixedT(null, 'literature')('information.title'),
        title: <LiteratureInformationTitle />,
        placement: 'viewer',
        railPlacement: 'start',
        icon: <Info size={16} />,
        headerSeparator: false,
        matches: (context) => Boolean(literatureIdFromDocument(context)),
        headerActions: 'content',
        render: (context, presentation) => (
          <LiteratureInformationPanel context={context} presentation={presentation} />
        ),
      },
      {
        id: LITERATURE_NOTES_PANEL_ID,
        label: (i18n) => i18n.getFixedT(null, 'literature')('detail.tabs.notes'),
        title: <LiteratureNotesTitle />,
        placement: 'viewer',
        headerActions: 'content',
        resizable: true,
        icon: <FileText size={14} />,
        matches: (context) => Boolean(literatureIdFromDocument(context)),
        render: (context, presentation) => (
          <LiteratureNotesPanel context={context} presentation={presentation} />
        ),
        renderAnnotationAction: (props) => <GenerateNoteAction {...props} />,
      },
    ],
    displayCards: [
      {
        type: 'literature-review',
        layout: 'artifact',
        supersessionKey: reviewSupersessionKey,
        render: (props) => <LiteratureCard {...props} type="literature-review" />,
      },
      {
        type: 'literature-search',
        supersessionKey: searchSupersessionKey,
        supersessionPosition: 'first',
        presentedArtifacts: literatureResultArtifacts,
        render: (props) => <LiteratureCard {...props} type="literature-search" />,
      },
    ],
    interactionPolicies: [
      {
        ...preciseFulltextSubsetAuthorization,
        renderReply: (props) => <LiteratureAuthorizationReceipt {...props} />,
      },
      {
        ...literatureRetrievalAuthorization,
        renderReply: (props) => <LiteratureAuthorizationReceipt {...props} />,
      },
      literatureReviewInteraction,
      preciseSearchStartInteraction,
      literatureCurationInteraction,
      literatureOutlineConfirmation,
    ],
  }
}
