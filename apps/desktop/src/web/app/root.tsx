import React, { useEffect, useState } from 'react'

import { featureRegistry } from './composition'
import { ErrorBoundary } from './Error'
import { Startup } from './Startup'
import { WindowCloseDialog } from '../shell/Close'
import { LocalizationProvider } from './localization'
import { DisplayCardProvider } from '../components/business/Cards'
import { AnswerCopyContext } from '../components/business/clipboard'
import { copyAnswer } from '../features/assistant/copy'
import { InteractionPolicyProvider } from '../components/business/Interactions'
import { TaskCenterProvider } from '../components/business/Tasks'
import { Toaster, ToastProvider } from '../components/ui'
import { NativeSettingsProvider } from '../shell/Settings'
import { resolveDocumentWorkspaceProject } from '../features/workbench/scope'
import { DocumentWorkspaceContext, documentWorkspaces } from '../features/workbench/workspace'
import { assistantProject, StoreProvider, useApp } from '../store'
import { NavigationRecoveryContext } from '../contracts/navigation'
import { ScheduleCreationProvider } from '../features/schedules/Creation'
import { CanvasProvider } from '../features/canvas/Scope'
import { DocumentContributionsContext, ViewerQueryContext } from '../contracts/viewers'
import type { DocumentContributions, ViewerQuery } from '../contracts/features'

const findViewer: ViewerQuery = (kind) => featureRegistry.viewers.get(kind)
const documentContributions: DocumentContributions = {
  toolbarItems: featureRegistry.documentToolbarItems,
  panels: featureRegistry.documentPanels,
}

function ProjectWorkspaceProvider({ children }: { children: React.ReactNode }): React.JSX.Element {
  const { state } = useApp()
  const projectId = resolveDocumentWorkspaceProject(
    state.homeSelectedProjectId,
    assistantProject(state).projectId
  )
  const workspace = documentWorkspaces.forProject(projectId)
  useEffect(() => {
    documentWorkspaces.activateProject(projectId)
  }, [projectId])
  return (
    <DocumentWorkspaceContext.Provider value={workspace}>
      {children}
    </DocumentWorkspaceContext.Provider>
  )
}

export function RendererProviders({ children }: { children: React.ReactNode }): React.JSX.Element {
  const [recovery, setRecovery] = useState(0)
  return (
    <LocalizationProvider>
      <NavigationRecoveryContext.Provider value={() => setRecovery((current) => current + 1)}>
        <ErrorBoundary key={recovery}>
          <ToastProvider>
            <NativeSettingsProvider>
              <WindowCloseDialog />
              <Startup>
                <StoreProvider
                  assistantSources={featureRegistry.assistantSources}
                  recoverHome={recovery > 0}
                >
                  <ProjectWorkspaceProvider>
                    <TaskCenterProvider sources={featureRegistry.taskSources}>
                      <DisplayCardProvider
                        cards={featureRegistry.displayCards}
                        publicComponents={featureRegistry.publicComponents}
                      >
                        <InteractionPolicyProvider policies={featureRegistry.interactionPolicies}>
                          <AnswerCopyContext.Provider value={copyAnswer}>
                            <CanvasProvider>
                              <ScheduleCreationProvider sources={featureRegistry.assistantSources}>
                                <ViewerQueryContext.Provider value={findViewer}>
                                  <DocumentContributionsContext.Provider
                                    value={documentContributions}
                                  >
                                    {children}
                                  </DocumentContributionsContext.Provider>
                                </ViewerQueryContext.Provider>
                              </ScheduleCreationProvider>
                            </CanvasProvider>
                          </AnswerCopyContext.Provider>
                        </InteractionPolicyProvider>
                      </DisplayCardProvider>
                    </TaskCenterProvider>
                  </ProjectWorkspaceProvider>
                </StoreProvider>
              </Startup>
              <Toaster placement="top-right" />
            </NativeSettingsProvider>
          </ToastProvider>
        </ErrorBoundary>
      </NavigationRecoveryContext.Provider>
    </LocalizationProvider>
  )
}
