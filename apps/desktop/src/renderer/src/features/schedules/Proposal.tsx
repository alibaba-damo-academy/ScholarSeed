import { registeredProjects } from '../../project'
import React, { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Timer } from 'lucide-react'
import { Alert, Button, useToast } from '../../components/ui'
import { activeThread, useApp } from '../../store'
import { Receipt } from '../../components/primitive/Receipt'
import { cachedSchedules, loadSchedules } from './api'
import { useScheduleCreation, useScheduleExecution } from './Creation'
import { scheduleCadence } from './labels'
import { snapshotTask, SCHEDULE_CHANGED, type ScheduleSnapshot, type ScheduledTask } from './model'

export function Proposal({
  cardId,
  content,
}: {
  cardId: string
  content: Record<string, unknown>
}): React.JSX.Element | null {
  const { t } = useTranslation('schedules')
  const { state } = useApp()
  const creation = useScheduleCreation()
  const execute = useScheduleExecution()
  const { toast } = useToast()
  const thread = activeThread(state)
  const project = registeredProjects(state).find(
    (candidate) => candidate.path === thread.projectPath
  )
  const identity =
    typeof content.task_id === 'string' ? content.task_id : `card:${thread.sessionId}:${cardId}`
  const warm = project ? cachedSchedules(project.id) : undefined
  const initial = snapshotTask(warm, identity)
  const [created, setCreated] = useState(Boolean(initial))
  const [saved, setSaved] = useState<ScheduledTask | null>(initial ?? null)
  const [checking, setChecking] = useState(!warm)
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const schedule = saved
  useEffect(() => {
    let active = true
    if (!project) {
      setChecking(false)
      return
    }
    const apply = (snapshot: ScheduleSnapshot): void => {
      const existing = snapshotTask(snapshot, identity)
      setCreated(Boolean(existing))
      setSaved(existing ?? null)
      setFailed(false)
      setChecking(false)
    }
    const refresh = (): void => {
      void loadSchedules(project.id)
        .then((result) => {
          if (active) apply(result)
        })
        .catch(() => {
          if (active) {
            setFailed(true)
            setChecking(false)
          }
        })
    }
    // 打开会话前侧栏已加载快照：首帧直接采信，不发打开后请求；
    // 仅冷缓存或计划变更（SCHEDULE_CHANGED）时回源刷新。
    const snapshot = cachedSchedules(project.id)
    if (snapshot && snapshotTask(snapshot, identity)) apply(snapshot)
    else refresh()
    window.addEventListener(SCHEDULE_CHANGED, refresh)
    return () => {
      active = false
      window.removeEventListener(SCHEDULE_CHANGED, refresh)
    }
  }, [project?.id, identity])
  const operate = async (run: boolean): Promise<void> => {
    if (!project || thread.readOnly || pending.current) return
    pending.current = true
    setBusy(true)
    setFailed(false)
    try {
      const latest = (await loadSchedules(project.id)).tasks.find((task) => task.id === identity)
      if (!latest) {
        toast({ title: t('taskUnavailable'), tone: 'error' })
        return
      }
      setSaved(latest)
      if (run) {
        await execute(project.id, latest)
      } else creation.edit(project.id, latest)
    } catch {
      toast({ title: t('actionFailed'), tone: 'error' })
    } finally {
      pending.current = false
      setBusy(false)
    }
  }
  if (failed) return <Alert tone="error" description={t('actionFailed')} />
  if (!project || !schedule) return null
  if (created)
    return (
      <div data-testid="schedule-proposal" aria-label={t('created')}>
        <Receipt
          title={schedule.name}
          description={scheduleCadence(schedule, t)}
          icon={<Timer strokeWidth={1.5} aria-hidden="true" />}
          iconAppearance="bordered"
          compact
          onOpen={() => void operate(false)}
          openLabel={t('editTaskTitle', { name: schedule.name })}
          busy={checking || busy || thread.readOnly}
          showOpenButton={false}
          action={
            <>
              <Button
                variant="ghost"
                size="md"
                disabled={checking || busy || thread.readOnly}
                onClick={() => void operate(false)}
              >
                {t('openTask')}
              </Button>
              <Button
                variant="outline"
                size="md"
                disabled={checking || busy || thread.readOnly}
                loading={busy}
                onClick={() => void operate(true)}
              >
                {t('runImmediately')}
              </Button>
            </>
          }
        />
      </div>
    )
  return null
}
