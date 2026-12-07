const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { tmpdir } = require('node:os')
const { createRequire } = require('node:module')
const { test } = require('node:test')
const { runInNewContext } = require('node:vm')
const { sha256 } = require('../../shared/digest.cjs')
const { SQUIRREL_PATCH_ORDER, stageNativeOverlays } = require('../../../distribution/native/shipit/overlays.cjs')
const { exportsFromNm, assertAbi, validateNativeLog } = require('../squirrel.cjs')

test('Squirrel ABI guard accepts additions but rejects removed exports across nm newline styles', () => {
  const original = exportsFromNm('000 S _value\r\n000 T _function\r\n')
  assert.deepEqual(original, ['_function', '_value'])
  assert.doesNotThrow(() => assertAbi(original, ['_value', '_new', '_function']))
  assert.throws(() => assertAbi(original, ['_value']), /removes exported ABI: _function/)
})

test('Squirrel native evidence rejects missing/overlapping timing and missing completion', () => {
  assert.throws(() => validateNativeLog(''), /downstream work/)
  const log = 'stage=contract-value event=end\nCONTRACT_DOWNSTREAM_VALUE\n' +
    'stage=contract-terminal event=end\nCONTRACT_DOWNSTREAM_TERMINAL\n'
  assert.throws(() => validateNativeLog(log), /missing contract-error/)
})

test('Squirrel stages and applies its frozen patches in exact order before compilation', async t => {
  const directory = fs.mkdtempSync(path.join(tmpdir(), 'squirrel-overlays-'))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  const filename = require.resolve('../squirrel.cjs')
  const scopedRequire = createRequire(filename)
  const { electronVersion } = require('../../../distribution/native/shipit/sources.json')
  const expected = ['handoff.patch', 'readiness.patch', 'binding.patch', 'transfer.patch',
    'interaction.patch', 'successor.patch']
  assert.deepEqual(SQUIRREL_PATCH_ORDER, expected)
  fs.writeFileSync(path.join(directory, 'version'), electronVersion)
  const compiling = new Error('reached compilation')
  const patches = []
  let inputs
  let evidence
  const build = runInNewContext(fs.readFileSync(filename, 'utf8') + '\nmodule.exports.buildSquirrel', {
    module: { exports: {} }, __dirname: path.dirname(filename), process: { platform: 'darwin', arch: 'arm64' },
    require(name) {
      if (name === '../../distribution/native/shipit/overlays.cjs') return {
        ...scopedRequire(name),
        async stageNativeOverlays(...args) {
          inputs = args
          evidence = await stageNativeOverlays(...args)
          return evidence
        },
      }
      if (name === './shipit.cjs') return {
        ...scopedRequire(name),
        fetchSource: async (source, output) => path.join(output, source.name),
        copyHeaders() {},
        command(executable, args, _output, source) {
          if (executable === '/usr/bin/xcrun') throw compiling
          assert.equal(executable, '/usr/bin/patch')
          assert.deepEqual(Array.from(args).slice(0, -1), ['--batch', '--fuzz=0', '-p1', '-i'])
          assert.equal(path.basename(source), 'squirrel')
          assert.ok(fs.statSync(args.at(-1)).isFile())
          patches.push(args.at(-1))
        },
      }
      return scopedRequire(name)
    },
  })
  await assert.rejects(build({ directory, electronDist: directory, arch: 'arm64' }), error => error === compiling)
  assert.deepEqual(patches.map(filename => path.basename(filename)), expected)
  assert.deepEqual(evidence.patchOrder, expected)
  assert.equal(evidence.patchSha256, await sha256(patches[0]))
  assert.equal(evidence.overlays[expected.at(-1)], await sha256(patches.at(-1)))
  const [output, source, , manifest] = inputs
  await assert.rejects(stageNativeOverlays(output, source, () => assert.fail(), {
    ...manifest, patchOrder: ['handoff.patch', 'missing.patch', ...expected.slice(1)],
  }), /invalid Squirrel build patch order/)
})
