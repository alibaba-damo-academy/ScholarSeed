import type { i18n, ParseKeys } from 'i18next'
import { RECONFIGURATION_ERRORS } from '../app/reconfiguration.ts'
import { ASSISTANT_CONTEXT_REVISION_CONFLICT } from './assistant.ts'

export const SESSION_OPEN_UNKNOWN = 'runtime_session_open_unknown'
export const RUNTIME_PERMISSION_MODE_UNSUPPORTED = 'runtime_permission_mode_unsupported'
const INTERRUPT_FAILURE_CODE = 'harness_interrupt_failed'
const PREVIOUS_TURN_ACTIVITY_UNAVAILABLE = 'previous_turn_activity_unavailable'
const RUNTIME_PREPARATION_BUSY_KEY = 'runtimePreparation.busy'

const TURN_ADMISSION_MESSAGE_KEYS = {
  [RUNTIME_PERMISSION_MODE_UNSUPPORTED]: 'composer.permissionModeUnsupported',
  [ASSISTANT_CONTEXT_REVISION_CONFLICT]: 'composer.contextChanged',
  previous_turn_pending_hil: 'composer.previousTurnPendingHil',
  previous_turn_background_active: 'composer.previousTurnBackgroundActive',
  [PREVIOUS_TURN_ACTIVITY_UNAVAILABLE]: 'composer.previousTurnActivityUnavailable',
  previous_turn_settling: 'composer.previousTurnSettling',
  turn_outcome_unconfirmed: 'composer.turnOutcomeUnconfirmed',
} as const satisfies Record<string, ParseKeys<'components'>>

export function turnAdmissionMessageKey(code: unknown) {
  return typeof code === 'string' &&
    Object.prototype.hasOwnProperty.call(TURN_ADMISSION_MESSAGE_KEYS, code)
    ? TURN_ADMISSION_MESSAGE_KEYS[code as keyof typeof TURN_ADMISSION_MESSAGE_KEYS]
    : undefined
}

export function runtimePreparationMessageKey(code: unknown) {
  if (code === RECONFIGURATION_ERRORS.sandboxSetupFailed) return 'composer.sandboxSetupFailed'
  return code === RECONFIGURATION_ERRORS.hostBusy
    ? RUNTIME_PREPARATION_BUSY_KEY
    : 'runtimePreparation.failed'
}

const FEEDBACK_KEYS = {
  conversation: {
    'models.connectionAuthorizationFailed': 'none',
    'sandbox.policyRejected': 'none',
    'authorization.renewed': 'none',
    'clarification.useCard': 'none',
    'clarification.editingFailed': 'none',
    'queue.sessionOpenUnknown': 'none',
    'request.historyUnavailable': 'none',
    'request.timeout': 'none',
    'request.unavailable': 'none',
    'request.invalidRecovery': 'none',
    'request.stopStateUnconfirmed': 'none',
    'request.failed': 'none',
    'request.authentication': 'none',
    'request.httpFailure': 'status',
    'request.diagnostic': 'detail',
    'request.resourceReviewRequired': 'none',
    'continuation.modelUnavailable': 'none',
    'models.deferred': 'none',
    'models.effortReset': 'none',
    'models.nextTurn': 'none',
    'retry.continueUnconfirmed': 'none',
    'retry.continueUnknown': 'none',
    'retry.attachmentsGone': 'none',
    'retry.contextNotReady': 'none',
    'retry.regenerateUnknown': 'none',
  } satisfies Partial<Record<ParseKeys<'conversation'>, 'none' | 'status' | 'detail'>>,
  components: {
    'followUp.failed': 'none',
    [RUNTIME_PREPARATION_BUSY_KEY]: 'none',
    'runtimePreparation.retryBusy': 'none',
    'runtimePreparation.failed': 'none',
    'runtimePreparation.unknown': 'none',
    'composer.sandboxSetupFailed': 'none',
    'runtimeSwitch.restartRequired': 'none',
    'runtimeSwitch.unsupported': 'none',
    'stream.stopped': 'none',
    'stream.interrupted': 'none',
    'stream.runtimeInterrupted': 'none',
    'stream.automaticRecovery': 'none',
    'stream.automaticRecoveryCancelled': 'none',
    'composer.askPermission': 'none',
    'composer.autoPermission': 'none',
    'composer.fullPermission': 'none',
    'composer.modeSelected': 'mode',
    'composer.permissionModeUnsupported': 'none',
    'composer.terminating': 'none',
    'composer.stopFailed': 'error',
    'composer.unknownError': 'none',
    'composer.adjustFailed': 'error',
    'composer.attachmentSession': 'none',
    'composer.backendUnavailable': 'none',
    'composer.checkFailed': 'none',
    'composer.confirmContinueFailed': 'none',
    'composer.confirmStateChanged': 'none',
    'composer.contextFailed': 'none',
    'composer.contextNotReady': 'none',
    'composer.contextChanged': 'none',
    'composer.contextNotSaved': 'none',
    'composer.contextUnavailable': 'name',
    'composer.createFailed': 'none',
    'composer.filesFailed': 'none',
    'composer.messageFailed': 'none',
    'composer.notSubmitted': 'none',
    'composer.previousTurnPendingHil': 'none',
    'composer.previousTurnBackgroundActive': 'none',
    'composer.previousTurnActivityUnavailable': 'none',
    'composer.previousTurnSettling': 'none',
    'composer.turnOutcomeUnconfirmed': 'none',
    'composer.partialFilesFailed': 'none',
    'composer.pendingFailed': 'error',
    'composer.queueCheckUnknown': 'none',
    'composer.queueFailed': 'none',
    'composer.queueRefreshFailed': 'none',
    'composer.queueUnknown': 'none',
    'composer.resendFailed': 'none',
    'composer.runtimeNotReady': 'none',
    'composer.runtimePreflight': 'none',
    'composer.runtimeUnavailable': 'none',
    'composer.selectionContextChanged': 'name',
    'composer.selectionSnapshotRequired': 'name',
    'composer.sessionUnavailable': 'none',
    'composer.skillDependencies': 'name',
    'composer.skillDisabled': 'name',
    'composer.skillFailed': 'none',
    'composer.skillMissing': 'name',
    'composer.skillPath': 'name',
    'composer.sourceContextChanged': 'name',
    'composer.sourceContextMissing': 'name',
    'composer.stateChanged': 'none',
    'composer.steerFailed': 'none',
    'composer.submissionRecovered': 'none',
    'composer.terminated': 'none',
    'composer.withdrawFailed': 'none',
    'composer.withdrawStateChanged': 'none',
    'composer.withdrawMissing': 'none',
    'composer.withdrawDenied': 'none',
    'composer.withdrawUnavailable': 'none',
    'composer.workspaceFailed': 'none',
    'models.failed': 'none',
    'models.restoredUnavailable': 'none',
    'models.defaultFailed': 'none',
    'models.retryFailed': 'none',
    'sessionTitle.failed': 'none',
  } satisfies Partial<
    Record<ParseKeys<'components'>, 'none' | 'name' | 'error' | 'detail' | 'mode'>
  >,
  assistant: {
    'referencePicker.collections': 'none',
    'referencePicker.ungrouped': 'none',
    'sources.untitledSession': 'none',
    'panel.new': 'none',
    'sources.selectionLabel': 'name',
    'sources.resources': 'none',
    'sources.resourcesEmpty': 'none',
    'sources.literature': 'none',
    'sources.literatureEmpty': 'none',
    'sources.sessions': 'none',
    'sources.sessionsEmpty': 'none',
    'contextErrors.annotationFailed': 'detail',
    'contextErrors.initializeFailed': 'none',
    'contextErrors.loadFailed': 'none',
    'contextErrors.loading': 'none',
    'contextErrors.newSaveFailed': 'none',
    'contextErrors.projectLoading': 'none',
    'contextErrors.removeFailed': 'detail',
    'contextErrors.saveFailed': 'detail',
    'contextErrors.saveReconciled': 'none',
    'contextErrors.saveUnconfirmed': 'none',
    'contextErrors.saveRetry': 'none',
    'contextErrors.sourcePending': 'none',
    'contextErrors.sourceUnavailable': 'none',
    'contextErrors.syncFailed': 'detail',
    'contextErrors.updated': 'none',
    'contextErrors.wrongProject': 'none',
  } satisfies Partial<Record<ParseKeys<'assistant'>, 'none' | 'name' | 'error' | 'detail'>>,
  shell: {
    'foreground.effortFailed': 'none',
    'foreground.permissionConnection': 'none',
    'foreground.permissionFailed': 'none',
    'foreground.permissionImmutable': 'none',
    'foreground.permissionRequiresApprovalResolution': 'none',
    'foreground.reviewUnknown': 'none',
    'foreground.reviewUnsaved': 'none',
    'foreground.runtimeNotReady': 'none',
    'foreground.submitNotReady': 'none',
    'foreground.harnessLanding': 'none',
    'foreground.harnessLogin': 'none',
    'foreground.harnessGuide': 'none',
    'foreground.harnessNoProject': 'none',
    'foreground.workspaceAuthorization': 'none',
    'workspaceLoading.retrying': 'none',
    'workspaceLoading.unavailable': 'none',
  } satisfies Partial<Record<ParseKeys<'shell'>, 'none' | 'name' | 'error' | 'detail'>>,
} as const

type FeedbackNamespace = keyof typeof FEEDBACK_KEYS
type FeedbackKey<N extends FeedbackNamespace> = keyof (typeof FEEDBACK_KEYS)[N]
type FeedbackValues = Record<string, string | number | FeedbackDescriptor>
export type FeedbackDescriptor = {
  [N in FeedbackNamespace]: { ns: N; key: FeedbackKey<N>; values?: FeedbackValues }
}[FeedbackNamespace]
export type ForegroundMessage = string | FeedbackDescriptor

export function isRuntimePreparationBusyFeedback(message: ForegroundMessage | null): boolean {
  return (
    typeof message === 'object' &&
    message?.ns === 'components' &&
    message.key === RUNTIME_PREPARATION_BUSY_KEY
  )
}

export function runtimePreparationBusyFeedback(code: unknown) {
  return code === RECONFIGURATION_ERRORS.hostBusy
    ? feedback('components', RUNTIME_PREPARATION_BUSY_KEY)
    : undefined
}

type ParametersFor<
  N extends FeedbackNamespace,
  K extends FeedbackKey<N>,
> = (typeof FEEDBACK_KEYS)[N][K] extends 'none'
  ? [values?: FeedbackValues]
  : [
      values: FeedbackValues &
        Record<
          Exclude<Extract<(typeof FEEDBACK_KEYS)[N][K], string>, 'none'>,
          string | number | FeedbackDescriptor
        >,
    ]

export function feedback<N extends FeedbackNamespace, K extends FeedbackKey<N>>(
  ns: N,
  key: K,
  ...[values]: ParametersFor<N, K>
): Extract<FeedbackDescriptor, { ns: N }> {
  return { ns, key, values } as Extract<FeedbackDescriptor, { ns: N }>
}

export function stopFailureFeedback(
  code: unknown,
  applicationFailure?: FeedbackDescriptor
): FeedbackDescriptor {
  const reason =
    applicationFailure ??
    (code === INTERRUPT_FAILURE_CODE || code === PREVIOUS_TURN_ACTIVITY_UNAVAILABLE
      ? feedback('conversation', 'request.stopStateUnconfirmed')
      : feedback('components', 'composer.unknownError'))
  return feedback('components', 'composer.stopFailed', { error: reason })
}

export function renderFeedback(instance: i18n, message: ForegroundMessage): string {
  if (typeof message === 'string') return message
  const value = (key: string): string | number => {
    const input = message.values?.[key]
    return typeof input === 'object' ? renderFeedback(instance, input) : (input ?? '')
  }
  const values = {
    name: value('name'),
    error: value('error'),
    detail: value('detail'),
    status: value('status'),
    message: value('message'),
    mode: value('mode'),
  }
  switch (message.ns) {
    case 'components':
      return instance.getFixedT(null, 'components')(message.key, values) as string
    case 'assistant':
      return instance.getFixedT(null, 'assistant')(message.key, values) as string
    case 'conversation':
      return instance.getFixedT(null, 'conversation')(message.key, values) as string
    case 'shell':
      return instance.getFixedT(null, 'shell')(message.key, values) as string
  }
}
