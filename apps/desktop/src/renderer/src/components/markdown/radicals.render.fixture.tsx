import { createRoot } from 'react-dom/client'
import { I18nextProvider } from 'react-i18next'
import { createLocalization } from '../../../../localization/engine'
import { resources } from '../../../../localization/resources'
import { Markdown } from '../primitive/Markdown'
import { AnnotationSummary } from '../../features/assistant/Notes'
import '../../styles.css'

createRoot(document.getElementById('root')!).render(
  <I18nextProvider i18n={createLocalization('zh', resources)}>
    <AnnotationSummary
      annotations={[
        { id: 'root', previewText: '例如√2是无理数，另有√123和√12.5。', comment: '根式排版验收' },
      ]}
    />
    <div data-testid="numeric-radicals">
      <Markdown
        text="例如√2是无理数，另有√123和√12.5。"
        math
        sourceMapped
        answerAnnotations={[
          { id: 'radical-number', start_utf16: 3, end_utf16: 4, highlighted: true },
        ]}
      />
    </div>
    <div data-testid="numeric-radicals-multiline">
      <Markdown
        text={'首段√2。<!-- scholarseed-ref claim="private" -->\n\n第二段 **√123**。'}
        math
        sourceMapped
      />
    </div>
    <div data-testid="numeric-radicals-disabled">
      <Markdown text="例如√2是无理数。" sourceMapped />
    </div>
  </I18nextProvider>
)
