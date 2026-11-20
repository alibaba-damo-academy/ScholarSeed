import React from 'react'
import { Timer } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { FeatureModule } from '../../contracts/features'
import { Button } from '../../components/ui'
import { useApp } from '../../store'
import { SchedulesPage } from './Page'
import { Proposal } from './Proposal'
import { SCHEDULE_CARD, SCHEDULE_ROUTE } from './model'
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

function Entry(): React.JSX.Element {
  const { t } = useTranslation('schedules')
  const { state, act } = useApp()
  return (
    <Button
      variant="ghost"
      data-testid="project-schedules"
      aria-pressed={state.mainView === SCHEDULE_ROUTE}
      className="w-full !h-[var(--vds-project-navigation-action-height)] !justify-start !gap-[var(--vds-navigation-button-gap)] !px-[var(--vds-space-2)] !font-[var(--vds-fw-regular)] aria-pressed:!bg-[var(--vds-surface-hover)]"
      onClick={() => act.openWorkbenchView(SCHEDULE_ROUTE, { preserveProject: true })}
    >
      <Timer strokeWidth={1.5} className="text-[var(--vds-icon-outline-default)]" />
      {t('title')}
    </Button>
  )
}

export function schedulesFeature(): FeatureModule {
  return {
    id: SCHEDULE_ROUTE,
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
                className="size-[var(--vds-icon-7)] shrink-0 text-[var(--vds-text-tertiary)]"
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
