import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { installationFromImage } from './repairimage.ts'

test(
  'only the image layout or a translocated copy locates the canonical installed app',
  {
    skip: process.platform !== 'darwin',
  },
  (t) => {
    const root = mkdtempSync(join(realpathSync(tmpdir()), 'repair-image-'))
    t.after(() => rmSync(root, { recursive: true, force: true }))
    const applications = join(root, 'Applications')
    const image = join(root, 'volume')
    const copy = join(image, 'ScholarSeed.app')
    const installed = join(applications, 'ScholarSeed.app')
    const relocated = join(
      root,
      'AppTranslocation',
      'abcf274c-c5fd-4c96-8b95-171e93609646',
      'd',
      'ScholarSeed.app'
    )
    const fromVolume = (bundle: string) =>
      installationFromImage(bundle, applications, (directory) =>
        directory === image || directory === dirname(relocated) ? 2 : 1
      )
    mkdirSync(copy, { recursive: true })
    mkdirSync(applications)
    assert.equal(fromVolume(copy), null)
    symlinkSync(applications, join(image, 'Applications'))
    assert.equal(fromVolume(copy), null)
    mkdirSync(installed)
    assert.equal(installationFromImage(copy, applications), null)
    assert.equal(fromVolume(copy), installed)
    assert.equal(installationFromImage(installed, applications), null)
    mkdirSync(relocated, { recursive: true })
    assert.equal(installationFromImage(relocated, applications), null)
    assert.equal(fromVolume(relocated), installed)
    assert.equal(
      installationFromImage(
        join(root, 'AppTranslocation', 'unrelated', 'd', 'ScholarSeed.app'),
        applications
      ),
      null
    )
    rmSync(installed, { recursive: true })
    symlinkSync(copy, installed)
    assert.equal(fromVolume(copy), null)
  }
)
