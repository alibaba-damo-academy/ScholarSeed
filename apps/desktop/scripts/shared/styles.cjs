const { resolve, sep } = require('node:path')
const tailwind = require('@tailwindcss/postcss')

const SOURCES = Object.freeze({
  product: resolve(__dirname, '../../src/renderer'),
  pdfe: resolve(__dirname, '../..'),
})
const PRODUCT_STYLESHEET = resolve(SOURCES.product, 'src/styles.css')
const FEATURE_SCENARIOS = resolve(SOURCES.product, 'src/features').split(sep).join('/') + '/*/scenarios'

const productSources = {
  postcssPlugin: 'scholarseed-product-sources',
  Once(root) {
    if (root.source?.input.file !== PRODUCT_STYLESHEET) return
    root.append({ name: 'source', params: 'not ' + JSON.stringify(FEATURE_SCENARIOS) })
  },
}

function styles(mode) {
  if (!Object.hasOwn(SOURCES, mode)) throw new TypeError('Unknown stylesheet source mode: ' + mode)
  const scanner = tailwind({ base: SOURCES[mode] })
  return { plugins: mode === 'product' ? [productSources, scanner] : [scanner] }
}

module.exports = { styles }
