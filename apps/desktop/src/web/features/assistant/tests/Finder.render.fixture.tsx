import React from 'react'
import { createRoot } from 'react-dom/client'
import { createInstance } from 'i18next'
import { I18nextProvider } from 'react-i18next'
import assistant from '../../../../common/localization/locales/zh/assistant.json'
import ui from '../../../../common/localization/locales/zh/ui.json'
import { ConversationFinder } from '../Finder'
import { Button } from '../../../components/ui'
import '../../../styles.css'

const localization = createInstance()
await localization.init({ lng: 'zh', resources: { zh: { assistant, ui } } })

function Probe(): React.JSX.Element {
  const root = React.useRef<HTMLDivElement>(null)
  const boundary = React.useRef<HTMLDivElement>(null)
  const [target, setTarget] = React.useState<HTMLDivElement | null>(null)
  const [open, setOpen] = React.useState(false)
  return (
    <div ref={boundary}>
      <header className="flex h-[var(--workbench-header-height)] items-center gap-[var(--space-2)]">
        <span>Conversation</span>
        <div ref={setTarget} data-testid="header-slot" className="min-w-0 flex-1" />
        <Button onClick={() => setOpen(true)}>Find</Button>
      </header>
      <div ref={root}>
        <p data-conversation-search-text>Research first. Research second.</p>
      </div>
      {open && (
        <ConversationFinder
          root={root}
          boundaryRef={boundary}
          headerTarget={target}
          focusRequest={1}
          onClose={() => setOpen(false)}
        />
      )}
    </div>
  )
}

createRoot(document.getElementById('root')!).render(
  <I18nextProvider i18n={localization}>
    <Probe />
  </I18nextProvider>
)
