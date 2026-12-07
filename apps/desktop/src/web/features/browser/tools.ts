import { flushSync } from 'react-dom'
import {
  toolFailure,
  waitForVisibleResult,
  type WorkbenchTool,
  type WorkbenchToolContribution,
} from '../../contracts/operationtools'

export const browserWorkbenchTools: WorkbenchToolContribution = ({
  actions,
  getSnapshot,
  presentedSettingsDocument,
}): WorkbenchTool[] => [
  {
    name: 'open_browser_workspace',
    description: 'Open the built-in browser workspace without navigating to an address.',
    capability: 'browser',
    scope: 'window',
    page: true,
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async execute(_input, execution) {
      const before = getSnapshot()
      flushSync(() => actions.openWorkbenchView('browser', { preserveProject: true }))
      const requested = getSnapshot()
      const isRequestedBrowserActive = () => {
        const current = getSnapshot()
        return (
          requested.activeTab !== before.activeTab &&
          current.activeTab === requested.activeTab &&
          current.homeSelectedProjectId === before.homeSelectedProjectId &&
          current.tabs.some((tab) => tab.id === current.activeTab && tab.kind === 'browser')
        )
      }
      const visible = await waitForVisibleResult(
        () => document.querySelector('[data-testid="browser-workspace"]')?.getClientRects().length
          ? true
          : undefined,
        execution,
        isRequestedBrowserActive
      )
      return visible
        ? { status: 'completed', view: 'browser' }
        : toolFailure(execution.check() ?? 'outcome_unconfirmed')
    },
  },
  {
    name: 'get_browser_download_preferences',
    description: 'Read download availability, confirmation preference, and whether the default directory is in use.',
    capability: 'browser',
    scope: 'window',
    page: true,
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async execute(_input, execution) {
      const reply = await window.scholarseed.browser.downloads({ kind: 'read' })
      if (execution.check()) return toolFailure('context_changed')
      if (!reply.ok) return toolFailure(reply.error)
      const settings = reply.settings
      return {
        status: 'completed',
        defaultDirectory: settings.isDefault,
        directoryAvailable: settings.directoryAvailable,
        automaticAvailable: settings.automaticAvailable,
        askEveryTime: settings.askEveryTime,
      }
    },
  },
  {
    name: 'set_browser_download_confirmation',
    description: 'Set whether the browser asks where to save each download. Close browser settings before changing it.',
    capability: 'browser',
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
      if (getSnapshot().accountSettingsPage === 'browser') return toolFailure('settings_form_open')
      const desired = enabled === true
      const current = await window.scholarseed.browser.downloads({ kind: 'read' })
      if (execution.check()) return toolFailure('context_changed')
      if (getSnapshot().accountSettingsPage === 'browser') return toolFailure('settings_form_open')
      if (!current.ok) return toolFailure(current.error)
      if (!current.settings.automaticAvailable) return toolFailure('download_preference_unavailable')
      const reply = await window.scholarseed.browser.downloads({
        kind: 'set-ask-every-time',
        enabled: desired,
      })
      if (execution.check()) return toolFailure('context_changed')
      if (!reply.ok) return toolFailure(reply.error)
      if (reply.settings.askEveryTime !== desired) return toolFailure('outcome_unconfirmed')
      return { status: 'completed', askEveryTime: desired }
    },
  },
  {
    name: 'open_browser_history',
    description: 'Open the browser history panel without returning history entries.',
    capability: 'browser',
    scope: 'window',
    page: true,
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async execute(_input, execution) {
      flushSync(() => actions.openSettings('browser', 'history'))
      const visible = await waitForVisibleResult(
        () => presentedSettingsDocument()
          ?.querySelector('[data-testid="account-settings-browser-history"]')?.getClientRects().length
          ? true
          : undefined,
        execution,
        () => getSnapshot().accountSettingsPage === 'browser'
          && getSnapshot().browserSettingsSection === 'history'
      )
      return visible
        ? { status: 'completed', view: 'browser_history' }
        : toolFailure(execution.check() ?? 'outcome_unconfirmed')
    },
  },
]
