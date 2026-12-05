const { resolve, sep } = require('node:path')
const tailwind = require('@tailwindcss/postcss')

const WEB_ROOT = resolve(__dirname, '../../src/web')
const SOURCES = Object.freeze({
  product: WEB_ROOT,
  pdfe: resolve(__dirname, '../..'),
  fixture: resolve(WEB_ROOT, 'features'),
})
const PRODUCT_STYLESHEET = resolve(SOURCES.product, 'styles.css')
const FEATURE_SCENARIOS = resolve(SOURCES.product, 'features').split(sep).join('/') + '/*/scenarios'
const FEATURE_TESTS = resolve(SOURCES.product, 'features').split(sep).join('/') + '/*/tests'
const DESKTOP_TESTS = resolve(SOURCES.pdfe, 'tests').split(sep).join('/')

function excludeSources(mode) {
  const excluded = [DESKTOP_TESTS]
  if (mode !== 'fixture') excluded.push(FEATURE_TESTS)
  if (mode !== 'pdfe') excluded.push(FEATURE_SCENARIOS)
  return {
    postcssPlugin: 'scholarseed-source-boundaries',
    Once(root) {
      if (root.source?.input.file !== PRODUCT_STYLESHEET) return
      for (const source of excluded) {
        root.append({ name: 'source', params: 'not ' + JSON.stringify(source) })
      }
      if (mode === 'fixture') root.append({ name: 'source', params: JSON.stringify(WEB_ROOT.split(sep).join('/')) })
    },
  }
}

function styles(mode) {
  if (!Object.hasOwn(SOURCES, mode)) throw new TypeError('Unknown stylesheet source mode: ' + mode)
  const scanner = tailwind({ base: SOURCES[mode] })
  return { plugins: [excludeSources(mode), scanner] }
}

module.exports = { styles }
