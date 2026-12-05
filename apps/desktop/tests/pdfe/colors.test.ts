import assert from 'node:assert/strict'
import test from 'node:test'
import { colorGroup, colorTokenNames, pairColors, readColors } from '../../src/pdfe/console/colors.ts'

test('color inventory reads current root values without retaining a stale theme or copying CSS values', () => {
  const names = colorTokenNames([':root { --text-primary: red; --space-2: 8px; }', "/* --ignored: red; */ :root[data-theme='dark'] { --text-primary: white; --text-inverse: black; }"])
  assert.deepEqual(names, ['--space-2', '--text-inverse', '--text-primary'])
  const colors = new Set(['red', 'white', 'black'])
  const accepts = (value: string) => colors.has(value)
  assert.deepEqual(readColors(names, name => name === '--text-primary' ? 'red' : '', accepts), [{ name: '--text-primary', value: 'red', group: 'text', bases: [] }])
  assert.deepEqual(readColors(names, name => name === '--text-primary' ? 'white' : name === '--text-inverse' ? 'black' : '8px', accepts).map(row => row.value), ['black', 'white'])
})

test('foundation scales appear beside semantic colors with exact, theme-current matches only', () => {
  const values: Record<string, string> = { '--text-9': '#112233', '--line-9': '#112233', '--text-primary': '#123', '--text-secondary': '#112234', '--link-default': '#112233' }
  const read = (): ReturnType<typeof readColors> => readColors(Object.keys(values), name => values[name], () => true)
  assert.deepEqual(read().map(row => [row.name, row.bases]), [
    ['--text-primary', ['--text-9']],
    ['--text-secondary', []],
    ['--link-default', ['--text-9', '--line-9']],
  ])
  values['--text-primary'] = '#ffffff'
  assert.deepEqual(read()[0].bases, [])
})

test('semantic groups distinguish foundation palettes, functional colors, overlays and legacy aliases', () => {
  for (const [name, group] of Object.entries({ '--text-primary': 'text', '--bg-white-hover': 'fill', '--icon-outline-default': 'line', '--brand-bg-default': 'brand', '--success-text-primary': 'success', '--brand-6': 'palette', '--other-overlay-1': 'overlay', '--gradient-bg-default': 'gradient', '--bg': 'legacy' })) assert.equal(colorGroup(name), group)
  assert.equal(colorGroup('--text-1'), 'palette')
  assert.equal(colorGroup('--legacy-text-1'), 'legacy')
  assert.equal(colorGroup('--accent-bg-default'), 'other')
})

test('theme pairs retain different values and bases as well as theme-only variables', () => {
  const light = readColors(['--text-9', '--text-primary', '--bg-light-only'], name => ({ '--text-9': '#111111', '--text-primary': '#111111', '--bg-light-only': '#ffffff' })[name] ?? '', () => true)
  const dark = readColors(['--text-1', '--text-primary', '--bg-dark-only'], name => ({ '--text-1': '#eeeeee', '--text-primary': '#eeeeee', '--bg-dark-only': '#000000' })[name] ?? '', () => true)
  const pairs = pairColors(light, dark)
  assert.equal(pairs.length, 3)
  const text = pairs.find(row => row.name === '--text-primary')!
  assert.equal(text.light?.value, '#111111')
  assert.equal(text.dark?.value, '#eeeeee')
  assert.deepEqual(text.light?.bases, ['--text-9'])
  assert.deepEqual(text.dark?.bases, ['--text-1'])
  assert.equal(pairs.find(row => row.name === '--bg-light-only')?.dark, undefined)
  assert.equal(pairs.find(row => row.name === '--bg-dark-only')?.light, undefined)
})
