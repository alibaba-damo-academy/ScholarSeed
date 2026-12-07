import { resolve } from 'node:path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { RENDERER_DEV_HOST } from './src/common/config/endpoints'
import { RENDERER_OPTIMIZE_DEPS, RENDERER_SHARED_DEPENDENCIES, supportedFontSources } from './scripts/shared/renderer'
import { previewWorkbench } from './src/pdfe/server/plugin'
import { PREVIEW_DEV_PORT, PREVIEW_CACHE_DIRECTORY } from './src/pdfe/constants'
import { developmentLocalization } from './scripts/ci/localization/dom.mjs'
import { styles } from './scripts/shared/styles.cjs'

const PREVIEW_VERSION = 'preview'

export default defineConfig(({ command }) => ({
  root: 'src/web',
  base: './',
  css: { postcss: styles('pdfe') },
  cacheDir: resolve(__dirname, PREVIEW_CACHE_DIRECTORY),
  plugins: [
    react({ babel: developmentLocalization(command) }),
    supportedFontSources(),
    previewWorkbench(),
  ],
  optimizeDeps: RENDERER_OPTIMIZE_DEPS,
  resolve: { dedupe: RENDERER_SHARED_DEPENDENCIES },
  define: { __SCHOLARSEED_WEB_VERSION__: JSON.stringify(PREVIEW_VERSION) },
  server: {
    host: RENDERER_DEV_HOST,
    port: PREVIEW_DEV_PORT,
    strictPort: true,
    warmup: {
      clientFiles: [
        resolve(__dirname, 'src/pdfe/entry.tsx'),
        resolve(__dirname, 'src/pdfe/host.tsx'),
        resolve(__dirname, 'src/pdfe/console/Console.tsx'),
        './app/root.tsx',
        './App.tsx',
        './store.tsx',
        './components/business/AccountPanel.tsx',
      ],
    },
    fs: {
      strict: true,
      allow: [resolve(__dirname), resolve(__dirname, '../../packages/ui')],
      deny: ['**/.env', '**/.env.*', '**/*.{crt,pem,key}', '**/.git/**'],
    },
  },
}))
