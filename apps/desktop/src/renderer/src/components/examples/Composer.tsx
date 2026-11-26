import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useId,
  useCallback,
  type ReactNode,
} from 'react'
import { GripVertical, ChevronDown, ChevronUp } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Composer } from '../business/Composer'
import { AiPanel } from '../../features/assistant/AiPanel'
import { AssistantContextQuote } from '../../features/assistant/Quote'
import { ResourceSuggestion } from '../../features/resources/Suggestion'
import type { ResourceInput } from '../../features/resources/ai'
import { StoreProvider, useApp, type ComposerReference, type ModelCatalog } from '../../store'
import { constrainFloatingPanel } from '../../shell/geometry'
import { IconButton, Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from '../ui'
import { ExampleCategories, ExampleChoice, ExampleControls, ExampleGrid } from './Example'
import type { SceneReference } from './Scene'
import { Specimen } from './Specimen'
import { installExampleFetch, materialSessionRead } from './utils'

const MODE_LABELS = {
  compact: { labelKey: 'composerPreview.modes.compact' },
  wide: { labelKey: 'composerPreview.modes.wide' },
  floating: { labelKey: 'composerPreview.modes.floating' },
  bubble: { labelKey: 'composerPreview.modes.bubble' },
} as const
const MODE_DESCRIPTIONS = {
  compact: { labelKey: 'composerPreview.descriptions.compact' },
  wide: { labelKey: 'composerPreview.descriptions.wide' },
  floating: { labelKey: 'composerPreview.descriptions.floating' },
  bubble: { labelKey: 'composerPreview.descriptions.bubble' },
} as const
const CONTROL_LABELS = {
  content: { labelKey: 'composerPreview.controls.content' },
  disabled: { labelKey: 'composerPreview.controls.disabled' },
  running: { labelKey: 'composerPreview.controls.running' },
  disclaimer: { labelKey: 'composerPreview.controls.disclaimer' },
  expanded: { labelKey: 'composerPreview.controls.expanded' },
  title: { labelKey: 'composerPreview.controls.title' },
  free: { labelKey: 'composerPreview.controls.free' },
  quote: { labelKey: 'composerPreview.controls.quote' },
} as const
const VALUE_LABELS = {
  empty: { labelKey: 'composerPreview.values.empty' },
  text: { labelKey: 'composerPreview.values.text' },
  attachment: { labelKey: 'composerPreview.values.attachment' },
  reference: { labelKey: 'composerPreview.values.reference' },
  mixed: { labelKey: 'composerPreview.values.mixed' },
} as const
const TOGGLE_LABELS = {
  disabled: {
    yes: 'composerPreview.values.disabled.yes',
    no: 'composerPreview.values.disabled.no',
  },
  running: { yes: 'composerPreview.values.running.yes', no: 'composerPreview.values.running.no' },
  disclaimer: {
    yes: 'composerPreview.values.disclaimer.yes',
    no: 'composerPreview.values.disclaimer.no',
  },
  expanded: {
    yes: 'composerPreview.values.expanded.yes',
    no: 'composerPreview.values.expanded.no',
  },
  title: { yes: 'composerPreview.values.title.yes', no: 'composerPreview.values.title.no' },
  free: { yes: 'composerPreview.values.free.yes', no: 'composerPreview.values.free.no' },
  quote: { yes: 'composerPreview.values.quote.yes', no: 'composerPreview.values.quote.no' },
} as const
const MODES = ['compact', 'wide', 'floating', 'bubble'] as const
export type ComposerMode = (typeof MODES)[number]
type Content = 'empty' | 'text' | 'attachment' | 'reference' | 'mixed'
interface Options {
  content: Content
  disabled: boolean
  running: boolean
  disclaimer: boolean
  expanded: boolean
  title: boolean
  free: boolean
  quote: boolean
}
const defaults = (): Options => ({
  content: 'text',
  disabled: false,
  running: false,
  disclaimer: true,
  expanded: true,
  title: true,
  free: false,
  quote: true,
})
interface Materials {
  catalog: ModelCatalog
  attachments: ComposerReference[]
}
const SESSION = 'composer-preview'
const KEYBOARD_STEP = 16

function BubbleSample({ quote }: { quote: boolean }): ReactNode {
  const { t } = useTranslation('examples')
  const [open, setOpen] = useState(true)
  const [pinned, setPinned] = useState(false)
  const selectedText = t('composerPreview.quoteText')
  const target = useRef<HTMLDivElement>(null)
  const [point, setPoint] = useState<{ x: number; y: number } | null>(null)
  useLayoutEffect(() => {
    const element = target.current
    if (!element) return
    const update = (): void => {
      const bounds = element.getBoundingClientRect()
      setPoint((current) =>
        current?.x === bounds.left && current.y === bounds.bottom
          ? current
          : { x: bounds.left, y: bounds.bottom }
      )
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  const snapshot = useMemo<Promise<ResourceInput>>(
    () =>
      Promise.resolve({
        source: {
          project_id: 'preview-project',
          source_id: 'notes.md',
          source_revision: 'preview',
        },
        scope: 'selection',
        selection: {
          locator: {
            kind: 'text',
            start_line: 1,
            start_column: 1,
            end_line: 1,
            end_column: selectedText.length + 1,
          },
          selected_text: selectedText,
          selected_text_hash: 'preview-selection',
        },
      }),
    [selectedText]
  )
  return (
    <div className="p-[var(--space-4)]">
      <div ref={target}>
        {quote && <AssistantContextQuote label={t('composerPreview.source')} text={selectedText} />}
      </div>
      {open && point && (
        <ResourceSuggestion
          action="explain"
          identity="composer-bubble-preview"
          selectedText={selectedText}
          point={point}
          snapshot={snapshot}
          pinned={pinned}
          onPinnedChange={setPinned}
          onClose={() => setOpen(false)}
        />
      )}
    </div>
  )
}

function SampleContent({
  mode,
  options,
  catalog,
  attachments,
  onExpandedChange,
  onRunningChange,
}: Materials & {
  mode: ComposerMode
  options: Options
  onExpandedChange?: (value: boolean) => void
  onRunningChange?: (value: boolean) => void
}): ReactNode {
  const { t } = useTranslation('examples')
  const { state, set, composerDraft, getSnapshot } = useApp()
  const session = `${SESSION}-${useId()}`
  useLayoutEffect(() => {
    let permission = 'safe_auto'
    let model = catalog.models[0].key
    let effort = catalog.models[0].reasoning_effort ?? ''
    const json = (value: unknown, status = 200): Response =>
      new Response(JSON.stringify(value), {
        status,
        headers: { 'content-type': 'application/json' },
      })
    // Scope material interactions to this sample, including reset and concurrent basic previews.
    return installExampleFetch(window, (next) => async (input, init) => {
      const request = input instanceof Request ? input : null
      const url = new URL(request?.url ?? String(input), window.location.href)
      const path = decodeURIComponent(url.pathname)
      const prefix = `/api/serve/sessions/${session}/`
      const assistantPrefix = `/api/assistant/sessions/${session}/`
      const contextPath = `${assistantPrefix}context`
      const read = materialSessionRead(
        url,
        (init?.method ?? request?.method ?? 'GET').toUpperCase(),
        { id: 'composer-material', path: '/tmp/scholarseed-preview' },
        session
      )
      if (read) return read
      const method = (init?.method ?? request?.method ?? 'GET').toUpperCase()
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {}
      if (path === '/api/serve/settings/permission-mode' && method === 'POST')
        return json({ mode: body.mode })
      if (
        path === '/api/serve/runtime/prepare' &&
        method === 'POST' &&
        body.service_instance_id === session
      )
        return json({
          request_id: body.request_id,
          session_id: null,
          model_id: body.model_id,
          service_instance_id: session,
          state: 'applied',
          error: '',
        })
      if (!path.startsWith(prefix) && !path.startsWith(assistantPrefix)) return next(input, init)
      if (path === contextPath) {
        const current = getSnapshot().aiPanel
        const refs = method === 'PATCH' && Array.isArray(body.refs) ? body.refs : current.refs
        return json({
          session_id: session,
          revision: current.revision + (method === 'PATCH' ? 1 : 0),
          project_policy: 'explicit_only',
          search_scope: 'disabled',
          refs,
          capabilities: [],
          updated_at: 1_788_100_000,
        })
      }
      if (path === `${assistantPrefix}annotations`) return json({ annotations: [] })
      if (path.startsWith(assistantPrefix) && path.endsWith('/links'))
        return json({ ok: true, links: [] })
      const action = path.slice(prefix.length)
      if (action === 'file-references/location' && method === 'GET') {
        const referenceId = url.searchParams.get('reference_id')
        const attachment = attachments.find(
          (item) => item.type !== 'skill' && item.id === referenceId
        )
        return attachment
          ? json({ ok: true, path: attachment.path, kind: attachment.type })
          : json({ ok: false }, 404)
      }
      if (action === 'mode') {
        if (method === 'POST' && ['ask', 'safe_auto', 'bypassPermissions'].includes(body.mode))
          permission = body.mode
        return json({
          ok: true,
          mode: permission,
          active_mode: permission,
          modes: ['ask', 'safe_auto', 'bypassPermissions'],
          deferred: false,
          backend: 'codex',
        })
      }
      if (action === 'model') {
        if (method === 'POST') {
          if (!catalog.models.some((item) => item.key === body.model_id && !item.disabled))
            return json({ ok: false }, 422)
          model = body.model_id
          effort = body.reasoning_effort ?? ''
        }
        return json({
          ok: true,
          session_id: session,
          model_id: model,
          active_model_id: model,
          reasoning_effort: effort,
          active_reasoning_effort: effort,
          runtime: { name: 'codex', model_id: model },
        })
      }
      if (action === 'runtime/reconfigure' && method === 'GET')
        return new Response(null, { status: 204 })
      if (action === 'queue' && method === 'GET') return json({ messages: [] })
      if (action === 'interrupt' && method === 'POST') {
        onRunningChange?.(false)
        set((current) => ({
          threads: {
            ...current.threads,
            [session]: {
              ...current.threads[session],
              activeTurnId: undefined,
              queuedMessages: [],
            },
          },
        }))
        return json({ ok: true, idle: true })
      }
      if (action === 'turns' && method === 'POST') {
        const turn = crypto.randomUUID()
        onRunningChange?.(true)
        set((current) => ({
          threads: {
            ...current.threads,
            [session]: {
              ...current.threads[session],
              running: true,
              status: 'running',
              activeTurnId: turn,
            },
          },
        }))
        return json({ ok: true, accepted: true, disposition: 'direct', turn_id: turn })
      }
      return json({ ok: false }, 404)
    })
  }, [session, catalog, attachments, getSnapshot, set, onRunningChange])
  const host = useRef<HTMLDivElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null)
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null)
  const [expanded, setExpanded] = useState(options.expanded)
  useEffect(() => {
    setExpanded(options.expanded)
  }, [options.expanded])
  useEffect(() => {
    set({
      activeSession: session,
      backendReady: true,
      serviceInstanceId: session,
      mainView: 'home',
      model: catalog.models[0].key,
      catalog,
      runtimeReadiness: {
        action: 'retry',
        code: 'ready',
        message: t('composerPreview.ready'),
        ready: true,
      },
      sessions: [
        {
          id: session,
          title: t('business.seed.composerTitle'),
          status: 'dormant',
          meta: 'Codex',
          timeLabel: t('business.seed.now'),
          current: true,
          activityAt: 1_788_100_000,
          createdAt: 1_788_100_000,
          projectPath: '/tmp/scholarseed-preview',
        },
      ],
      threads: {
        [session]: {
          id: session,
          title: t('business.seed.composerTitle'),
          conversation: [],
          sessionId: session,
          lastSeq: 0,
          running: false,
          status: 'dormant',
          projectPath: '/tmp/scholarseed-preview',
          transportState: 'live',
        },
      },
      workspacePath: '/tmp/scholarseed-preview',
      defaultWorkspacePath: '/tmp/scholarseed-preview',
    })
  }, [catalog, session, set, t])
  useEffect(() => {
    const withText = options.content === 'text' || options.content === 'mixed'
    const text = withText ? t('businessPreview.composer.draftText') : ''
    composerDraft.set(text)
    set({
      composerRefs:
        options.content === 'attachment' || options.content === 'mixed'
          ? attachments.slice(0, 2)
          : [],
    })
  }, [options.content, attachments, composerDraft, set, t])
  useEffect(() => {
    set((current) => ({
      threads: {
        ...current.threads,
        [session]: {
          ...current.threads[session],
          running: options.running,
          interrupting: false,
          status: options.running ? 'running' : 'dormant',
          readOnly: options.disabled,
        },
      },
    }))
  }, [options.disabled, options.running, session, set])
  useEffect(() => {
    const selected = options.content === 'reference' || options.content === 'mixed'
    set((current) => ({
      aiPanel: {
        ...current.aiPanel,
        sessionId: session,
        contextState: 'ready',
        refs: selected
          ? [
              {
                ref_id: 'composer-selection',
                kind: 'selection',
                source_id: 'notes.md',
                label: t('composerPreview.source'),
                retention: 'next_turn',
                origin: 'explicit',
                anchor: {
                  locator: {
                    kind: 'text',
                    start_line: 1,
                    start_column: 1,
                    end_line: 1,
                    end_column: 20,
                  },
                  selected_text_hash: 'preview-selection',
                  preview_text: t('composerPreview.quoteText'),
                  snapshot_text: t('composerPreview.quoteText'),
                },
              },
            ]
          : [],
        submittedRefIds: [],
      },
    }))
  }, [options.content, session, set, t])
  const reference = state.aiPanel.refs.find((ref) => ref.ref_id === 'composer-selection')
  const removeQuote = (): void =>
    set((current) => ({
      aiPanel: {
        ...current.aiPanel,
        refs: current.aiPanel.refs.filter((ref) => ref.ref_id !== 'composer-selection'),
      },
    }))
  const quote = reference ? (
    <AssistantContextQuote
      label={reference.label}
      text={reference.anchor?.preview_text ?? ''}
      onRemove={removeQuote}
    />
  ) : undefined
  const constrain = (next: { left: number; top: number }): void => {
    if (!host.current || !panel.current) return
    setPosition(
      constrainFloatingPanel(
        next,
        host.current.clientWidth,
        host.current.clientHeight,
        panel.current.offsetWidth,
        panel.current.offsetHeight
      )
    )
  }
  useLayoutEffect(() => {
    if (!options.free) {
      setPosition(null)
      return
    }
    const update = (): void =>
      setPosition((current) => {
        if (!current || !host.current || !panel.current) return current
        return constrainFloatingPanel(
          current,
          host.current.clientWidth,
          host.current.clientHeight,
          panel.current.offsetWidth,
          panel.current.offsetHeight
        )
      })
    const observer = new ResizeObserver(update)
    if (host.current) observer.observe(host.current)
    if (panel.current) observer.observe(panel.current)
    return () => observer.disconnect()
  }, [options.free])
  if (mode === 'bubble')
    return (
      <Specimen title={t('composerPreview.modes.bubble')}>
        <BubbleSample quote={options.quote} />
      </Specimen>
    )
  const composer = (
    <Composer
      surface="assistant"
      contextReferences={
        quote
          ? [{ key: 'composer-selection', inline: false, content: quote, onRemove: removeQuote }]
          : []
      }
    />
  )
  if (mode !== 'floating')
    return (
      <div
        data-testid="composer-sample"
        data-mode={mode}
        className={`mx-auto w-full min-w-0 ${mode === 'compact' ? 'max-w-[var(--conversation-split-min-width)]' : ''} ${!options.disclaimer ? '[&_[data-testid=composer-ai-disclaimer]]:hidden' : ''}`}
      >
        <fieldset disabled={options.disabled} className="contents">
          {composer}
        </fieldset>
      </div>
    )
  return (
    <div
      ref={host}
      className="relative min-h-[calc(var(--component-preview-height)*3)] min-w-0"
      data-testid="composer-floating-workspace"
    >
      <div
        ref={panel}
        data-testid="composer-floating-panel"
        className={`absolute bottom-[var(--space-4)] right-[var(--space-4)] w-[var(--floating-conversation-width)] max-w-[calc(100%-var(--space-8))] rounded-[var(--radius-6)] bg-[var(--bg-white-default)] shadow-[var(--shadow-aidialog-2)] [&_.vds-ai-panel]:!bg-transparent [&_.vds-ai-head]:!h-auto [&_.vds-ai-head]:!bg-transparent [&_.vds-ai-head]:!px-[var(--space-3)] [&_.vds-ai-head]:!py-[var(--space-2)] [&_.vds-ai-head]:border-b-0 [&_.vds-ai-head]:relative [&_.vds-ai-head]:after:absolute [&_.vds-ai-head]:after:inset-x-[var(--space-3)] [&_.vds-ai-head]:after:bottom-0 [&_.vds-ai-head]:after:h-[var(--border-width-1)] [&_.vds-ai-head]:after:bg-[var(--divider-menu)] [&_.vds-ai-head]:after:content-[''] [&_.vds-ai-composer-host]:!px-0 [&_[data-testid=composer-drop-zone]]:!border-0 ${!expanded ? '[&_.vds-ai-composer-host]:hidden' : ''}`}
        style={position ? { ...position, bottom: 'auto', right: 'auto' } : undefined}
        onPointerDown={(event) => {
          if (
            !options.free ||
            event.button !== 0 ||
            !(event.target as HTMLElement).closest('[data-composer-drag]')
          )
            return
          const target = event.currentTarget
          drag.current = {
            x: event.clientX,
            y: event.clientY,
            left: target.offsetLeft,
            top: target.offsetTop,
          }
          target.setPointerCapture(event.pointerId)
          event.preventDefault()
        }}
        onPointerMove={(event) => {
          const origin = drag.current
          if (origin)
            constrain({
              left: origin.left + event.clientX - origin.x,
              top: origin.top + event.clientY - origin.y,
            })
        }}
        onPointerUp={() => {
          drag.current = null
        }}
        onPointerCancel={() => {
          drag.current = null
        }}
        onLostPointerCapture={() => {
          drag.current = null
        }}
      >
        <AiPanel
          embedded
          compact
          inlineComposer
          renderTitle={(title) => (options.title || !expanded ? title : null)}
          titlePrefix={
            <IconButton
              data-composer-drag
              icon={<GripVertical />}
              label={t('composerPreview.drag')}
              disabled={!options.free}
              variant="ghostIcon"
              className="touch-none cursor-grab"
              onKeyDown={(event) => {
                if (!options.free || !event.key.startsWith('Arrow') || !panel.current) return
                event.preventDefault()
                constrain({
                  left:
                    panel.current.offsetLeft +
                    (event.key === 'ArrowRight'
                      ? KEYBOARD_STEP
                      : event.key === 'ArrowLeft'
                        ? -KEYBOARD_STEP
                        : 0),
                  top:
                    panel.current.offsetTop +
                    (event.key === 'ArrowDown'
                      ? KEYBOARD_STEP
                      : event.key === 'ArrowUp'
                        ? -KEYBOARD_STEP
                        : 0),
                })
              }}
            />
          }
          workspaceActions={() => (
            <IconButton
              label={t(expanded ? 'composerPreview.collapse' : 'composerPreview.expand')}
              icon={expanded ? <ChevronDown /> : <ChevronUp />}
              variant="ghostIcon"
              onClick={() => {
                setExpanded(!expanded)
                onExpandedChange?.(!expanded)
              }}
            />
          )}
        />
      </div>
    </div>
  )
}

export function ComposerSample({
  mode = 'wide',
  options = defaults(),
  catalog,
  attachments,
  onExpandedChange,
  onRunningChange,
}: Materials & {
  mode?: ComposerMode
  options?: Options
  onExpandedChange?: (value: boolean) => void
  onRunningChange?: (value: boolean) => void
}): ReactNode {
  return (
    <StoreProvider assistantSources={[]}>
      <SampleContent
        mode={mode}
        options={options}
        catalog={catalog}
        attachments={attachments}
        onExpandedChange={onExpandedChange}
        onRunningChange={onRunningChange}
      />
    </StoreProvider>
  )
}

export function ComposerScenes({
  catalog,
  attachments,
  reference,
}: Materials & { reference?: SceneReference }): ReactNode {
  const { t } = useTranslation('examples')
  const [mode, setMode] = useState<ComposerMode>('compact')
  const [options, setOptions] = useState(defaults)
  const [revision, setRevision] = useState(0)
  const patch = (value: Partial<Options>): void =>
    setOptions((current) => ({ ...current, ...value }))
  const changeRunning = useCallback(
    (running: boolean) => setOptions((current) => ({ ...current, running })),
    []
  )
  const reset = (): void => {
    setOptions(defaults())
    setRevision((value) => value + 1)
  }
  const contentControl = (
    <div className="flex items-center gap-[var(--space-2)]">
      <span className="text-[length:var(--font-body-lv2)] text-[var(--text-secondary)]">
        {t(CONTROL_LABELS.content.labelKey)}
      </span>
      <Select
        size="sm"
        value={options.content}
        onValueChange={(value) => patch({ content: value as Content })}
      >
        <SelectTrigger aria-label={t(CONTROL_LABELS.content.labelKey)}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {(['empty', 'text', 'attachment', 'reference', 'mixed'] as const).map((value) => (
            <SelectItem key={value} value={value}>
              {t(VALUE_LABELS[value].labelKey)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )

  const toggle = (
    key: 'disabled' | 'running' | 'disclaimer' | 'expanded' | 'title' | 'free' | 'quote'
  ): ReactNode => (
    <ExampleChoice
      label={t(CONTROL_LABELS[key].labelKey)}
      value={String(options[key])}
      options={[true, false].map((value) => ({
        value: String(value),
        label: t(TOGGLE_LABELS[key][value ? 'yes' : 'no']),
      }))}
      onChange={(value) => patch({ [key]: value === 'true' })}
    />
  )
  const title = t(MODE_LABELS[mode].labelKey)
  const inputVisible = mode !== 'bubble' && (mode !== 'floating' || options.expanded)
  const contentVisible = inputVisible && !options.disabled
  const activeToggles: (keyof typeof TOGGLE_LABELS)[] =
    mode === 'bubble'
      ? ['quote']
      : [
          ...(inputVisible ? ['disabled' as const] : []),
          ...(contentVisible ? ['running' as const] : []),
          ...(mode === 'floating'
            ? [
                'expanded' as const,
                ...(options.expanded ? ['title' as const] : []),
                'free' as const,
              ]
            : ['disclaimer' as const]),
        ]

  const usage = [
    title,
    t(MODE_DESCRIPTIONS[mode].labelKey),
    t('composerPreview.usage'),
    ...(contentVisible
      ? [t('composerPreview.selection', { content: t(VALUE_LABELS[options.content].labelKey) })]
      : []),
    ...activeToggles.map(
      (key) =>
        `${t(CONTROL_LABELS[key].labelKey)}: ${t(TOGGLE_LABELS[key][options[key] ? 'yes' : 'no'])}`
    ),
  ].join('\n')

  return (
    <ExampleCategories
      label={t('composerPreview.modeLabel')}
      value={mode}
      onChange={(value) => {
        setMode(value as ComposerMode)
        reset()
      }}
      options={MODES.map((value) => ({ value, label: t(MODE_LABELS[value].labelKey) }))}
    >
      <ExampleControls onReset={reset}>
        {contentVisible && contentControl}
        {activeToggles.map((key) => (
          <div key={key}>{toggle(key)}</div>
        ))}
      </ExampleControls>
      <ExampleGrid
        examples={[
          {
            id: `composer:${mode}`,
            title,
            description: t(MODE_DESCRIPTIONS[mode].labelKey),
            code: usage,
            fullWidth: true,
            reference: reference?.(() => [usage], usage),
            preview: (
              <ComposerSample
                key={`${mode}:${revision}`}
                mode={mode}
                options={options}
                catalog={catalog}
                attachments={attachments}
                onExpandedChange={(expanded) => patch({ expanded })}
                onRunningChange={changeRunning}
              />
            ),
          },
        ]}
      />
    </ExampleCategories>
  )
}
