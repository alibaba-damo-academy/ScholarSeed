import { flushSync } from 'react-dom'
import {
  toolFailure,
  waitForVisibleResult,
  type WorkbenchExecution,
  type WorkbenchTool,
  type WorkbenchToolContribution,
} from '../../../contracts/operationtools.ts'

interface PdfWorkbenchControl {
  pageCount: number
  page: number
  navigate(page: number): void
  isPageVisible(page: number): boolean
}

const controls = new Map<string, PdfWorkbenchControl>()

// Canonical descriptions sent to the model as part of the tool definition.
const PDF_TOOL_DESCRIPTIONS = {
  go_to_pdf_page: 'Jump to a one-based page in the active PDF.',
} as const

export function registerPdfWorkbenchControl(
  tabId: string,
  control: PdfWorkbenchControl
): () => void {
  controls.set(tabId, control)
  return () => {
    if (controls.get(tabId) === control) controls.delete(tabId)
  }
}

export function pdfWorkbenchControl(tabId: string): PdfWorkbenchControl | undefined {
  return controls.get(tabId)
}

export function pdfTools(
  goToPage: (page: number, execution: WorkbenchExecution) => Promise<string | undefined>
): WorkbenchTool[] {
  return [
    {
      name: 'go_to_pdf_page',
      description: PDF_TOOL_DESCRIPTIONS.go_to_pdf_page,
      capability: 'pdf',
      scope: 'document',
      page: true,
      available: (context) => context.pdf === true,
      inputSchema: {
        type: 'object',
        properties: { page: { type: 'integer', minimum: 1 } },
        required: ['page'],
        additionalProperties: false,
      },
      async execute({ page }, execution) {
        const error = await goToPage(page as number, execution)
        if (error) return toolFailure(error)
        return { status: 'completed', view: 'pdf', page }
      },
    },
  ]
}

export async function navigateWorkbenchPdf(
  tabId: string,
  page: number | undefined,
  execution: WorkbenchExecution,
  activeTab: () => string
): Promise<string | undefined> {
  const isActive = () => activeTab() === tabId
  const control = await waitForVisibleResult(() => pdfWorkbenchControl(tabId), execution, isActive)
  if (!control) return 'outcome_unconfirmed'
  const target = page ?? control.page
  if (target > control.pageCount) return 'page_out_of_range'
  const stale = execution.check()
  if (stale) return stale
  if (!isActive()) return 'context_changed'
  if (page !== undefined) flushSync(() => control.navigate(target))
  const visible = await waitForVisibleResult(
    () => {
      const active = pdfWorkbenchControl(tabId)
      if (active?.page === target && active.isPageVisible(target)) return true
    },
    execution,
    isActive
  )
  if (!visible) return isActive() ? 'outcome_unconfirmed' : 'context_changed'
}

export const pdfWorkbenchTools: WorkbenchToolContribution = ({ getSnapshot }) =>
  pdfTools(async (page, execution) => {
    const tabId = execution.context.documentId
    if (!tabId) return 'document_required'
    return navigateWorkbenchPdf(tabId, page, execution, () => getSnapshot().activeTab)
  })
