import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { buildSync } from 'esbuild'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type * as FileIcons from './FileIcon'
import { fileIconKind } from './utils.ts'

test('file names select the available design assets', () => {
  for (const [name, kind] of [
    ['report.PDF', 'pdf'],
    ['slides.pptx', 'ppt'],
    ['paper.docx', 'word'],
    ['data.xlsx', 'excel'],
    ['data.csv', 'excel'],
    ['photo.jpeg', 'image'],
    ['note.md', 'text'],
    ['page.htm', 'html'],
    ['view.tsx', 'tsx'],
    ['movie.mp4', 'mov'],
    ['archive.tar.gz', 'zip'],
    ['code.py', 'html'],
    ['https://host/report.PDF?download=1#page=2', 'pdf'],
    ['Why does X? A study.pdf', 'pdf'],
    ['What is life? #2.pdf', 'pdf'],
    ['C:\\papers\\Q3?.pdf', 'pdf'],
    ['notes #1.md', 'text'],
    ['C:\\folder.pdf\\README', undefined],
    ['folder.pdf/README', undefined],
    ['.pdf', undefined],
    ['README', undefined],
    ['file.', undefined],
    ['unknown.xyz', undefined],
    ['music.MP3', 'music'],
    ['sound.flac', 'music'],
    ['', undefined],
  ] as const)
    assert.equal(fileIconKind(name), kind, name)
})

test('shared file icons render theme-aware assets and preserve literature and outline icons', () => {
  const compiled = buildSync({
    entryPoints: [fileURLToPath(new URL('./FileIcon.tsx', import.meta.url))],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    packages: 'external',
    loader: { '.svg': 'text' },
    jsx: 'transform',
  }).outputFiles[0].text
  const loaded = { exports: {} as typeof FileIcons }
  runInNewContext(compiled, {
    module: loaded,
    exports: loaded.exports,
    require: createRequire(import.meta.url),
  })
  for (const [name, icon] of [
    ['note.txt', 'file-text'],
    ['data.xlsx', 'file-spreadsheet'],
    ['image.png', 'file-image'],
    ['code.json', 'file-code'],
    ['unknown.extension', 'file'],
  ]) {
    const markup = renderToStaticMarkup(
      createElement(loaded.exports.FileFormatIcon, { name, appearance: 'outline' })
    )
    assert.match(markup, new RegExp(`lucide-${icon}(?: |")`))
    assert.doesNotMatch(markup, /<img/)
  }
  for (const extension of [
    'pdf',
    'pptx',
    'docx',
    'xlsx',
    'png',
    'txt',
    'html',
    'tsx',
    'mp4',
    'zip',
    'mp3',
  ]) {
    const markup = renderToStaticMarkup(
      createElement(loaded.exports.FileFormatIcon, {
        name: `file.${extension}`,
        size: 20,
        className: 'consumer-icon',
      })
    )
    assert.match(markup, /<svg[^>]+viewBox=/)
    assert.match(markup, /var\(--vds-file-icon-/)
    assert.doesNotMatch(markup, /<img/)
    assert.match(markup, /width:20px;height:20px/)
    assert.match(markup, /consumer-icon/)
  }
  const directory = renderToStaticMarkup(
    createElement(loaded.exports.FileFormatIcon, { name: 'folder.pdf', kind: 'dir' })
  )
  assert.match(directory, /var\(--vds-file-icon-amber-/)
  assert.notEqual(
    loaded.exports.fileIconForName('folder.pdf', 'dir'),
    loaded.exports.fileIconForName('folder.pdf')
  )
  for (const name of ['README', 'file.xyz', 'file.unknown']) {
    const markup = renderToStaticMarkup(createElement(loaded.exports.fileIconForName(name)))
    assert.doesNotMatch(markup, /<img/)
    assert.match(markup, /var\(--vds-file-icon-blue-/)
    assert.equal(loaded.exports.hasFileFormatAsset(name), true)
    assert.equal(loaded.exports.hasFileFormatAsset(name, 'file', 'literature'), false)
  }
  const literature = renderToStaticMarkup(
    createElement(loaded.exports.FileFormatIcon, {
      name: '',
      source: 'literature',
      size: 16,
      strokeWidth: 1.8,
    })
  )
  assert.match(literature, /lucide-book-open-text/)
  assert.match(literature, /stroke-width="1.5"/)
  assert.match(literature, /width:16px;height:16px/)
  assert.match(
    renderToStaticMarkup(
      createElement(loaded.exports.FileFormatIcon, { name: 'paper.pdf', source: 'literature' })
    ),
    /var\(--vds-file-icon-red-/
  )
  assert.equal(
    loaded.exports.fileIconForName('paper.pdf', 'file', 'literature'),
    loaded.exports.fileIconForName('one.pdf')
  )
  assert.equal(loaded.exports.fileIconForName('one.pdf'), loaded.exports.fileIconForName('two.PDF'))
  const repeated = renderToStaticMarkup(
    createElement(
      'div',
      null,
      createElement(loaded.exports.FileFormatIcon, { name: 'one.pdf' }),
      createElement(loaded.exports.FileFormatIcon, { name: 'two.pdf' })
    )
  )
  const ids = [...repeated.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1])
  assert.equal(ids.length, 2)
  assert.equal(new Set(ids).size, ids.length)
  for (const id of ids) assert.ok(repeated.includes(`url(#${id})`))
})
