import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import { chromium } from '@playwright/test'
import { createServer, transformWithEsbuild, type Plugin } from 'vite'
import { renderFixture } from '../../../../test-helpers/render.ts'

const ROOT = path.resolve(import.meta.dirname, '../..')
const ENTRY = '\0showcase-layout'
const plugin: Plugin = {
  name: 'showcase-layout',
  resolveId: (source) => (source === 'showcase-layout' ? ENTRY : undefined),
  async load(id) {
    if (id !== ENTRY) return
    const source = `
      import React from 'react'
      import {createRoot} from 'react-dom/client'
      import {I18nextProvider} from 'react-i18next'
      import {createLocalization} from '/@fs/${path.resolve(ROOT, '../../localization/engine.ts')}'
      import {resources} from '/@fs/${path.resolve(ROOT, '../../localization/resources.ts')}'
      import {Showcase} from '/components/examples/Showcase.tsx'
      import {TooltipProvider, Input} from '/components/ui'
      import '/styles.css'
      const localization = createLocalization('en', resources, {report: () => undefined})
      const componentId = new URLSearchParams(location.search).get('component') ?? 'composer'
      createRoot(document.getElementById('root')).render(
        React.createElement(I18nextProvider, {i18n:localization},
          React.createElement(TooltipProvider, null,
            React.createElement(Showcase, {componentId, title:'Preview', description:'Component purpose', code:'sample',
              sample:React.createElement(Input, {'aria-label':'Draft', defaultValue:'Keep this draft'})},
              React.createElement('div', null, 'Usage examples remain below')))))
    `
    return (
      await transformWithEsbuild(source, 'showcase-layout.tsx', {
        loader: 'tsx',
        jsx: 'automatic',
        tsconfigRaw: {},
      })
    ).code
  },
  configureServer(server) {
    server.middlewares.use('/showcase-layout.html', async (_request, response) => {
      response.setHeader('Content-Type', 'text/html')
      response.end(
        await server.transformIndexHtml(
          '/showcase-layout.html',
          '<!doctype html><div id="root"></div><script type="module">import "showcase-layout"</script>'
        )
      )
    })
  },
}

test(
  'Preview follows container width and preserves the component across reflow',
  { timeout: 90_000 },
  async (context) => {
    const fixture = await renderFixture(ROOT, {
      launch: () => chromium.launch({ headless: true, channel: process.env.PLAYWRIGHT_CHANNEL }),
      create: (config) => createServer({ ...config, plugins: [...(config.plugins ?? []), plugin] }),
    })
    context.after(() => fixture.close())
    const page = await fixture.page(context)
    await page.setViewportSize({ width: 1440, height: 1000 })
    for (const component of ['composer', 'conversation-plan', 'project-form']) {
      await page.goto(new URL(`/showcase-layout.html?component=${component}`, fixture.url).href)
      await page.getByRole('textbox', { name: 'Draft', exact: true }).fill('Edited draft')
      for (const width of component === 'composer' ? [1200, 800, 772, 480] : [1200, 800, 799]) {
        await page.locator('#root').evaluate((element, width) => {
          element.style.width = `${width}px`
        }, width)
        const geometry = await page.getByTestId('component-preview-layout').evaluate((layout) => {
          const header = layout.querySelector('header')!
          const stage = layout.querySelector('[data-testid="example-stage"]')!
          const h = header.getBoundingClientRect()
          const s = stage.getBoundingClientRect()
          const css = getComputedStyle(stage)
          return {
            left: h.x,
            top: h.y,
            headerWidth: h.width,
            stageLeft: s.x,
            stageTop: s.y,
            stageWidth: s.width,
            height: s.height,
            padding: css.padding,
            gap: getComputedStyle(header).gap,
            radius: getComputedStyle(stage.closest('[data-testid="component-basic-preview"]')!)
              .borderRadius,
          }
        })
        assert.equal(geometry.padding, '32px')
        assert.equal(geometry.gap, '12px')
        assert.equal(geometry.radius, '12px')
        assert.ok(geometry.height >= 240)
        if (component === 'composer' && width >= 500) {
          assert.equal(geometry.top, geometry.stageTop)
          assert.ok(Math.abs(geometry.headerWidth - geometry.stageWidth) < 1)
          assert.ok(Math.abs(geometry.stageLeft - geometry.left - geometry.headerWidth - 20) < 1)
        } else if (component !== 'composer' && width >= 800) {
          assert.equal(geometry.top, geometry.stageTop)
          assert.ok(geometry.headerWidth >= 280)
          assert.ok(geometry.stageWidth >= 480)
          assert.ok(Math.abs(geometry.stageLeft - geometry.left - geometry.headerWidth - 32) < 1)
          if (width === 1200)
            assert.ok(Math.abs(geometry.headerWidth / geometry.stageWidth - 2 / 3) < 0.01)
        } else {
          assert.ok(geometry.stageTop > geometry.top)
          assert.equal(geometry.headerWidth, width)
          assert.equal(geometry.stageWidth, width)
        }
        assert.equal(
          await page.getByRole('textbox', { name: 'Draft', exact: true }).inputValue(),
          'Edited draft'
        )
      }
    }
  }
)
