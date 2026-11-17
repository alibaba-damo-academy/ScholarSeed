import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { DEFAULT_LANGUAGE } from '../../../../localization/catalog'
import { createFormatters } from '../../../../localization/format'
import type { PreferenceLanguage } from '../../../../preferences'
import { Button, Switch } from '../../components/ui'
import { MemoryLibraryActions } from './Library'
import {
  generateSessionMemory,
  getSessionMemory,
  setSessionMemory,
  MEMORY_POLL_INTERVAL_MS,
  memoryErrorKey,
  memoryJobRunning,
  memoryStatusKey,
  type SessionMemoryState,
  type MemoryScope,
} from './memories.ts'

function MemorySwitch({
  scope,
  enabled,
  disabled,
  testId,
  onChange,
}: {
  scope: MemoryScope
  enabled: boolean
  disabled: boolean
  testId: string
  onChange: (enabled: boolean) => void
}): React.JSX.Element {
  const { t } = useTranslation('conversation')
  const label = t(scope === 'global' ? 'memory.useGlobal' : 'memory.useProject')
  return (
    <div className="flex items-center gap-[var(--vds-space-2)]">
      <Switch
        checked={enabled}
        disabled={disabled}
        label={label}
        title={t(scope === 'global' ? 'memory.useGlobalHint' : 'memory.useHint')}
        onCheckedChange={onChange}
        data-testid={testId}
      />
      <span>{label}</span>
    </div>
  )
}

/** A draft preference is sent only when its real conversation is created. */
export function DraftMemoryControls({
  enabled,
  globalEnabled,
  onGlobalChange,
  onChange,
  projectId,
}: {
  enabled: boolean
  projectId: string | null
  globalEnabled: boolean
  onGlobalChange: (enabled: boolean) => void
  onChange: (enabled: boolean) => void
}): React.JSX.Element {
  const { t } = useTranslation('conversation')
  return (
    <div className="flex flex-wrap items-center gap-[var(--vds-space-3)] px-[var(--vds-space-4)] py-[var(--vds-space-2)] text-[length:var(--vds-font-caption)] leading-[var(--vds-lh-caption)] text-[var(--vds-text-secondary)]">
      <MemorySwitch
        scope="global"
        enabled={globalEnabled}
        disabled={false}
        testId="draft-global-memory-toggle"
        onChange={onGlobalChange}
      />
      <MemorySwitch
        scope="project"
        enabled={Boolean(projectId) && enabled}
        disabled={!projectId}
        testId="draft-memory-toggle"
        onChange={onChange}
      />
      <Button
        variant="secondary"
        size="xs"
        disabled
        title={t(projectId ? 'memory.noHistory' : 'memory.noProject')}
      >
        {t('memory.generate')}
      </Button>
      <MemoryLibraryActions
        key={projectId ?? 'no-project'}
        target={projectId ? { projectId } : null}
      />
    </div>
  )
}

interface MemoryControlsProps {
  sessionId: string
  busy: boolean
}

/** Only explicit user actions write memory or change the session binding. */
export function MemoryControls({ sessionId, busy }: MemoryControlsProps): React.JSX.Element {
  const { t, i18n } = useTranslation('conversation')
  const format = createFormatters((i18n.resolvedLanguage ?? DEFAULT_LANGUAGE) as PreferenceLanguage)
  const [state, setState] = useState<SessionMemoryState | null>(null)
  const [pending, setPending] = useState<'toggle' | 'generate' | null>(null)
  const [loadError, setLoadError] = useState(false)
  const [actionError, setActionError] = useState<ReturnType<typeof memoryErrorKey> | ''>('')
  const [refresh, setRefresh] = useState(0)
  const version = useRef(0)
  const mounted = useRef(true)
  const submitting = useRef(false)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  useEffect(() => {
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const requestVersion = ++version.current
    const controller = new AbortController()
    const load = async (): Promise<void> => {
      if (!active || version.current !== requestVersion) return
      try {
        const next = await getSessionMemory(sessionId, controller.signal)
        if (!active || version.current !== requestVersion) return
        setState(next)
        setLoadError(false)
        // The renderer may finish streaming before the server settles the turn.
        if (memoryJobRunning(next.job) || next.busy)
          timer = setTimeout(() => void load(), MEMORY_POLL_INTERVAL_MS)
      } catch {
        if (!active || version.current !== requestVersion) return
        setLoadError(true)
        // Passive reads may recover; never repeat a write after an uncertain outcome.
        timer = setTimeout(() => void load(), MEMORY_POLL_INTERVAL_MS)
      }
    }
    void load()
    return () => {
      active = false
      controller.abort()
      clearTimeout(timer)
    }
  }, [sessionId, busy, refresh])

  const perform = async (
    operation: 'toggle' | 'generate',
    scope: MemoryScope = 'project',
    enabled?: boolean
  ): Promise<void> => {
    if (submitting.current) return
    submitting.current = true
    version.current += 1
    setPending(operation)
    setActionError('')
    try {
      if (operation === 'toggle') {
        const next = await setSessionMemory(sessionId, scope, Boolean(enabled))
        if (mounted.current) setState(next)
      } else {
        await generateSessionMemory(sessionId)
      }
    } catch (error) {
      if (mounted.current) setActionError(memoryErrorKey(error))
    } finally {
      submitting.current = false
      if (mounted.current) {
        setPending(null)
        setRefresh((value) => value + 1)
      }
    }
  }

  const running = memoryJobRunning(state?.job)
  const disabled = !state || loadError || Boolean(pending) || busy || Boolean(state.busy)
  const statusKey = state ? memoryStatusKey(state) : 'memory.loading'
  const failed = state?.job && ['failed', 'interrupted', 'partial'].includes(state.job.state)
  const metrics = !running ? state?.job?.metrics : undefined
  const metricValue = (value: number | null): string =>
    value === null ? t('memory.metricUnavailable') : format.number(value)
  return (
    <div
      data-testid="conversation-memory"
      className="flex shrink-0 flex-wrap items-center gap-[var(--vds-space-3)] border-b border-[var(--vds-border-default)] bg-[var(--vds-bg-gray-default)] px-[var(--vds-space-4)] py-[var(--vds-space-2)] text-[length:var(--vds-font-caption)] leading-[var(--vds-lh-caption)] text-[var(--vds-text-secondary)]"
    >
      <MemorySwitch
        scope="global"
        enabled={state?.global_enabled ?? false}
        disabled={disabled}
        testId="conversation-global-memory-toggle"
        onChange={(value) => void perform('toggle', 'global', value)}
      />
      <MemorySwitch
        scope="project"
        enabled={state?.project_enabled ?? false}
        disabled={disabled || !state?.project_id}
        testId="conversation-memory-toggle"
        onChange={(value) => void perform('toggle', 'project', value)}
      />
      <Button
        variant="secondary"
        size="xs"
        disabled={disabled || running || !state?.can_generate || !state?.model_configured}
        loading={pending === 'generate' || running}
        title={t('memory.generateHint')}
        aria-label={t('memory.generate')}
        data-testid="conversation-memory-generate"
        onClick={() => void perform('generate')}
      >
        {t('memory.generate')}
      </Button>
      <MemoryLibraryActions
        key={state?.project_id ?? 'no-project'}
        target={state?.project_id ? { sessionId } : null}
        clearDisabled={busy || Boolean(state?.busy) || running || Boolean(pending)}
        onCleared={() => setRefresh((value) => value + 1)}
      />
      <span
        data-testid="conversation-memory-status"
        role={actionError || loadError || failed ? 'alert' : 'status'}
        aria-live="polite"
      >
        {actionError
          ? t(actionError)
          : loadError
            ? t('memory.loadFailed')
            : statusKey
              ? t(statusKey)
              : null}
      </span>
      {metrics && (
        <span
          data-testid="conversation-memory-metrics"
          className="flex min-w-0 flex-wrap items-center gap-[var(--vds-space-2)]"
        >
          <span>
            {t(metrics.usage_complete ? 'memory.inputTokens' : 'memory.reportedInputTokens', {
              tokens: metricValue(metrics.input_tokens),
            })}
          </span>
          <span>
            {t(metrics.usage_complete ? 'memory.outputTokens' : 'memory.reportedOutputTokens', {
              tokens: metricValue(metrics.output_tokens),
            })}
          </span>
          <span>
            {metrics.elapsed_seconds === null
              ? t('memory.elapsedUnavailable')
              : t('memory.elapsedSeconds', {
                  seconds: format.number(metrics.elapsed_seconds, { maximumFractionDigits: 1 }),
                })}
          </span>
          {!metrics.usage_complete && <span>{t('memory.usageIncomplete')}</span>}
        </span>
      )}
      {(loadError || actionError) && (
        <Button
          variant="ghost"
          size="xs"
          onClick={() => {
            setActionError('')
            setRefresh((value) => value + 1)
          }}
        >
          {t('memory.refresh')}
        </Button>
      )}
    </div>
  )
}
