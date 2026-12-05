const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { resolve, relative, isAbsolute, sep } = require('node:path')
const test = require('node:test')
const postcss = require('postcss')
const configuration = require('../../../postcss.config.cjs')
const { styles } = require('../styles.cjs')

const ROOT = resolve(__dirname, '../../..')
const STYLES = resolve(ROOT, 'src/web/styles.css')
const RENDERER = resolve(ROOT, 'src/web')
const FEATURES = resolve(RENDERER, 'features')
const SCENARIO_SAMPLE = resolve(FEATURES, 'search/scenarios/index.ts')
const PDFE_FRAME_WIDTH = /width:\s*var\(--pdfe-frame-width\)/
const FEATURE_FIXTURE = resolve(FEATURES, 'assistant/tests/Images.render.fixture.tsx')
const DESKTOP_FIXTURE = resolve(ROOT, 'tests/e2e/fixtures/join-preview.tsx')

function within(directory, file) {
  const path = relative(directory, file)
  return !isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep)
}

function scenarioSources(dependencies) {
  return dependencies.filter(file =>
    within(FEATURES, file) && relative(FEATURES, file).split(sep)[1] === 'scenarios'
  )
}

async function compile(config = configuration) {
  return postcss(config.plugins).process(readFileSync(STYLES, 'utf8'), { from: STYLES })
}

test('normal shared stylesheet does not scan private PDFE development sources', async () => {
  const result = await compile()
  const dependencies = result.messages.filter(message => message.type === 'dependency').map(message => message.file)
  const privateSources = dependencies.filter(file => within(resolve(ROOT, 'src/pdfe'), file))
  assert.deepEqual(privateSources, [])
  assert.deepEqual(scenarioSources(dependencies), [])
  assert.ok(dependencies.some(file => within(RENDERER, file)))
  assert.match(result.css, /\.grid\s*\{/)
})

test('alternating PDFE and product compilation keeps their source scans independent', async () => {
  for (const mode of ['product', 'pdfe', 'fixture', 'product']) {
    const result = await compile(styles(mode))
    const dependencies = result.messages.filter(message => message.type === 'dependency').map(message => message.file)
    for (const file of ['Navigation.tsx', 'Console.tsx']) {
      assert.equal(dependencies.includes(resolve(ROOT, 'src/pdfe/console', file)), mode === 'pdfe', mode + ': ' + file)
    }
    assert.equal(dependencies.includes(FEATURE_FIXTURE), mode === 'fixture', mode)
    assert.equal(dependencies.includes(DESKTOP_FIXTURE), false, mode)
    const scenarios = scenarioSources(dependencies)
    if (mode === 'pdfe') {
      assert.ok(scenarios.includes(SCENARIO_SAMPLE))
      assert.match(result.css, PDFE_FRAME_WIDTH)
    } else {
      assert.deepEqual(scenarios, [])
      assert.doesNotMatch(result.css, PDFE_FRAME_WIDTH)
    }
    assert.doesNotMatch(result.css, /@source\b/)
    assert.match(result.css, /\.grid\s*\{/)
  }
})

test('precompiled CSS passes through the product configuration without source directives', async () => {
  const css = '.vendor-widget { display: grid; }'
  const result = await postcss(configuration.plugins).process(css, {
    from: resolve(RENDERER, 'vendor.css'),
  })
  assert.equal(result.css, css)
})

test('stylesheet source mode rejects unknown and inherited names', () => {
  for (const mode of [undefined, '', 'preview', 'constructor', '__proto__']) {
    assert.throws(() => styles(mode), TypeError)
  }
})
