import { toolFailure, type WorkbenchToolContribution } from '../../contracts/operationtools'

export const memoryWorkbenchTools: WorkbenchToolContribution = ({ getMemoryPreferences }) => [
  {
    name: 'read_memory_preferences',
    description: 'Read the current account memory switches for capture, global memory, and project memory.',
    capability: 'settings',
    scope: 'window',
    page: true,
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async execute() {
      const preferences = getMemoryPreferences?.()
      if (!preferences?.authenticated) return toolFailure('memory_preferences_unavailable')
      if (preferences.busy) return toolFailure('memory_preferences_pending')
      if (preferences.error || typeof preferences.captureEnabled !== 'boolean') {
        return toolFailure('memory_preferences_unavailable')
      }
      return {
        status: 'completed',
        captureEnabled: preferences.captureEnabled,
        globalEnabled: preferences.enabled.global,
        projectEnabled: preferences.enabled.project,
      }
    },
  },
]
