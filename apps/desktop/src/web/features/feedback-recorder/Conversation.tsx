import React from 'react'
import { useTranslation } from 'react-i18next'

import type { ConversationFeedbackReceipt } from '../../../common/contracts/feedback'
import { respondHil } from '../../api'
import { Feedback } from '../../components/business/Feedback'
import { FeedbackReceipt } from '../../components/business/Receipt'
import { Card, CardContent, CardHeader, CardTitle } from '../../components/ui'
import { isTerminalHil, type HilItem } from '../../hil'

export function ConversationFeedbackCard({
  item,
  sessionId,
  readOnly,
}: {
  item: HilItem
  sessionId: string | null
  readOnly?: boolean
}): React.JSX.Element {
  const { t } = useTranslation('components')
  const titleId = React.useId()
  const { requestId } = item
  const terminal = isTerminalHil(item)
  return (
    <Card
      role="region"
      aria-labelledby={titleId}
      data-testid="conversation-feedback-card"
      data-interaction-request-id={requestId}
      className="w-full min-w-0 [--card-radius:var(--radius-6)]"
    >
      <CardHeader>
        <CardTitle id={titleId}>{t('feedback.title')}</CardTitle>
      </CardHeader>
      <CardContent>
        {terminal ? (
          <ConversationFeedbackResult answer={item.answers?.[requestId]} state={item.hilState} />
        ) : sessionId && !readOnly && !window.pdfe ? (
          <Feedback
            key={requestId}
            phone=""
            sessionId={sessionId}
            interactionId={requestId}
            initialDescription={item.questions?.[0].question}
            onClose={async () =>
              (await respondHil(sessionId, requestId, { cancelled: true }, true)).ok
            }
          />
        ) : (
          <p>{t('feedback.unavailable')}</p>
        )}
      </CardContent>
    </Card>
  )
}

function receipt(answer: string | undefined): ConversationFeedbackReceipt | null {
  if (!answer) return null
  try {
    const result = JSON.parse(answer) as ConversationFeedbackReceipt | null
    if (result?.status === 'failed' || result?.status === 'unconfirmed') return result
    return result?.status === 'submitted' && typeof result.id === 'string' && result.id.trim()
      ? result
      : null
  } catch {
    return null
  }
}

function ConversationFeedbackResult({
  answer,
  state,
}: {
  answer?: string
  state?: HilItem['hilState']
}): React.JSX.Element {
  const { t } = useTranslation('components')
  const result = receipt(answer)
  const submitted = result?.status === 'submitted'
  const label = submitted
    ? result.diagnostics === 'partial'
      ? 'feedback.partialDiagnostics'
      : 'feedback.submitted'
    : result?.status === 'unconfirmed' || state === 'unknown'
      ? 'feedback.unconfirmed'
      : result?.status === 'failed'
        ? 'feedback.failed'
        : 'feedback.cancelled'
  return (
    <div role="status" data-testid="conversation-feedback-result">
      <p>{t(label)}</p>
      {submitted && result.id && <FeedbackReceipt ticket={result.id} />}
    </div>
  )
}
