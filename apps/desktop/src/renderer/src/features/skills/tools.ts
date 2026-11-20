import { flushSync } from 'react-dom'
import {
  toolFailure,
  waitForVisibleResult,
  type WorkbenchExecution,
  type WorkbenchTool,
  type WorkbenchToolContribution,
} from '../../contracts/operationtools.ts'

const MAX_SKILL_NAME_LENGTH = 128

// Canonical descriptions sent to the model as part of the tool definition.
const SKILL_TOOL_DESCRIPTIONS = {
  open_skill_center: 'Open the Skill Center in ScholarSeed.',
  locate_skill:
    'Show an installed skill in the Skill Center and report whether it is enabled. Use the exact name from skill/list.',
} as const

interface SkillCenterActions {
  open(): Promise<boolean>
  locate(name: string, execution: WorkbenchExecution): Promise<boolean | undefined>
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
  ]
}

export const skillsWorkbenchTools: WorkbenchToolContribution = ({ getSnapshot, actions, set }) => {
  const openSkillCenter = (name?: string): boolean => {
    flushSync(() => {
      actions.openWorkbenchView('skills', {
        preserveProject: true,
        returnProjectId: getSnapshot().homeSelectedProjectId ?? undefined,
      })
      set({ skillCenterTarget: { name } })
    })
    return getSnapshot().mainView === 'skills'
  }
  return skillCenterTools({
    async open() {
      return openSkillCenter()
    },
    async locate(name, execution) {
      if (!openSkillCenter(name)) return undefined
      return waitForVisibleResult(
        () => {
          const card = document.querySelector<HTMLElement>(
            `[data-testid="skill-center"] [data-testid="skill-card-${CSS.escape(name)}"]`
          )
          if (card?.getClientRects().length) {
            card.scrollIntoView({ block: 'nearest' })
            return card.dataset.skillEnabled === 'true'
          }
        },
        execution,
        () => getSnapshot().mainView === 'skills' && getSnapshot().skillCenterTarget?.name === name
      )
    },
  })
}
