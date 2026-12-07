import type { WorkbenchToolResult } from '../../../common/contracts/workbenchtools.ts'

import type { CitationResolution } from '../../contracts/citations'
import {
  toolFailure,
  type WorkbenchExecution,
  type WorkbenchTool,
  type WorkbenchToolContribution,
} from '../../contracts/operationtools'
import { activeThread } from '../../store'
import { documentWorkspaces } from '../workbench/workspace'
import { sha256Text } from './anchors'
import { citationSources, queryLiteratureCandidates, resolveCitation, turnCitationSources } from './api'

const TOOL_LITERATURE_RESULT_LIMIT = 20
const QUESTION_LENGTH_LIMIT = 4000
const QUESTION_REFERENCE_LIMIT = 20
const citationIdentity = { type: 'string', minLength: 1, maxLength: 512 } as const

function locatedPage(source: CitationResolution): number | undefined {
  return source.can_open_pdf && source.state === 'exact'
    ? source.matches[0]?.pages[0]?.page
    : undefined
}

export const assistantTools: WorkbenchToolContribution = ({
  getSnapshot, actions, submitDraftQuestion,
}): WorkbenchTool[] => {
  function activeAnswer() {
    const state = getSnapshot()
    const thread = activeThread(state)
    if (!thread.sessionId || thread.running || thread.resumeState === 'pending') return
    const answer = thread.conversation.findLast((item) => item.kind === 'agent' && item.text.trim())
    if (!answer?.turnId) return
    return { sessionId: thread.sessionId, turnId: answer.turnId, answer }
  }

  async function withAnswer(
    execution: WorkbenchExecution,
    operation: (
      sessionId: string,
      answerId: string,
      revision: string,
      check: () => string | undefined
    ) => Promise<WorkbenchToolResult>
  ) {
    const current = activeAnswer()
    if (!current) return toolFailure('citation_answer_unavailable')
    const check = () => {
      const live = activeAnswer()
      return execution.check() ??
        (live?.answer !== current.answer || live?.sessionId !== current.sessionId
          ? 'context_changed'
          : undefined)
    }
    try {
      const answer = await turnCitationSources(current.sessionId, current.turnId)
      const revision = await sha256Text(answer.markdown)
      const error = check()
      return error
        ? toolFailure(error)
        : await operation(current.sessionId, answer.answer_id, revision, check)
    } catch (error) {
      console.warn('Unable to complete citation navigation', error)
      return toolFailure(check() ?? 'citation_sources_unavailable')
    }
  }

  return [
    {
      name: 'find_project_question_sources',
      description: 'Find project literature by title or keyword for a question in the current project.',
      capability: 'literature',
      scope: 'project',
      page: true,
      inputSchema: {
        type: 'object',
        properties: { query: citationIdentity },
        required: ['query'],
        additionalProperties: false,
      },
      async execute({ query }, execution) {
        const term = String(query).trim()
        if (!term) return toolFailure('invalid_arguments')
        const candidates = await queryLiteratureCandidates(execution.context.projectId, term)
        if (!candidates) return toolFailure('literature_search_failed')
        return {
          status: 'completed',
          projectId: execution.context.projectId,
          sources: candidates.slice(0, TOOL_LITERATURE_RESULT_LIMIT).map((source) => ({
            id: source.source_id,
            title: source.label,
          })),
          hasMore: candidates.length > TOOL_LITERATURE_RESULT_LIMIT,
        }
      },
    },
    {
      name: 'attach_project_question_source',
      description: 'Attach one project literature source from find_project_question_sources to the current conversation draft.',
      capability: 'literature',
      scope: 'project',
      page: true,
      inputSchema: {
        type: 'object',
        properties: { query: citationIdentity, source_id: citationIdentity },
        required: ['query', 'source_id'],
        additionalProperties: false,
      },
      async execute({ query, source_id }, execution) {
        const term = String(query).trim()
        if (!term) return toolFailure('invalid_arguments')
        const target = actions.captureContextTarget()
        if (target.projectId !== execution.context.projectId) return toolFailure('context_changed')
        const candidates = await queryLiteratureCandidates(execution.context.projectId, term)
        const error = execution.check()
        if (error) return toolFailure(error)
        if (!candidates) return toolFailure('literature_search_failed')
        const source = candidates.find((candidate) => candidate.source_id === source_id)
        if (!source) return toolFailure('literature_source_unavailable')
        const result = await actions.addContext(source, target)
        if (!result.accepted_ref_ids.length) {
          return toolFailure(result.rejected[0]?.code ?? 'context_save_failed')
        }
        return {
          status: 'completed',
          projectId: target.projectId,
          sourceId: source.source_id,
          title: source.label,
          referenceIds: result.accepted_ref_ids,
        }
      },
    },
    {
      name: 'submit_project_question',
      description: 'Send one question in an empty new-task composer with the exact literature references already attached.',
      capability: 'literature',
      scope: 'project',
      page: true,
      inputSchema: {
        type: 'object',
        properties: {
          question: { type: 'string', minLength: 1, maxLength: QUESTION_LENGTH_LIMIT },
          reference_ids: {
            type: 'array',
            items: citationIdentity,
            minItems: 1,
            maxItems: QUESTION_REFERENCE_LIMIT,
            uniqueItems: true,
          },
        },
        required: ['question', 'reference_ids'],
        additionalProperties: false,
      },
      async execute({ question, reference_ids }, execution) {
        const message = String(question).trim()
        if (!message) return toolFailure('invalid_arguments')
        const target = actions.captureContextTarget()
        if (target.projectId !== execution.context.projectId || target.sessionId !== null) {
          return toolFailure('context_changed')
        }
        const accepted = await submitDraftQuestion?.({
          target,
          message,
          referenceIds: reference_ids as string[],
        })
        return accepted
          ? { status: 'completed', projectId: target.projectId, submitted: true }
          : toolFailure('question_not_accepted')
      },
    },
    {
      name: 'list_answer_citations',
      description: 'List exact PDF citations in the latest answer of the active conversation.',
      capability: 'pdf',
      scope: 'workspace',
      page: true,
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      execute: (_input, execution) =>
        withAnswer(execution, async (sessionId, answerId, revision, check) => {
          const { sources } = await citationSources(sessionId, answerId, revision)
          const error = check()
          if (error) return toolFailure(error)
          const citations = sources.flatMap((source) => {
            const page = locatedPage(source)
            if (page === undefined) return []
            return [{ handle: source.handle, title: source.title, page }]
          })
          return { status: 'completed', sessionId, answerId, revision, citations }
        }),
    },
    {
      name: 'open_answer_citation',
      description:
        'Open an exact PDF citation from list_answer_citations for the active conversation and answer revision.',
      capability: 'pdf',
      scope: 'workspace',
      page: true,
      inputSchema: {
        type: 'object',
        properties: {
          session_id: citationIdentity,
          answer_id: citationIdentity,
          answer_revision: citationIdentity,
          handle: citationIdentity,
        },
        required: ['session_id', 'answer_id', 'answer_revision', 'handle'],
        additionalProperties: false,
      },
      execute: (input, execution) =>
        withAnswer(execution, async (sessionId, answerId, revision, check) => {
          if (
            input.session_id !== sessionId ||
            input.answer_id !== answerId ||
            input.answer_revision !== revision
          ) {
            return toolFailure('context_changed')
          }
          const source = await resolveCitation(
            sessionId, answerId, revision, 0, 0, String(input.handle)
          )
          const error = check()
          if (error) return toolFailure(error)
          const page = locatedPage(source)
          if (page === undefined || source.handle !== input.handle) {
            return toolFailure('citation_location_unavailable')
          }
          const workspace = documentWorkspaces.forProject(execution.context.projectId)
          const tabId = await workspace.revealCitation(source, source.matches[0])
          const after = check()
          if (after) return toolFailure(after)
          actions.activateTab(tabId, { returnToExpandedAssistantOnClose: true })
          return { status: 'completed', sessionId, answerId, handle: source.handle, tabId, page }
        }),
    },
  ]
}
