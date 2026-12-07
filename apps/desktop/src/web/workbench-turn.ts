import type { WorkbenchTurn } from '../common/contracts/workbenchtools'

export type WorkbenchTurnBinding = (turn: WorkbenchTurn) => Promise<void>

let capture: (() => WorkbenchTurnBinding) | undefined

export function registerWorkbenchTurnCapture(readBinding: NonNullable<typeof capture>): () => void {
  capture = readBinding
  return () => {
    if (capture === readBinding) capture = undefined
  }
}

export function captureWorkbenchTurn(): WorkbenchTurnBinding | undefined {
  return capture?.()
}

export async function bindWorkbenchTurn(
  turn: WorkbenchTurn,
  binding: WorkbenchTurnBinding | undefined
): Promise<void> {
  try {
    await binding?.(turn)
  } catch {
    // The conversation can still run when no Desktop callback is available.
  }
}
