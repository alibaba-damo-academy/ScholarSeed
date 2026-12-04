import { flushSync } from 'react-dom'
import { FOLLOW_UP_MODES, getFollowUpPreference, type FollowUpMode } from '../../api'
import { effectiveSessionModelKey } from '../../catalog'
import { declaredEffortValues } from '../../reasoning'
import { refreshFollowUpPreference, saveFollowUpPreference } from '../../components/business/followup'
import { markAllAttentionRead, readAttentionSnapshot } from '../assistant/attention'
import { PREFERENCE_THEMES, type PreferenceTheme } from '../../../common/contracts/preferences.ts'
import { MAX_SELECTION_PROMPT_CHARS, type SelectionPromptAction } from '../../../common/contracts/prompts.ts'
import {
  toolFailure,
  waitForVisibleResult,
  type WorkbenchTool,
  type WorkbenchToolContribution,
} from '../../contracts/operationtools.ts'
import {
  FILE_VERSION_MAX_COUNT,
  FILE_VERSION_MAX_SIZE_MB,
  FILE_VERSION_MIN_COUNT,
  FILE_VERSION_MIN_SIZE_MB,
  fileVersionSizeKb,
  fileVersionSizeMbText,
  loadFileVersionSettings,
  saveFileVersionSettings,
} from '../resources/settings'
import { settingsTools } from './operations.ts'

const MODEL_LIST_PAGE_SIZE = 20
let fileVersionWritePending = false

const EDITABLE_AI_PROMPTS = ['explain', 'polish', 'figure', 'translate'] as const satisfies readonly SelectionPromptAction[]

export const settingsWorkbenchTools: WorkbenchToolContribution = ({
  actions,
  getSnapshot,
  presentedSettingsDocument,
  setMessageCenterOpen,
}): WorkbenchTool[] => [
  ...settingsTools({
    async setFileAutosave(enabled) {
      const confirmed = await flushSync(() => actions.setAutoSave(enabled))
      return {
        confirmed,
        visible: getSnapshot().autoSave,
        ...(confirmed ? { saved: enabled } : {}),
      }
    },
    async requestSettingsPage(page, execution) {
      flushSync(() => actions.openSettings(page))
      return (
        (await waitForVisibleResult(
          () => {
            const content = presentedSettingsDocument()?.querySelector<HTMLElement>(
              `[data-account-settings-page="${page}"]`
            )
            if (content?.getClientRects().length) return true
          },
          execution,
          () => getSnapshot().accountSettingsPage === page
        )) === true
      )
    },
    async setLanguage(mode) {
      return actions.setLang(mode, async () => {
        flushSync(() => actions.openSettings(null))
      })
    },
  }),
  {
    name: 'set_interface_theme',
    description: 'Set the interface theme to light, dark, or follow the operating system.',
    capability: 'settings',
    scope: 'window',
    page: true,
    inputSchema: {
      type: 'object',
      properties: { theme: { type: 'string', enum: PREFERENCE_THEMES } },
      required: ['theme'],
      additionalProperties: false,
    },
    async execute({ theme }, execution) {
      if (execution.check()) return toolFailure('context_changed')
      const saved = await flushSync(() => actions.setTheme(theme as PreferenceTheme))
      if (execution.check()) return toolFailure('context_changed')
      if (!saved) return toolFailure('preference_save_failed')
      if (getSnapshot().theme !== theme) return toolFailure('outcome_unconfirmed')
      return { status: 'completed', theme }
    },
  },
  {
    name: 'get_file_version_policy',
    description: 'Read the current file version limits and scan status without changing retention.',
    capability: 'settings',
    scope: 'window',
    page: true,
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async execute(_input, execution) {
      const instance = getSnapshot().serviceInstanceId
      if (!instance) return toolFailure('tool_unavailable')
      const policy = await loadFileVersionSettings()
      if (execution.check() || getSnapshot().serviceInstanceId !== instance) {
        return toolFailure('context_changed')
      }
      if (!policy) return toolFailure('file_version_policy_unavailable')
      return {
        status: 'completed',
        mode: policy.mode,
        max_versions_per_file: policy.max_versions_per_file,
        max_file_size_kb: policy.max_file_size_kb,
        displayed_file_size_mb: Number(fileVersionSizeMbText(policy.max_file_size_kb)),
        migration_required: policy.migration_required,
        scan_status: policy.scan_summary.status,
      }
    },
  },
  {
    name: 'set_file_version_limits',
    description: 'Set the version count and file size limits for future saves. Close the file settings form first.',
    capability: 'settings',
    scope: 'window',
    page: true,
    inputSchema: {
      type: 'object',
      properties: {
        max_versions_per_file: {
          type: 'integer',
          minimum: FILE_VERSION_MIN_COUNT,
          maximum: FILE_VERSION_MAX_COUNT,
        },
        max_file_size_mb: {
          type: 'integer',
          minimum: FILE_VERSION_MIN_SIZE_MB,
          maximum: FILE_VERSION_MAX_SIZE_MB,
        },
      },
      additionalProperties: false,
    },
    async execute({ max_versions_per_file, max_file_size_mb }, execution) {
      if (max_versions_per_file === undefined && max_file_size_mb === undefined) {
        return toolFailure('invalid_arguments')
      }
      const instance = getSnapshot().serviceInstanceId
      if (!instance) return toolFailure('tool_unavailable')
      if (getSnapshot().accountSettingsPage === 'files') return toolFailure('settings_form_open')
      if (fileVersionWritePending) return toolFailure('file_version_policy_write_pending')
      fileVersionWritePending = true
      try {
        const current = await loadFileVersionSettings()
        if (execution.check() || getSnapshot().serviceInstanceId !== instance) {
          return toolFailure('context_changed')
        }
        if (getSnapshot().accountSettingsPage === 'files') return toolFailure('settings_form_open')
        if (!current) return toolFailure('file_version_policy_unavailable')
        if (current.migration_required) return toolFailure('file_version_policy_migration_required')
        const limit = typeof max_versions_per_file === 'number'
          ? max_versions_per_file
          : current.max_versions_per_file
        const size = max_file_size_mb === undefined
          ? current.max_file_size_kb
          : fileVersionSizeKb(String(max_file_size_mb), current.max_file_size_kb)
        if (size === null) return toolFailure('invalid_arguments')
        const saved = await saveFileVersionSettings({
          mode: current.mode,
          max_versions_per_file: limit,
          max_file_size_kb: size,
          include_patterns: current.include_patterns,
          ignore_patterns: current.ignore_patterns,
        })
        if (execution.check() || getSnapshot().serviceInstanceId !== instance) {
          return toolFailure('context_changed')
        }
        if (!saved.ok) return toolFailure('file_version_policy_save_failed')
        if (saved.result.max_versions_per_file !== limit || saved.result.max_file_size_kb !== size) {
          return toolFailure('outcome_unconfirmed')
        }
        return { status: 'completed', max_versions_per_file: limit, max_file_size_kb: size }
      } finally {
        fileVersionWritePending = false
      }
    },
  },
  {
    name: 'set_file_format_on_save',
    description: 'Enable or disable formatting when supported files are saved in this desktop profile.',
    capability: 'settings',
    scope: 'window',
    page: true,
    inputSchema: {
      type: 'object',
      properties: { enabled: { type: 'boolean' } },
      required: ['enabled'],
      additionalProperties: false,
    },
    async execute({ enabled }, execution) {
      if (execution.check()) return toolFailure('context_changed')
      const desired = enabled === true
      const saved = await flushSync(() => actions.setFormatOnSave(desired))
      if (execution.check()) return toolFailure('context_changed')
      if (!saved) return toolFailure('preference_save_failed')
      if (getSnapshot().formatOnSave !== desired) return toolFailure('outcome_unconfirmed')
      return { status: 'completed', enabled: desired }
    },
  },
  {
    name: 'list_session_models',
    description:
      'List the current model menu choices, availability, selected model, and declared model capabilities without connection details.',
    capability: 'settings',
    scope: 'window',
    page: true,
    inputSchema: {
      type: 'object',
      properties: { offset: { type: 'integer', minimum: 0 } },
      additionalProperties: false,
    },
    async execute({ offset = 0 }, execution) {
      const state = getSnapshot()
      if (execution.check()) return toolFailure('context_changed')
      if (!state.serviceInstanceId || state.modelCatalogInstanceId !== state.serviceInstanceId) {
        return toolFailure('model_catalog_unavailable')
      }
      const { models } = state.catalog
      const activeKey = effectiveSessionModelKey(
        models,
        state.model,
        state.activeSession,
        state.threads,
        state.draftModelId
      )
      const selected = models.find((model) => model.key === activeKey && !model.disabled)
      const start = offset as number
      return {
        status: 'completed',
        selected: selected?.key ?? null,
        total: models.length,
        models: models.slice(start, start + MODEL_LIST_PAGE_SIZE).map((model) => ({
          id: model.key,
          label: model.label,
          available: !model.disabled,
          context_window: model.limits?.context ?? model.context_window ?? null,
          reasoning_efforts: declaredEffortValues(model),
        })),
      }
    },
  },
  {
    name: 'select_draft_model',
    description: 'Select a model for the current new-task draft and remember it as the desktop default.',
    capability: 'settings',
    scope: 'workspace',
    page: true,
    available: () => {
      const state = getSnapshot()
      return state.activeSession === null &&
        (state.mainView === 'home' || state.mainView === 'resource' || state.mainView === 'conversation')
    },
    inputSchema: {
      type: 'object',
      properties: { model_id: { type: 'string', minLength: 1 } },
      required: ['model_id'],
      additionalProperties: false,
    },
    async execute({ model_id }, execution) {
      if (execution.check()) return toolFailure('context_changed')
      const state = getSnapshot()
      const model = state.catalog.models.find((item) => item.key === model_id)
      if (
        !state.serviceInstanceId ||
        state.modelCatalogInstanceId !== state.serviceInstanceId ||
        !model ||
        model.disabled
      ) return toolFailure('model_unavailable')
      const applied = await actions.selectDraftModel(model.key)
      if (execution.check()) return toolFailure('context_changed')
      return applied
        ? { status: 'completed', model: model.key }
        : toolFailure('model_selection_unconfirmed')
    },
  },
  {
    name: 'open_message_center',
    description: 'Open the activity rail message center without changing task or reminder state.',
    capability: 'settings',
    scope: 'window',
    page: true,
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async execute(_input, execution) {
      if (!setMessageCenterOpen || !document.querySelector('[data-testid="activity-tasks"]')) {
        return toolFailure('tool_unavailable')
      }
      if (
        getSnapshot().feedbackOpen ||
        presentedSettingsDocument()?.querySelector('[data-account-settings-page]')
      ) return toolFailure('dialog_open')
      flushSync(() => setMessageCenterOpen(true))
      const shown = await waitForVisibleResult(() => {
        const center = document.querySelector('[data-testid="task-center"]')
        return center?.getClientRects().length ? true : undefined
      }, execution, () => Boolean(document.querySelector('[data-testid="activity-tasks"]')))
      return shown
        ? { status: 'completed', view: 'message_center' }
        : toolFailure(execution.check() ?? 'outcome_unconfirmed')
    },
  },
  {
    name: 'get_reminder_status',
    description: 'Read the unread reminder count and snapshot fence without exposing reminder contents.',
    capability: 'settings',
    scope: 'window',
    page: true,
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async execute(_input, execution) {
      const current = await readAttentionSnapshot()
      if (execution.check()) return toolFailure('context_changed')
      return {
        status: 'completed',
        epoch: current.epoch,
        revision: current.revision,
        unread: current.unread_count,
      }
    },
  },
  {
    name: 'mark_all_reminders_read',
    description:
      'Mark reminders as read across all projects only after the user requests it. Use the epoch and revision from get_reminder_status.',
    capability: 'settings',
    scope: 'window',
    page: true,
    inputSchema: {
      type: 'object',
      properties: {
        epoch: { type: 'string', minLength: 1 },
        revision: { type: 'integer', minimum: 0 },
      },
      required: ['epoch', 'revision'],
      additionalProperties: false,
    },
    async execute({ epoch, revision }, execution) {
      const current = await readAttentionSnapshot()
      if (execution.check()) return toolFailure('context_changed')
      if (current.epoch !== epoch || current.revision !== revision) {
        return toolFailure('reminder_snapshot_changed')
      }
      const saved = await markAllAttentionRead(current)
      if (execution.check()) return toolFailure('context_changed')
      if (
        saved.epoch !== current.epoch ||
        saved.items.some((item) => item.revision <= current.revision)
      ) {
        return toolFailure('outcome_unconfirmed')
      }
      return { status: 'completed', unread: saved.unread_count }
    },
  },
  {
    name: 'set_notification_sound',
    description: 'Enable or disable sound for ScholarSeed reminders in the current desktop profile.',
    capability: 'settings',
    scope: 'window',
    page: true,
    inputSchema: {
      type: 'object',
      properties: { enabled: { type: 'boolean' } },
      required: ['enabled'],
      additionalProperties: false,
    },
    async execute({ enabled }, execution) {
      if (execution.check()) return toolFailure('context_changed')
      const desired = enabled === true
      const saved = await flushSync(() => actions.setSoundAlerts(desired))
      if (execution.check()) return toolFailure('context_changed')
      if (!saved) return toolFailure('preference_save_failed')
      if (getSnapshot().soundAlerts !== desired) return toolFailure('outcome_unconfirmed')
      return { status: 'completed', enabled: desired }
    },
  },
  {
    name: 'set_follow_up_mode',
    description: 'Set how subsequent messages are handled during an active task: queue or steer.',
    capability: 'settings',
    scope: 'window',
    page: true,
    inputSchema: {
      type: 'object',
      properties: { mode: { type: 'string', enum: FOLLOW_UP_MODES } },
      required: ['mode'],
      additionalProperties: false,
    },
    async execute({ mode }, execution) {
      const instance = getSnapshot().serviceInstanceId
      if (!instance) return toolFailure('tool_unavailable')
      await refreshFollowUpPreference()
      if (execution.check() || getSnapshot().serviceInstanceId !== instance) {
        return toolFailure('context_changed')
      }
      if (!(await saveFollowUpPreference(mode as FollowUpMode))) {
        return toolFailure('preference_save_failed')
      }
      const saved = await getFollowUpPreference()
      if (execution.check() || getSnapshot().serviceInstanceId !== instance) {
        return toolFailure('context_changed')
      }
      if (!saved || saved.mode !== mode) return toolFailure('outcome_unconfirmed')
      return { status: 'completed', mode, revision: saved.revision }
    },
  },
  {
    name: 'set_selection_prompt',
    description: 'Save user-supplied prompt text for one selection action in AI Prompts or Translation settings.',
    capability: 'settings',
    scope: 'window',
    page: true,
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: EDITABLE_AI_PROMPTS },
        prompt: { type: 'string', minLength: 1, maxLength: MAX_SELECTION_PROMPT_CHARS },
      },
      required: ['action', 'prompt'],
      additionalProperties: false,
    },
    async execute({ action, prompt }) {
      const target = action as SelectionPromptAction
      if (!(prompt as string).trim()) return toolFailure('invalid_arguments')
      const editor = target === 'translate' ? 'translation' : 'prompts'
      if (getSnapshot().accountSettingsPage === editor) return toolFailure('prompt_editor_open')
      if (!(await actions.saveSelectionPrompt(target, prompt as string))) {
        return toolFailure('preference_save_failed')
      }
      return { status: 'completed', action: target }
    },
  },
]
