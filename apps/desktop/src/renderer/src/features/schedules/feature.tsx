import React from 'react'
import { flushSync } from 'react-dom'
import { Timer } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { FeatureModule } from '../../contracts/features'
import { Button } from '../../components/ui'
import { selectedProject, useApp } from '../../store'
import { toolFailure, type WorkbenchTool } from '../../contracts/operationtools.ts'
import { SchedulesPage } from './Page'
import { Proposal } from './Proposal'
import { NAME_LIMIT, SCHEDULE_CARD, SCHEDULE_ROUTE } from './model'
import { loadScheduleGroups, loadSchedules, openScheduleConversation } from './api'
import { ExecutionDeleteDescription } from './Archive'
import { GroupActions } from './Group'
import {
  ScheduleOverviewAnchor,
  ScheduleArchiveNotice,
  ScheduleConversationTitle,
  ScheduleConversationEdit,
  ScheduleOverview,
} from './Conversation'

const SCHEDULE_RUN_PAGE_SIZE = 20

function Entry(): React.JSX.Element {
  const { t } = useTranslation('schedules')
  const { state, act } = useApp()
  return (
    <Button
      variant="ghost"
      data-testid="project-schedules"
      aria-pressed={state.mainView === SCHEDULE_ROUTE}
      className="w-full !h-[var(--project-navigation-action-height)] !justify-start !gap-[var(--navigation-button-gap)] !px-[var(--space-2)] !font-[var(--fw-regular)] aria-pressed:!bg-[var(--surface-hover)]"
      onClick={() => act.openWorkbenchView(SCHEDULE_ROUTE, { preserveProject: true })}
    >
      <Timer strokeWidth={1.5} className="text-[var(--icon-outline-default)]" />
      {t('title')}
    </Button>
  )
}

export function schedulesFeature(): FeatureModule {
  return {
    id: SCHEDULE_ROUTE,
    workbenchTools: ({ actions, getSnapshot }): WorkbenchTool[] => [
      {
        name: 'open_project_schedules',
        description:
          'Open the scheduled tasks page for the current project, preserving project scope.',
        capability: 'project',
        scope: 'project',
        page: true,
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        async execute() {
          const project = selectedProject(getSnapshot())
          if (!project) return toolFailure('project_required')
          flushSync(() => actions.openWorkbenchView(SCHEDULE_ROUTE, { preserveProject: true }))
          const current = getSnapshot()
          return current.mainView === SCHEDULE_ROUTE && selectedProject(current)?.id === project.id
            ? { status: 'completed', view: SCHEDULE_ROUTE, projectId: project.id }
            : toolFailure('outcome_unconfirmed')
        },
      },
      {
        name: 'read_project_schedule',
        description:
          'Read a schedule by exact ID or unique exact name in the current project, with execution statuses and session IDs.',
        capability: 'project',
        scope: 'project',
        page: true,
        inputSchema: {
          type: 'object',
          properties: {
            schedule: { type: 'string', minLength: 1, maxLength: NAME_LIMIT },
            offset: { type: 'integer', minimum: 0 },
          },
          required: ['schedule'],
          additionalProperties: false,
        },
        async execute({ schedule, offset = 0 }, execution) {
          const project = selectedProject(getSnapshot())
          if (!project) return toolFailure('project_required')
          try {
            const snapshot = await loadSchedules(project.id)
            if (execution.check() || selectedProject(getSnapshot())?.id !== project.id) {
              return toolFailure('context_changed')
            }
            const exactId = snapshot.tasks.find((task) => task.id === schedule)
            const matches = exactId
              ? [exactId]
              : snapshot.tasks.filter((task) => task.name === schedule)
            if (matches.length === 0) return toolFailure('schedule_not_found')
            if (matches.length > 1) return toolFailure('schedule_name_ambiguous')
            const [task] = matches
            const runs = snapshot.runs
              .filter((run) => run.task_id === task.id)
              .sort((left, right) => right.started_at - left.started_at)
            const start = offset as number
            return {
              status: 'completed',
              projectId: project.id,
              schedule: {
                id: task.id,
                name: task.name,
                frequency: task.frequency,
                enabled: task.enabled,
                nextAt: task.next_at,
              },
              total: runs.length,
              runs: runs.slice(start, start + SCHEDULE_RUN_PAGE_SIZE).map((run) => ({
                id: run.id,
                status: run.status,
                sessionId: run.session_id,
                startedAt: run.started_at,
                finishedAt: run.finished_at,
              })),
            }
          } catch (error) {
            console.warn('Unable to read project schedule', error)
            return toolFailure('schedule_unavailable')
          }
        },
      },
    ],
    sessionGroups: [
      {
        id: SCHEDULE_ROUTE,
        load: async (projectId) => {
          const [groups, snapshot] = await Promise.all([
            loadScheduleGroups(projectId),
            loadSchedules(projectId),
          ])
          return groups.map((group) => ({
            ...group,
            renderActions: (children) => (
              <GroupActions projectId={projectId} taskId={group.id} name={group.title}>
                {children}
              </GroupActions>
            ),
            open: snapshot.tasks.some((task) => task.id === group.id)
              ? async () => {
                  const result = await openScheduleConversation(projectId, group.id)
                  if (!result.session_id) throw new Error('schedule_run_session_unavailable')
                  return result.session_id
                }
              : undefined,
            renderDeleteDescription: (session) => (
              <ExecutionDeleteDescription name={session.title} />
            ),
            icon: (
              <Timer
                strokeWidth={1.5}
                aria-hidden
                className="size-[var(--icon-7)] shrink-0 text-[var(--text-tertiary)]"
              />
            ),
          }))
        },
      },
    ],
    panels: [
      {
        key: 'schedule-conversation-edit',
        slot: 'conversation-actions',
        title: (i18n) => i18n.getFixedT(null, 'schedules')('edit'),
        render: () => <ScheduleConversationEdit />,
      },
      {
        key: 'schedule-readonly-notice',
        slot: 'conversation-readonly-notice',
        title: (i18n) => i18n.getFixedT(null, 'schedules')('title'),
        render: (props) => <ScheduleArchiveNotice>{props?.children}</ScheduleArchiveNotice>,
      },
      {
        key: 'schedule-conversation-title',
        slot: 'conversation-title',
        title: (i18n) => i18n.getFixedT(null, 'schedules')('title'),
        render: (props) => <ScheduleConversationTitle>{props?.children}</ScheduleConversationTitle>,
      },
      {
        key: 'schedule-overview-icon',
        slot: 'conversation-overview-icon',
        title: (i18n) => i18n.getFixedT(null, 'schedules')('title'),
        render: (props) => (
          <ScheduleOverviewAnchor requestOverviewOpen={props?.requestOverviewOpen}>
            {props?.children}
          </ScheduleOverviewAnchor>
        ),
      },
      {
        key: 'schedule-overview',
        slot: 'conversation-overview',
        title: (i18n) => i18n.getFixedT(null, 'schedules')('title'),
        render: () => <ScheduleOverview />,
      },
      {
        key: 'schedule-entry',
        slot: 'project-action',
        title: (i18n) => i18n.getFixedT(null, 'schedules')('title'),
        render: () => <Entry />,
      },
      {
        key: SCHEDULE_ROUTE,
        slot: 'project-page',
        title: (i18n) => i18n.getFixedT(null, 'schedules')('title'),
        render: () => <SchedulesPage />,
      },
    ],
    displayCards: [
      {
        type: SCHEDULE_CARD,
        placement: 'answer',
        render: ({ cardId, content }) => (
          <Proposal key={cardId} cardId={cardId} content={content} />
        ),
      },
    ],
  }
}
