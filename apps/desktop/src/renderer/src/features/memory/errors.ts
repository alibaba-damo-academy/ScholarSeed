/** Keep the service's machine code and HTTP status without displaying raw response text. */
export class MemoryRequestError extends Error {
  constructor(
    readonly code: string,
    readonly status?: number
  ) {
    super(code)
  }

  static async fromResponse(response: Response): Promise<MemoryRequestError> {
    const body = await response.json().catch(() => null)
    const code = body?.error ?? body?.detail
    return new MemoryRequestError(
      typeof code === 'string' ? code : 'memory_request_failed',
      response.status
    )
  }
}

export class MemoryClearError extends Error {
  constructor(
    readonly results: {
      perception: PromiseSettledResult<void>
      conversation: PromiseSettledResult<void>
    }
  ) {
    super('memory_clear_failed')
  }
}

export async function settleMemoryClear(
  perception: Promise<unknown>,
  conversation: Promise<unknown>
): Promise<void> {
  const [perceptionResult, conversationResult] = await Promise.allSettled([
    perception.then(() => undefined),
    conversation.then(() => undefined),
  ])
  if (perceptionResult.status === 'rejected' || conversationResult.status === 'rejected') {
    throw new MemoryClearError({ perception: perceptionResult, conversation: conversationResult })
  }
}

export function clearFailureReason(error: unknown) {
  if (error instanceof MemoryRequestError) {
    switch (error.code) {
      case 'memory_library_busy':
      case 'memory_session_busy':
        return 'clearBusy'
      case 'memory_projection_invalid':
      case 'memory_document_invalid':
        return 'clearInvalidFile'
      case 'memory_file_changed':
        return 'clearFileChanged'
      case 'memory_file_too_large':
        return 'clearFileTooLarge'
      case 'memory_project_required':
      case 'memory_project_unavailable':
        return 'clearProjectUnavailable'
      case 'perception_document_scope_unavailable':
        return 'clearScopeUnavailable'
    }
    if (error.status === 401) return 'clearSignIn'
    if (error.status === 403) return 'clearPermission'
    if (error.status) return error.status
  }
  if (error instanceof Error && error.name === 'TimeoutError') return 'clearTimeout'
  if (error instanceof TypeError) return 'clearConnection'
  return 'clearUnknown'
}
