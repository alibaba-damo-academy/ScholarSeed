import React from 'react'
import { createRoot, type Root } from 'react-dom/client'

import '@fontsource/ibm-plex-mono/400.css'
import '@fontsource/ibm-plex-mono/500.css'
import '@fontsource/noto-serif-sc/500.css'

import '../browser'
import '../styles.css'
import '../shell/workbench.css'
import { installRendererDiagnostics } from '../diagnostics'
import { RendererProviders } from './root'

export function mountRenderer(
  content: React.ReactNode,
  element = document.getElementById('root')
): Root {
  if (!element) throw new Error('Renderer root element is missing')
  installRendererDiagnostics()
  const root = createRoot(element)
  root.render(
    <React.StrictMode>
      <RendererProviders>{content}</RendererProviders>
    </React.StrictMode>
  )
  return root
}
