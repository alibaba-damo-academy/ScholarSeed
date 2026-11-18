import assert from 'node:assert/strict'
import test from 'node:test'
import {
  parsePdfeManifest,
  pdfeTargetUrl,
  readPdfeTarget,
  isPdfeTargetUrl,
  pdfeDockWidth,
  pdfeWindowWidth,
  pdfeWorkbenchLayout,
  PDFE_HEADER_HEIGHT,
} from './pdfe.ts'

const manifest = {
  schema: 1,
  origin: 'http://127.0.0.1:5175',
  instance: 'native-owned',
  initial: { pageId: 'page-home', sceneId: 'home-browse' },
  pages: [
    { id: 'page-home', scenes: ['home-browse'], available: true, components: false },
    {
      id: 'development-components',
      scenes: ['components-states'],
      available: true,
      components: true,
    },
    { id: 'page-placeholder', scenes: ['placeholder'], available: false, components: false },
  ],
}

test('PDFE reserves a persistent header and a collapsible left navigation without resizing content on overlays', () => {
  const expanded = pdfeWorkbenchLayout(1280, 840, 'docked', true, 420)
  assert.deepEqual(expanded.product, {
    x: 420,
    y: PDFE_HEADER_HEIGHT,
    width: 860,
    height: 840 - PDFE_HEADER_HEIGHT,
  })
  assert.deepEqual(expanded.controls, { x: 0, y: 0, width: 1280, height: 840 })
  const collapsed = pdfeWorkbenchLayout(1280, 840, 'docked', false, 420)
  assert.equal(collapsed.product.x, 0)
  assert.equal(collapsed.product.width, 1280)
  assert.equal(collapsed.product.y, expanded.product.y)
  assert.deepEqual(pdfeWorkbenchLayout(1280, 840, 'detached', true, 420).product, {
    x: 0,
    y: 0,
    width: 1280,
    height: 840,
  })
})

test('PDFE initial width reserves the workbench while preserving the product minimum and display limit', () => {
  assert.equal(pdfeWindowWidth(1920), 1700)
  assert.equal(pdfeWindowWidth(1512), 1512)
  assert.equal(pdfeWindowWidth(1280), 1280)
  assert.equal(pdfeWindowWidth(900), 1040)
  for (const available of [0, -1, NaN, Infinity, 1280.5])
    assert.throws(() => pdfeWindowWidth(available))
})

test('PDFE dock width rejects invalid IPC data and clamps to its native container', () => {
  assert.equal(pdfeDockWidth(1280, 420), 420)
  assert.equal(pdfeDockWidth(1280, 100), 320)
  assert.equal(pdfeDockWidth(1280, 900), 640)
  assert.equal(pdfeDockWidth(1040, 900), 520)
  for (const width of [null, '420', NaN, Infinity, {}])
    assert.throws(() => pdfeDockWidth(1280, width))
  for (const available of [0, -1, NaN, Infinity]) assert.throws(() => pdfeDockWidth(available, 420))
})

test('native PDFE accepts only frozen same-origin catalog targets, never renderer-provided URLs', () => {
  const parsed = parsePdfeManifest(manifest)
  const target = readPdfeTarget(parsed, {
    pageId: 'development-components',
    sceneId: 'components-states',
  })
  const url = pdfeTargetUrl(parsed, target, 'product')
  assert.equal(url.origin, manifest.origin)
  assert.equal(url.searchParams.get('dev'), 'components')
  assert.equal(url.searchParams.get('pdfe'), 'product')
  assert.equal(url.searchParams.get('previewInstance'), manifest.instance)
  assert.equal(pdfeTargetUrl(parsed, parsed.initial, 'controls').searchParams.has('dev'), false)
  for (const value of [
    null,
    {},
    { pageId: 'page-home', sceneId: 'other' },
    { pageId: 'page-placeholder', sceneId: 'placeholder' },
    { pageId: 'page-home', sceneId: 'home-browse', url: 'https://foreign.test' },
  ]) {
    assert.throws(() => readPdfeTarget(parsed, value))
  }
  assert.throws(
    () =>
      readPdfeTarget(parsed, { pageId: 'unknown-preview-page', sceneId: 'unknown-preview-scene' }),
    { message: 'Unknown PDFE target' }
  )
  assert.deepEqual(parsed.initial, manifest.initial)
})

test('native PDFE rejects foreign origins, credentials, duplicate catalog identities and missing initial scenes', () => {
  for (const origin of [
    'https://foreign.test',
    'http://localhost:5175',
    'http://user@127.0.0.1:5175',
    'http://127.0.0.1:5175/path',
  ])
    assert.throws(() => parsePdfeManifest({ ...manifest, origin }))
  assert.throws(() =>
    parsePdfeManifest({ ...manifest, pages: [...manifest.pages, manifest.pages[0]] })
  )
  assert.throws(() =>
    parsePdfeManifest({ ...manifest, initial: { pageId: 'page-home', sceneId: 'other' } })
  )
  assert.throws(() => parsePdfeManifest({ ...manifest, instance: '../personal' }))
})

test('native sender URLs bind the role, instance and complete query while preserving in-document anchors', () => {
  const parsed = parsePdfeManifest(manifest)
  const product = pdfeTargetUrl(parsed, parsed.initial, 'product')
  assert.equal(isPdfeTargetUrl(parsed, product.href, 'product'), true)
  assert.equal(isPdfeTargetUrl(parsed, product.href + '#main-content', 'product'), true)
  assert.equal(isPdfeTargetUrl(parsed, product.href, 'controls'), false)
  for (const query of ['&previewInstance=foreign', '&unexpected=value', '&page=page-home'])
    assert.equal(isPdfeTargetUrl(parsed, product.href + query, 'product'), false)
  product.username = 'foreign'
  assert.equal(isPdfeTargetUrl(parsed, product.href, 'product'), false)
})
