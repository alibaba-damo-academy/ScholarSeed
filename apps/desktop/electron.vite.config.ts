import { resolve } from 'path'
import { defineConfig, type UserConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import { nativeLease } from './scripts/shared/lease.mjs'
import { pdfCallbackValidation } from './scripts/cd/pdf.mjs'
import { velopackLoader } from './scripts/cd/velopack.mjs'
import { build as buildPreload } from 'esbuild'
import { developmentLocalization } from './scripts/ci/localization/dom.mjs'
import {
  RENDERER_OPTIMIZE_DEPS,
  RENDERER_SHARED_DEPENDENCIES,
  supportedFontSources,
} from './scripts/shared/renderer'
import { buildProtected, protectedWatchPolicy, PROTECTED_DEFINE } from './scripts/cd/protected'
import { PROTECTED_ASSETS } from './src/electron/main/vaultipc'
import {
  RENDERER_DEV_CACHE_DIRECTORY,
  RENDERER_DEV_HOST,
  RENDERER_DEV_PORT,
  RENDERER_DEV_STRICT_PORT,
} from './src/common/config/endpoints'

const WEBSOCKET_NATIVE_ADDON_DISABLED = JSON.stringify('1')
const WEBSOCKET_NON_NATIVE_DEFINE = {
  'process.env.WS_NO_BUFFER_UTIL': WEBSOCKET_NATIVE_ADDON_DISABLED,
  'process.env.WS_NO_UTF_8_VALIDATE': WEBSOCKET_NATIVE_ADDON_DISABLED,
}

export async function desktopConfiguration({
  command,
  mode,
  protectedOutputRoot,
}: {
  command: 'serve' | 'build'
  mode: string
  protectedOutputRoot?: string
}): Promise<UserConfig> {
  const protectedBundle = await buildProtected({
    desktopRoot: __dirname,
    command,
    mode,
    outputRoot: protectedOutputRoot,
  })
  return {
    main: {
      define: {
        ...WEBSOCKET_NON_NATIVE_DEFINE,
        __LEASE_LOGIN_PREVIEW_KEY__: JSON.stringify(
          command === 'build' && process.platform === 'win32' && process.env.SCHOLARSEED_LEASE_LOGIN_PREVIEW === '19445'
            ? 'MCowBQYDK2VwAyEA2m5/uJeWzXnX/5dcAQqBk/zqHKi3Vvu7zp4OKb8B+NA='
            : ''
        ),
        // Native assets are built for this host; erase other platforms' imports.
        'process.platform': JSON.stringify(process.platform),
        [PROTECTED_DEFINE.generation]: JSON.stringify(protectedBundle.generation),
        [PROTECTED_DEFINE.digest]: JSON.stringify(protectedBundle.manifestDigest),
        [PROTECTED_DEFINE.binding]: JSON.stringify(
          `${PROTECTED_ASSETS.binding}:${protectedBundle.generation}:${protectedBundle.manifestDigest}`
        ),
      },
      plugins: [
        pdfCallbackValidation(),
        velopackLoader(),
        nativeLease({ command }),
        protectedWatchPolicy(),
        ...protectedBundle.compilation.vitePlugins(),
      ],
      build: {
        outDir: 'out/main',
        rolldownOptions: {
          external: ['original-fs'],
          input: {
            index: resolve(__dirname, 'src/electron/main/index.ts'),
            persistor: resolve(__dirname, 'src/electron/main/persistor.ts'),
            'data-inspection': resolve(__dirname, 'src/electron/main/data-inspection.ts'),
          },
          output: { strictExecutionOrder: true, chunkFileNames: '[name]-[hash].js' },
        },
      },
    },
    preload: {
      plugins: [
        ...protectedBundle.compilation.vitePlugins(),
        {
          name: 'standalone-overlay-preload',
          async generateBundle() {
            for (const name of ['overlay', 'menu', 'portal']) {
              const entry = resolve(__dirname, `src/electron/preload/${name}.ts`)
              const result = await buildPreload({
                entryPoints: [entry],
                bundle: true,
                write: false,
                platform: 'node',
                format: 'cjs',
                external: ['electron'],
                metafile: true,
                plugins: [protectedBundle.compilation.esbuildPlugin(() => this.meta.watchMode)],
              })
              for (const input of Object.keys(result.metafile.inputs))
                this.addWatchFile(resolve(input))
              this.emitFile({
                type: 'asset',
                fileName: `${name}.js`,
                source: result.outputFiles[0].text,
              })
            }
          },
        },
      ],
      build: {
        outDir: 'out/preload',
        rolldownOptions: { input: { index: resolve(__dirname, 'src/electron/preload/index.ts') } },
      },
    },
    renderer: {
      root: 'src/web',
      base: './',
      build: {
        outDir: 'out/renderer',
        rolldownOptions: {
          input: {
            index: resolve(__dirname, 'src/web/index.html'),
            overlay: resolve(__dirname, 'src/web/overlay.html'),
            menu: resolve(__dirname, 'src/web/menu.html'),
            monaco: resolve(__dirname, 'src/web/monaco.html'),
          },
          output: {
            manualChunks(id: string) {
              if (id.includes('node_modules/react-dom') || id.includes('node_modules/react/'))
                return 'vendor-react'
              if (id.includes('node_modules/i18next') || id.includes('node_modules/react-i18next'))
                return 'vendor-i18n'
              if (id.includes('node_modules/@milkdown') || id.includes('node_modules/prosemirror'))
                return 'vendor-editor'
              if (id.includes('node_modules/katex') || id.includes('node_modules/rehype-katex'))
                return 'vendor-math'
              if (id.includes('node_modules/lucide-react')) return 'vendor-icons'
              if (id.includes('node_modules/recharts') || id.includes('node_modules/d3-'))
                return 'vendor-charts'
            },
          },
        },
      },
      plugins: [react({ babel: developmentLocalization(command) }), supportedFontSources()],
      cacheDir: resolve(__dirname, RENDERER_DEV_CACHE_DIRECTORY),
      optimizeDeps: RENDERER_OPTIMIZE_DEPS,
      resolve: { dedupe: RENDERER_SHARED_DEPENDENCIES },
      server: {
        host: RENDERER_DEV_HOST,
        port: RENDERER_DEV_PORT,
        strictPort: RENDERER_DEV_STRICT_PORT,
        fs: { allow: [__dirname, resolve(__dirname, '../../packages/ui')] },
        headers: {
          'Cross-Origin-Opener-Policy': 'same-origin',
          'Cross-Origin-Embedder-Policy': 'require-corp',
        },
      },
    },
  }
}

export default defineConfig(({ command, mode }) => desktopConfiguration({ command, mode }))
