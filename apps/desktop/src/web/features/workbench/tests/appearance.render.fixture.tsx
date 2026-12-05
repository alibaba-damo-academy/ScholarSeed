import React, { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Crepe, CrepeFeature } from '@milkdown/crepe'
import '@milkdown/crepe/theme/common/style.css'
import '@milkdown/crepe/theme/frame.css'
import '../../../styles.css'
import '../../../shell/workbench.css'
import { Button } from '../../../components/ui'
import { useThemeEffect } from '../../../theme'
import type { Theme } from '../../../model'
import { markdownCodeTheme, installMarkdownLanguagePositioning } from '../appearance'

function Fixture(): React.JSX.Element {
  const host = useRef<HTMLDivElement>(null)
  const [theme, setTheme] = useState<Theme>('light')
  useThemeEffect(theme)
  useEffect(() => {
    const crepe = new Crepe({
      root: host.current!,
      defaultValue:
        '# Theme sample\n\nHover this paragraph.\n\n```php\n<?php\necho "sample"; // comment\n```\n\n' +
        Array.from({ length: 20 }, (_, i) => `Scroll paragraph ${i}.`).join('\n\n'),
      features: { [CrepeFeature.Toolbar]: false, [CrepeFeature.TopBar]: false },
      featureConfigs: { [CrepeFeature.CodeMirror]: { theme: markdownCodeTheme } },
    })
    const dispose = installMarkdownLanguagePositioning(host.current!)
    void crepe.create()
    return () => {
      dispose()
      void crepe.destroy()
    }
  }, [])
  return (
    <main className="min-h-screen bg-[var(--bg-gray-default)] text-[var(--text-primary)]">
      {(['light', 'dark', 'system'] as const).map((value) => (
        <Button key={value} onClick={() => setTheme(value)}>
          {value}
        </Button>
      ))}
      <div
        className="vds-markdown-crepe h-[calc(100vh_-_var(--space-10))] overflow-auto"
        ref={host}
      />
    </main>
  )
}

createRoot(document.getElementById('root')!).render(<Fixture />)
