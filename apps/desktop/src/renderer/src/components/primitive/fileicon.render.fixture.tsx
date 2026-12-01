import React, { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { FileFormatIcon } from './FileIcon'
import { Button } from '../ui'
import { useThemeEffect } from '../../theme'
import type { Theme } from '../../model'
import '../../styles.css'

const files = [
  ['text', 'note.txt'],
  ['pdf', 'paper.pdf'],
  ['word', 'paper.docx'],
  ['ppt', 'slides.pptx'],
  ['excel', 'data.xlsx'],
  ['image', 'image.png'],
  ['html', 'code.py'],
  ['tsx', 'view.tsx'],
  ['mov', 'movie.mp4'],
  ['music', 'audio.mp3'],
  ['zip', 'archive.zip'],
  ['folder', 'folder'],
  ['unknown', 'README'],
] as const

function Fixture(): React.JSX.Element {
  const [theme, setTheme] = useState<Theme>('light')
  useThemeEffect(theme)
  return (
    <main className="min-h-screen bg-[var(--bg-gray-default)] p-[var(--space-4)] text-[var(--text-primary)]">
      <nav className="flex gap-[var(--space-2)]">
        {(['light', 'dark', 'system'] as const).map((value) => (
          <Button key={value} onClick={() => setTheme(value)}>
            {value}
          </Button>
        ))}
      </nav>
      <div className="grid grid-cols-3 gap-[var(--space-4)]">
        {files.map(([kind, name]) => (
          <section key={kind} data-testid={kind} className="p-[var(--space-3)]">
            <p>{kind}</p>
            <div className="flex items-center gap-[var(--space-4)]">
              {[16, 24, 32].map((size) => (
                <FileFormatIcon
                  key={size}
                  name={name}
                  kind={kind === 'folder' ? 'dir' : 'file'}
                  size={size}
                />
              ))}
            </div>
          </section>
        ))}
      </div>
    </main>
  )
}

createRoot(document.getElementById('root')!).render(<Fixture />)
