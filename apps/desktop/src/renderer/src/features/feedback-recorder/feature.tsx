import React from 'react'

import type { FeatureModule } from '../../contracts/features'
import { isFeedbackQuestion } from '../../hil'
import { ConversationFeedbackCard } from './Conversation'
import { Recorder } from './Recorder'

export function feedbackRecorderFeature(): FeatureModule {
  return {
    id: 'feedback-recorder',
    interactionPolicies: [
      {
        id: 'conversation-feedback',
        title: (localization) => localization.t('feedback.title', { ns: 'components' }),
        matches: isFeedbackQuestion,
        renderInline: (props) => <ConversationFeedbackCard {...props} />,
      },
    ],
    globalSurfaces: [
      {
        id: 'feedback-recorder',
        render: () => (window.pdfe?.onFeedbackRequested ? null : <Recorder />),
      },
    ],
  }
}
