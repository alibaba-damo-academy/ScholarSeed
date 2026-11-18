import { flushSync } from 'react-dom'
import type { Actions } from '../store'
import type { PageTool } from './webmcp'

export function workbenchPageTools(
  actions: Pick<Actions, 'openWorkbenchView' | 'openSettings'>
): PageTool[] {
  return [
    {
      name: 'open_literature',
      description: 'Open the literature view in the ScholarSeed workbench.',
      inputSchema: { type: 'object', properties: {} },
      execute: () => {
        flushSync(() => actions.openWorkbenchView('literature'))
        return { content: [{ type: 'text', text: 'Opened the literature view.' }] }
      },
    },
    {
      name: 'open_prompt_settings',
      description: 'Open the AI prompts page in ScholarSeed settings without editing any prompts.',
      inputSchema: { type: 'object', properties: {} },
      execute: () => {
        flushSync(() => actions.openSettings('prompts'))
        return { content: [{ type: 'text', text: 'Requested the AI prompts settings page.' }] }
      },
    },
  ]
}
