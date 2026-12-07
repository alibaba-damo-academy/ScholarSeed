import { writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import type { RuntimePaths } from './runtime'

const MODEL = 'workbench-fixture'
const PROFILE = 'personal-workbench-fixture'

interface ModelInput {
  tools?: { function?: { name?: string } }[]
  messages?: { role: string; content?: unknown }[]
}

export interface WorkbenchModelStep {
  args: { capability: string; operation: string; request: Record<string, unknown> }
  expectedResult: string
  userPrompt?: string
  beforeCall?: () => Promise<void>
}

// Script provider output while the product shell runs the real Bridge CLI.
export async function startWorkbenchModel(
  runtime: RuntimePaths,
  steps: WorkbenchModelStep[]
): Promise<{ close: () => Promise<void>; results: string[]; failures: string[] }> {
  let calls = 0
  let awaitingResult: WorkbenchModelStep | undefined
  const results: string[] = []
  const failures: string[] = []
  const server = createServer(async (request, response) => {
    try {
      if (request.url?.endsWith('/models')) {
        response.setHeader('content-type', 'application/json')
        response.end(JSON.stringify({ data: [{ id: MODEL }] }))
        return
      }
      if (!request.url?.endsWith('/chat/completions')) {
        response.writeHead(404).end()
        return
      }
      const chunks: Buffer[] = []
      for await (const chunk of request) chunks.push(Buffer.from(chunk))
      const payload: ModelInput = JSON.parse(Buffer.concat(chunks).toString())
      const tool = payload.tools?.find(({ function: descriptor }) =>
        descriptor?.name === 'exec_command'
      )?.function?.name
      let delta: Record<string, unknown>
      let finish = 'stop'
      if (awaitingResult && payload.messages?.at(-1)?.role === 'tool') {
        const reply = JSON.stringify(payload.messages.at(-1)?.content)
        results.push(reply)
        if (!reply.includes(awaitingResult.expectedResult))
          failures.push('The product returned an unexpected workbench result')
        awaitingResult = undefined
        delta = { content: '工作台操作已处理。' }
      } else if (tool && !awaitingResult && calls < steps.length && (
        !steps[calls].userPrompt || payload.messages?.some(message =>
          message.role === 'user' && JSON.stringify(message.content).includes(steps[calls].userPrompt!)
        )
      )) {
        const step = steps[calls++]
        await step.beforeCall?.()
        awaitingResult = step
        const { capability, operation, request: input } = step.args
        const json = JSON.stringify(input).replaceAll("'", process.platform === 'win32' ? "''" : "'\"'\"'")
        const cmd = `scholarseed-cli ${capability} ${operation} --json '${json}'`
        finish = 'tool_calls'
        delta = {
          tool_calls: [
            {
              index: 0,
              id: `workbench-call-${calls}`,
              type: 'function',
              function: { name: tool, arguments: JSON.stringify({ cmd }) },
            },
          ],
        }
      } else {
        delta = { content: '工作台操作验证。' }
      }
      const chunk = (value: Record<string, unknown>, reason: string | null) =>
        `data: ${JSON.stringify({
          id: `workbench-fixture-${calls}`,
          object: 'chat.completion.chunk',
          model: MODEL,
          choices: [{ index: 0, delta: value, finish_reason: reason }],
        })}\n\n`
      response.setHeader('content-type', 'text/event-stream')
      response.end(
        chunk({ role: 'assistant', ...delta }, null) + chunk({}, finish) + 'data: [DONE]\n\n'
      )
    } catch {
      failures.push('The loopback provider could not produce a response')
      response.writeHead(500).end()
    }
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Loopback provider did not bind')
  writeFileSync(
    join(runtime.home, 'config.json'),
    JSON.stringify({
      selected_model_key: `${PROFILE}:${MODEL}`,
    })
  )
  writeFileSync(
    join(runtime.home, 'model_profiles.json'),
    JSON.stringify({
      active_profile_id: PROFILE,
      profiles: {
        [PROFILE]: {
          id: PROFILE,
          owner_id: 'local',
          enabled: true,
          preview_name: 'Workbench fixture',
          provider: 'openai',
          wire_api: 'chat_completions',
          base_url: `http://127.0.0.1:${address.port}/v1`,
          api_key: 'isolated-loopback',
          headers: {},
          model_name: MODEL,
          selected_models: [{ id: MODEL }],
        },
      },
    }),
    { mode: 0o600 }
  )
  return {
    results,
    failures,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve()))
      ),
  }
}
