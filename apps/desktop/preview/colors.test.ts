import assert from 'node:assert/strict'
import test from 'node:test'
import { colorGroup, colorTokenNames, pairColors, readColors } from './colors.ts'

test('color inventory reads current root values without retaining a stale theme or copying CSS values', () => {
  const names = colorTokenNames([':root { --vds-text-primary: red; --vds-space-2: 8px; }', "/* --ignored: red; */ :root[data-theme='dark'] { --vds-text-primary: white; --vds-text-inverse: black; }"])
  assert.deepEqual(names, ['--vds-space-2', '--vds-text-inverse', '--vds-text-primary'])
  const colors = new Set(['red', 'white', 'black'])
  const accepts = (value: string) => colors.has(value)
  assert.deepEqual(readColors(names, name => name === '--vds-text-primary' ? 'red' : '', accepts), [{ name: '--vds-text-primary', value: 'red', group: 'text', bases: [] }])
  assert.deepEqual(readColors(names, name => name === '--vds-text-primary' ? 'white' : name === '--vds-text-inverse' ? 'black' : '8px', accepts).map(row => row.value), ['black', 'white'])
})

test('foundation scales appear beside semantic colors with exact, theme-current matches only', () => {
  const values: Record<string, string> = { '--vds-text-9': '#112233', '--vds-line-9': '#112233', '--vds-text-primary': '#123', '--vds-text-secondary': '#112234', '--vds-link-default': '#112233' }
  const read = (): ReturnType<typeof readColors> => readColors(Object.keys(values), name => values[name], () => true)
  assert.deepEqual(read().map(row => [row.name, row.bases]), [
    ['--vds-text-primary', ['--vds-text-9']],
    ['--vds-text-secondary', []],
    ['--vds-link-default', ['--vds-text-9', '--vds-line-9']],
  ])
  values['--vds-text-primary'] = '#ffffff'
  assert.deepEqual(read()[0].bases, [])
})

test('semantic groups distinguish foundation palettes, functional colors, overlays and legacy aliases', () => {
  for (const [name, group] of Object.entries({ '--vds-text-primary': 'text', '--vds-bg-white-hover': 'fill', '--vds-icon-outline-default': 'line', '--vds-brand-bg-default': 'brand', '--vds-success-text-primary': 'success', '--vds-brand-6': 'palette', '--vds-other-overlay-1': 'overlay', '--vds-gradient-bg-default': 'gradient', '--bg': 'legacy' })) assert.equal(colorGroup(name), group)
})

test('theme pairs retain different values and bases as well as theme-only variables', () => {
  const light = readColors(['--vds-text-9', '--vds-text-primary', '--vds-bg-light-only'], name => ({ '--vds-text-9': '#111111', '--vds-text-primary': '#111111', '--vds-bg-light-only': '#ffffff' })[name] ?? '', () => true)
  const dark = readColors(['--vds-text-1', '--vds-text-primary', '--vds-bg-dark-only'], name => ({ '--vds-text-1': '#eeeeee', '--vds-text-primary': '#eeeeee', '--vds-bg-dark-only': '#000000' })[name] ?? '', () => true)
  const pairs = pairColors(light, dark)
  assert.equal(pairs.length, 3)
  const text = pairs.find(row => row.name === '--vds-text-primary')!
  assert.equal(text.light?.value, '#111111')
  assert.equal(text.dark?.value, '#eeeeee')
  assert.deepEqual(text.light?.bases, ['--vds-text-9'])
  assert.deepEqual(text.dark?.bases, ['--vds-text-1'])
  assert.equal(pairs.find(row => row.name === '--vds-bg-light-only')?.dark, undefined)
  assert.equal(pairs.find(row => row.name === '--vds-bg-dark-only')?.light, undefined)
})
