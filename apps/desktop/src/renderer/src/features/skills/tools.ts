import { flushSync } from 'react-dom'
import { getConnectors } from '../../api'
import {
  toolFailure,
  waitForVisibleResult,
  type WorkbenchExecution,
  type WorkbenchTool,
  type WorkbenchToolContribution,
} from '../../contracts/operationtools.ts'

const MAX_SKILL_NAME_LENGTH = 128
const CONNECTOR_LIST_PAGE_SIZE = 20

// Canonical descriptions sent to the model as part of the tool definition.
const SKILL_TOOL_DESCRIPTIONS = {
  open_skill_center: 'Open the Skill Center in ScholarSeed.',
  locate_skill:
    'Show an installed skill in the Skill Center and report whether it is enabled. Use the exact name from skill/list.',
} as const

interface SkillCenterActions {
  open(): Promise<boolean>
  locate(name: string, execution: WorkbenchExecution): Promise<boolean | undefined>
  setEnabled(name: string, enabled: boolean, execution: WorkbenchExecution): Promise<string | undefined>
}

export function skillCenterTools(actions: SkillCenterActions): WorkbenchTool[] {
  return [
    {
      name: 'open_skill_center',
      description: SKILL_TOOL_DESCRIPTIONS.open_skill_center,
      capability: 'skills',
      scope: 'workspace',
      page: true,
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      async execute() {
        if (!(await actions.open())) return toolFailure('tool_unavailable')
        return { status: 'completed', view: 'skills' }
      },
    },
    {
      name: 'locate_skill',
      description: SKILL_TOOL_DESCRIPTIONS.locate_skill,
      capability: 'skills',
      scope: 'workspace',
      page: true,
      inputSchema: {
        type: 'object',
        properties: { name: { type: 'string', minLength: 1, maxLength: MAX_SKILL_NAME_LENGTH } },
        required: ['name'],
        additionalProperties: false,
      },
      async execute({ name }, execution) {
        const enabled = await actions.locate(name as string, execution)
        if (enabled === undefined) return toolFailure('skill_unavailable')
        return { status: 'completed', view: 'skills', name, enabled }
      },
    },
    {
      name: 'set_skill_enabled',
      description: 'Enable or disable an exact installed Skill. Only change the state requested by the user.',
      capability: 'skills',
      scope: 'workspace',
      page: true,
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', minLength: 1, maxLength: MAX_SKILL_NAME_LENGTH },
          enabled: { type: 'boolean' },
        },
        required: ['name', 'enabled'],
        additionalProperties: false,
      },
      async execute({ name, enabled }, execution) {
        const error = await actions.setEnabled(name as string, enabled as boolean, execution)
        return error ? toolFailure(error) : { status: 'completed', view: 'skills', name, enabled }
      },
    },
  ]
}

interface SkillActivationActions {
  get(name: string): Promise<{ enabled: boolean; toggleable: boolean } | undefined>
  save(name: string, enabled: boolean): Promise<boolean>
}

export const skillsWorkbenchTools = (activation: SkillActivationActions): WorkbenchToolContribution => ({
  getSnapshot,
  actions,
  set,
}) => {
  const openSkillCenter = (name?: string, section?: 'connectors'): boolean => {
    flushSync(() => {
      actions.openWorkbenchView('skills', {
        preserveProject: true,
        returnProjectId: getSnapshot().homeSelectedProjectId ?? undefined,
      })
      set({ skillCenterTarget: { name, section } })
    })
    return getSnapshot().mainView === 'skills'
  }
  const observe = (name: string, execution: WorkbenchExecution, expected?: boolean) =>
    waitForVisibleResult(
      () => {
        const card = document.querySelector<HTMLElement>(
          `[data-testid="skill-center"] [data-testid="skill-card-${CSS.escape(name)}"]`
        )
        if (!card?.getClientRects().length) return
        const enabled = card.dataset.skillEnabled === 'true'
        if (expected !== undefined && enabled !== expected) return
        card.scrollIntoView({ block: 'nearest' })
        return enabled
      },
      execution,
      () => getSnapshot().mainView === 'skills' && getSnapshot().skillCenterTarget?.name === name
    )
  const skillTools = skillCenterTools({
    async open() {
      return openSkillCenter()
    },
    async locate(name, execution) {
      if (!openSkillCenter(name)) return undefined
      return observe(name, execution)
    },
    async setEnabled(name, enabled, execution) {
      if (!openSkillCenter(name)) return 'tool_unavailable'
      let skill: Awaited<ReturnType<SkillActivationActions['get']>>
      try {
        skill = await activation.get(name)
      } catch {
        return 'skill_catalog_unavailable'
      }
      const stale = execution.check()
      if (stale) return stale
      if (getSnapshot().mainView !== 'skills' || getSnapshot().skillCenterTarget?.name !== name) {
        return 'context_changed'
      }
      if (!skill?.toggleable) return 'skill_unavailable'
      if (skill.enabled !== enabled && !(await activation.save(name, enabled))) return 'skill_save_failed'
      return (await observe(name, execution, enabled)) === enabled ? undefined : 'outcome_unconfirmed'
    },
  })
  return [
    ...skillTools,
    {
      name: 'open_marketplace_skill',
      description: 'Open the details of an exact Skill slug from the current Marketplace list. This operation does not install the Skill.',
      capability: 'skills',
      scope: 'workspace',
      page: true,
      available: () => getSnapshot().mainView === 'skills',
      inputSchema: {
        type: 'object',
        properties: { slug: { type: 'string', minLength: 1, maxLength: MAX_SKILL_NAME_LENGTH } },
        required: ['slug'],
        additionalProperties: false,
      },
      async execute({ slug }, execution) {
        const key = CSS.escape(String(slug))
        const detail = document.querySelector<HTMLElement>('[data-testid="skill-detail"]')
        if (detail?.getClientRects().length) return toolFailure('skill_detail_open')
        const button = document.querySelector<HTMLButtonElement>(
          `[data-testid="skill-center"] [data-testid="marketplace-open-${key}"]`
        )
        if (!button?.getClientRects().length || button.disabled) {
          return toolFailure('marketplace_skill_not_listed')
        }
        if (execution.check()) return toolFailure('context_changed')
        button.click()
        const opened = await waitForVisibleResult(
          () => {
            const target = document.querySelector<HTMLElement>(
              `[data-testid="skill-detail"][data-marketplace-skill="${key}"]`
            )
            if (target?.getClientRects().length) return true
          },
          execution,
          () => getSnapshot().mainView === 'skills'
        )
        return opened
          ? { status: 'completed', view: 'skill_marketplace_detail', slug }
          : toolFailure(execution.check() ?? 'outcome_unconfirmed')
      },
    },
    {
      name: 'open_connector_center',
      description: 'Open the Connectors tab in Extensions. This tool only navigates.',
      capability: 'skills',
      scope: 'workspace',
      page: true,
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      async execute(_input, execution) {
        if (!openSkillCenter(undefined, 'connectors')) return toolFailure('tool_unavailable')
        const requested = getSnapshot().skillCenterTarget
        const visible = await waitForVisibleResult(
          () => document.querySelector('[data-testid="connectors-page"]')?.getClientRects().length
            ? true
            : undefined,
          execution,
          () => getSnapshot().mainView === 'skills' && getSnapshot().skillCenterTarget === requested
        )
        return visible
          ? { status: 'completed', view: 'connectors' }
          : toolFailure(execution.check() ?? 'outcome_unconfirmed')
      },
    },
    {
      name: 'list_connectors',
      description: 'List connector IDs, names, installation and authorization states, and tool counts in the Connectors tab.',
      capability: 'skills',
      scope: 'workspace',
      page: true,
      available: () => getSnapshot().mainView === 'skills',
      inputSchema: {
        type: 'object',
        properties: {
          installed_only: { type: 'boolean' },
          offset: { type: 'integer', minimum: 0 },
        },
        additionalProperties: false,
      },
      async execute({ installed_only = false, offset = 0 }, execution) {
        const current = () => getSnapshot().mainView === 'skills' &&
          Boolean(document.querySelector('[data-testid="connectors-page"]')?.getClientRects().length)
        if (!current() || execution.check()) return toolFailure('context_changed')
        try {
          const connectors = (await getConnectors()).filter(item => !installed_only || item.installed)
          if (!current() || execution.check()) return toolFailure('context_changed')
          const start = offset as number
          return {
            status: 'completed',
            total: connectors.length,
            connectors: connectors.slice(start, start + CONNECTOR_LIST_PAGE_SIZE)
              .map(({ id, name, installed, enabled, authorized, state, tools }) => ({
                id, name, installed, enabled, authorized, state, tool_count: tools?.length ?? null,
              })),
          }
        } catch {
          return toolFailure('connector_catalog_unavailable')
        }
      },
    },
  ]
}
