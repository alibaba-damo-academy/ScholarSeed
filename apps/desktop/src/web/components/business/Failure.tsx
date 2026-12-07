import React from 'react'
import { useTranslation } from 'react-i18next'
import type { ConvItem } from '../../model'
import { isRecoverableTurnFailure } from '../../failures'
import aiThinking from '../../assets/ai-thinking.gif'
import { IconFont } from '../primitive/Iconfont'
import { Alert, AlertDescription, Button, Spinner } from '../ui'

export interface FailureProps {
  item: Extract<ConvItem, { kind: 'error' }>
  failureText: { title: string; message: string; action: string }
  recoveryAvailable: boolean
  onContinue: (item: Extract<ConvItem, { kind: 'error' }>) => Promise<void>
  actionError?: string
  authenticationAction?: 'login' | 'configure' | 'continue_turn'
  authenticationChecking?: boolean
  authenticationCheckFailed?: boolean
  onRepair?: (continueRequested: boolean) => Promise<void>
  children?: React.ReactNode
}

export function Failure({
  item,
  failureText,
  recoveryAvailable,
  onContinue,
  actionError,
  authenticationAction,
  authenticationChecking,
  authenticationCheckFailed,
  onRepair,
  children,
}: FailureProps): React.JSX.Element {
  const { t } = useTranslation('components')
  const { t: conversation } = useTranslation('conversation')
  const authenticationFailed = item.failure?.kind === 'auth'
  const signedOut = item.failure?.authentication === 'signed_out'
  const showAuthenticationRepair =
    authenticationFailed &&
    onRepair &&
    (!signedOut || (recoveryAvailable && authenticationAction === 'login'))
  const showContinue =
    item.runtimeAction === 'continue_turn' &&
    (authenticationFailed ? onRepair && (!signedOut || recoveryAvailable) : recoveryAvailable)
  const confirming = item.actionState === 'submitting'
  const continuing = item.runtimeAction === 'continue_turn' && item.actionState === 'submitting'
  const continueUnknown =
    item.runtimeAction === 'continue_turn' && item.actionState === 'outcome_unknown'
  const turnUnknown = item.runtimeAction === 'confirm_turn_unknown'
  const recoverableFailure = isRecoverableTurnFailure(item)
  const failureDescription =
    item.failure?.kind === 'unknown'
      ? failureText.action
      : failureText.action && failureText.action !== failureText.message
        ? `${failureText.message} ${failureText.action}`
        : failureText.message || failureText.action
  if (turnUnknown) {
    return (
      <Alert
        action={
          recoveryAvailable ? (
            <Button
              data-testid="turn-unknown-continue"
              disabled={confirming || item.actionState === 'outcome_unknown'}
              loading={confirming}
              loadingIcon={<Spinner imageSrc={aiThinking} size="sm" aria-hidden="true" />}
              onClick={() => void onContinue(item)}
              size="sm"
              variant="outline"
            >
              {item.actionState === 'outcome_unknown'
                ? t('stream.continuePending')
                : t('stream.continueInterrupted')}
            </Button>
          ) : null
        }
        className="mb-[var(--space-3)] w-full"
        data-testid="turn-interrupted-notice"
        layout="stacked"
        title={failureText.title}
        tone="warning"
      >
        <AlertDescription truncate={false}>
          {recoveryAvailable && !confirming && item.actionState !== 'outcome_unknown'
            ? failureDescription
            : failureText.message}
        </AlertDescription>
        {actionError ? (
          <span className="text-[var(--error-text-primary)]">{actionError}</span>
        ) : null}
      </Alert>
    )
  }
  if (recoverableFailure) {
    return (
      <div
        className="mb-[var(--space-5)] grid grid-cols-[minmax(0,1fr)_auto] items-center gap-[var(--space-2)] text-[length:var(--font-body-lv1)] text-[var(--text-secondary)]"
        data-testid="turn-recoverable-notice"
        role="status"
      >
        <div className="flex min-w-0 items-center gap-[var(--space-2)]">
          <IconFont type="fill-status-tips" className="shrink-0" />
          <span className="min-w-0 break-words">
            {item.failure?.kind === 'unknown'
              ? conversation('failure.interrupted.message')
              : failureText.message}
          </span>
        </div>
        {recoveryAvailable ? (
          <Button
            data-testid="turn-continue"
            disabled={continuing || continueUnknown}
            loading={continuing}
            loadingIcon={<Spinner imageSrc={aiThinking} size="sm" aria-hidden="true" />}
            onClick={() => void onContinue(item)}
            size="sm"
            variant="outline"
          >
            {continueUnknown ? t('stream.continuePending') : t('stream.continueInterrupted')}
          </Button>
        ) : null}
        {actionError ? (
          <span
            className="col-span-full break-words text-[var(--error-text-primary)]"
            data-testid="turn-continue-error"
          >
            {actionError}
          </span>
        ) : null}
      </div>
    )
  }
  return (
    <Alert
      className="mb-[var(--space-5)] w-full"
      data-testid="turn-failure-card"
      layout="stacked"
      title={failureText.title}
      tone="error"
      action={
        showAuthenticationRepair || showContinue ? (
          <>
            {showAuthenticationRepair ? (
              <Button
                data-testid="turn-authentication-repair"
                disabled={authenticationChecking}
                onClick={() => void onRepair?.(false)}
                size="sm"
                variant="ghost"
              >
                {authenticationAction === 'login'
                  ? conversation('failure.auth.login')
                  : conversation('failure.auth.configure')}
              </Button>
            ) : null}
            {showContinue ? (
              <Button
                data-testid="turn-continue"
                disabled={
                  !recoveryAvailable || continuing || continueUnknown || authenticationChecking
                }
                loading={continuing || authenticationChecking}
                loadingIcon={<Spinner imageSrc={aiThinking} size="sm" aria-hidden="true" />}
                onClick={() => {
                  if (authenticationFailed) void onRepair?.(true)
                  else void onContinue(item)
                }}
                size="sm"
                variant="outline"
              >
                {continueUnknown
                  ? t('stream.continuePending')
                  : authenticationFailed
                    ? t('stream.continueInterrupted')
                    : t('stream.retry')}
              </Button>
            ) : null}
          </>
        ) : null
      }
    >
      {failureDescription && (!signedOut || recoveryAvailable) ? (
        <p
          data-testid="turn-failure-description"
          className="m-0 min-w-0 whitespace-pre-wrap break-words text-[length:var(--font-body-lv2)] leading-[var(--lh-body-lv2)] text-[var(--text-secondary)]"
        >
          {failureDescription}
        </p>
      ) : null}
      {authenticationCheckFailed ? (
        <p className="m-0 text-[var(--error-text-primary)]" role="status">
          {t('composer.checkFailed')}
        </p>
      ) : null}
      {actionError ? (
        <div
          className="text-[length:var(--font-body-lv1)] text-[var(--error-text-primary)]"
          data-testid={
            item.runtimeAction === 'continue_turn'
              ? 'turn-continue-error'
              : 'turn-unknown-confirm-error'
          }
        >
          {actionError}
        </div>
      ) : null}
      {children}
    </Alert>
  )
}
