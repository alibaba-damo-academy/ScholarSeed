import { flushSync } from 'react-dom'
import {
  PREFERENCE_LANGUAGES,
  SYSTEM_LANGUAGE_MODE,
  type PreferenceLanguageMode,
} from '../../../../preferences.ts'
import {
  toolFailure,
  waitForVisibleResult,
  type WorkbenchExecution,
  type WorkbenchTool,
  type WorkbenchToolContribution,
} from '../../contracts/operationtools.ts'

interface AutosaveState {
  confirmed: boolean
  visible: boolean
  saved?: boolean
}

const SETTINGS_TOOL_PAGES = ['prompts', 'files', 'general'] as const

// Canonical descriptions sent to the model as part of the tool definition.
const SETTINGS_TOOL_DESCRIPTIONS = {
  open_settings_page:
    'Open an allowlisted settings page. Use prompts for AI prompts, files for file settings, or general.',
  set_interface_language:
    'Set the interface language to zh (Chinese), en (English), or system. Wait for the user to handle any unsaved-document confirmation.',
  set_file_autosave: 'Set automatic saving for files in the current desktop preference profile.',
} as const
type SettingsToolPage = (typeof SETTINGS_TOOL_PAGES)[number]

interface SettingsToolsActions {
  setFileAutosave(enabled: boolean): Promise<AutosaveState>
  requestSettingsPage(page: SettingsToolPage, execution: WorkbenchExecution): Promise<boolean>
  setLanguage(
    mode: PreferenceLanguageMode
  ): Promise<
    'completed' | 'confirmation_required' | 'language_switch_in_progress' | 'preference_save_failed'
  >
}

export function settingsTools(actions: SettingsToolsActions): WorkbenchTool[] {
  return [
    {
      name: 'open_settings_page',
      description: SETTINGS_TOOL_DESCRIPTIONS.open_settings_page,
      capability: 'settings',
      scope: 'window',
      page: true,
      inputSchema: {
        type: 'object',
        properties: { page: { type: 'string', enum: SETTINGS_TOOL_PAGES } },
        required: ['page'],
        additionalProperties: false,
      },
      async execute({ page }, execution) {
        if (!(await actions.requestSettingsPage(page as SettingsToolPage, execution))) {
          return toolFailure('tool_unavailable')
        }
        return { status: 'completed', view: 'settings', page }
      },
    },
    {
      name: 'set_interface_language',
      description: SETTINGS_TOOL_DESCRIPTIONS.set_interface_language,
      capability: 'settings',
      scope: 'window',
      inputSchema: {
        type: 'object',
        properties: {
          mode: { type: 'string', enum: [...PREFERENCE_LANGUAGES, SYSTEM_LANGUAGE_MODE] },
        },
        required: ['mode'],
        additionalProperties: false,
      },
      async execute({ mode }) {
        const outcome = await actions.setLanguage(mode as PreferenceLanguageMode)
        if (outcome === 'confirmation_required') return { status: outcome, mode }
        if (outcome !== 'completed') return toolFailure(outcome)
        return { status: 'completed', mode }
      },
    },
    {
      name: 'set_file_autosave',
      description: SETTINGS_TOOL_DESCRIPTIONS.set_file_autosave,
      capability: 'settings',
      scope: 'window',
      defaultDiscovery: true,
      inputSchema: {
        type: 'object',
        properties: { enabled: { type: 'boolean' } },
        required: ['enabled'],
        additionalProperties: false,
      },
      async execute({ enabled }) {
        const desired = enabled === true
        const { confirmed, visible, saved } = await actions.setFileAutosave(desired)
        if (!confirmed) return { ...toolFailure('preference_save_failed'), visible, saved }
        if (visible !== desired || saved !== desired) {
          return { ...toolFailure('outcome_unconfirmed'), visible, saved }
        }
        return { status: 'completed', visible, saved }
      },
    },
  ]
}

export const settingsWorkbenchTools: WorkbenchToolContribution = ({
  actions,
  getSnapshot,
  presentedSettingsDocument,
}) =>
  settingsTools({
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
  })
