import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { basename, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build as buildDesktop } from 'electron-vite'
import { build as buildWeb } from 'vite'

const desktop = fileURLToPath(new URL('../../', import.meta.url))
const areas = ['main', 'preload', 'renderer']
const modules = new Map()

function inventory(product, areaOf) {
  let area
  return {
    name: 'scholarseed-product-module-inventory',
    apply: 'build',
    configResolved(config) {
      area = areaOf(config.build.outDir)
    },
    generateBundle(_options, bundle) {
      const inputs = new Set(this.getModuleIds())
      for (const chunk of Object.values(bundle)) {
        if (chunk.type === 'chunk') {
          for (const id of Object.keys(chunk.modules)) inputs.add(id)
        }
      }
      const ids = [...inputs].map(id => id.replaceAll('\\', '/')).sort()
      assert.ok(ids.length > 0, `Missing build modules for ${product}/${area}`)
      assert.deepEqual(ids.filter(id =>
        /\/src\/pdfe\/|\/features\/[^/]+\/scenarios\//.test(id)
      ), [], `PDFE modules found in ${product}/${area}`)
      modules.set(`${product}/${area}`, ids)
    },
  }
}

const receipts = process.argv[2]
if (!receipts) throw new Error('Usage: node scripts/ci/bundle.mjs <module-inventory.json>')
const target = resolve(receipts)
process.chdir(desktop)
await buildDesktop({
  build: { write: false },
  plugins: [inventory('electron', basename)],
})
await buildWeb({
  configFile: resolve(desktop, 'vite.web.config.ts'),
  build: { write: false },
  plugins: [inventory('web', () => 'renderer')],
})
for (const area of areas) assert.ok(modules.has(`electron/${area}`), `Missing Electron ${area} build`)
assert.ok(modules.has('web/renderer'), 'Missing Web renderer build')
mkdirSync(dirname(target), { recursive: true })
writeFileSync(target, JSON.stringify(Object.fromEntries(modules), null, 2) + '\n')
console.log(`${basename(target)}: ${[...modules].map(([area, ids]) => `${area} ${ids.length}`).join(', ')}`)
