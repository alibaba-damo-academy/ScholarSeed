import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { chromium, expect } from '@playwright/test'
import { build } from 'esbuild'
import postcss from 'postcss'
import tailwindcss from '@tailwindcss/postcss'

const DESKTOP = fileURLToPath(new URL('../../../../../', import.meta.url))

test('interest removal fades labels without shrinking them and remains keyboard accessible', async () => {
  const bundle = await build({
    stdin: {
      resolveDir: DESKTOP,
      loader: 'tsx',
      contents: `
        import React, { useState } from 'react'
        import { createRoot } from 'react-dom/client'
        import { Interests } from './src/renderer/src/features/literature/Interests'
        function App() {
          const [items, setItems] = useState(['Deep learning', 'Language models'].map(id => ({ id, label: {zh: id, en: id}, paperIds: [] })))
          return <Interests items={items} language="en" onAdd={() => {}}
            onRemove={id => setItems(items.filter(item => item.id !== id))} />
        }
        createRoot(document.getElementById('root')).render(<App />)
      `,
    },
    bundle: true,
    write: false,
    platform: 'browser',
    format: 'iife',
    jsx: 'automatic',
    define: { 'import.meta.env.DEV': 'false' },
    loader: { '.css': 'empty', '.png': 'dataurl', '.svg': 'dataurl', '.webp': 'dataurl' },
    plugins: [
      {
        name: 'interest-translations',
        setup(builder) {
          builder.onResolve({ filter: /^react-i18next$/ }, () => ({
            path: 'i18n',
            namespace: 'fixture',
          }))
          builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
            loader: 'js',
            contents:
              'export const useTranslation = () => ({ t: (key, values) => values?.topic ? "Remove " + values.topic : key })',
          }))
        },
      },
    ],
  })
  const stylesheet = join(DESKTOP, 'src/renderer/src/styles.css')
  const compiled = await postcss([tailwindcss({ base: join(DESKTOP, 'src/renderer') })]).process(
    readFileSync(stylesheet, 'utf8'),
    { from: stylesheet }
  )
  const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL })
  try {
    const page = await browser.newPage()
    await page.setContent('<div id="root"></div>')
    await page.addStyleTag({ content: compiled.css })
    await page.addScriptTag({ content: bundle.outputFiles[0].text })
    const group = page.getByRole('group')
    const remove = group.getByRole('button', { name: 'Remove Deep learning', exact: true })
    const tag = remove.locator('..')
    const label = tag.locator(':scope > span')
    const width = await label.evaluate((element) => element.getBoundingClientRect().width)
    for (const theme of ['light', 'dark']) {
      await page.evaluate((theme) => (document.documentElement.dataset.theme = theme), theme)
      await tag.hover()
      assert.equal(await label.evaluate((element) => element.getBoundingClientRect().width), width)
      await expect(label).toHaveCSS('text-overflow', 'clip')
      assert.notEqual(
        await label.evaluate((element) => getComputedStyle(element).maskImage),
        'none'
      )
      assert.notEqual(
        await tag.evaluate((element) => getComputedStyle(element).backgroundImage),
        'none'
      )
      await expect(remove).toHaveCSS('opacity', '1')
      await page.mouse.move(0, 0)
      await expect(label).toHaveCSS('mask-image', 'none')
    }
    await remove.focus()
    assert.notEqual(await label.evaluate((element) => getComputedStyle(element).maskImage), 'none')
    await remove.press('Enter')
    await expect(remove).toHaveCount(0)
    await expect(
      group.getByRole('button', { name: 'Remove Language models', exact: true })
    ).toBeVisible()
    await group.getByRole('button', { name: 'Remove Language models', exact: true }).click()
    await expect(group.getByRole('button')).toHaveCount(1)
  } finally {
    await browser.close()
  }
})
