import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import * as React from 'react'
import { transformSync } from 'esbuild'

import { createAvailabilityPolicy } from '../../../app/policy.ts'
import type { ViewerPlugin } from '../../../contracts/features.ts'
import * as tabs from '../tabs.ts'

const compiled = transformSync(readFileSync(new URL('../Workbench.tsx', import.meta.url), 'utf8'), {
  loader: 'tsx',
  format: 'cjs',
}).code

const standalone: tabs.WorkbenchTab = {
  id: 'standalone',
  kind: 'review',
  title: 'Standalone',
  closable: true,
}
const dockPage = tabs.projectExplorerTab('project', 'Explorer')
const renderViewer = () => React.createElement('viewer')

function renderWorkbench(viewer?: ViewerPlugin, page = dockPage) {
  const state = {
    activeTab: standalone.id,
    tabs: [standalone, page],
    homeSelectedProjectId: 'project',
    mainView: 'resource',
    workbenchLayout: { open: true },
  }
  const viewers = new Map<string, ViewerPlugin>([
    ['explorer', { kind: 'explorer', dockable: true, render: renderViewer }],
  ])
  if (viewer) viewers.set(viewer.kind, viewer)
  const dependencies: Record<string, unknown> = {
    react: { ...React, useEffect: () => {}, useLayoutEffect: () => {} },
    'react-i18next': {
      useTranslation: () => ({
        t: (key: string, props?: { kind: string }) => (props ? `${key}:${props.kind}` : key),
      }),
    },
    '../../contracts/viewers': { useViewerQuery: () => (kind: string) => viewers.get(kind) },
    '../../app/policy': { availabilityPolicy: createAvailabilityPolicy(true) },
    '../../store': { useApp: () => ({ state, set: () => {} }) },
    '../../shell/Pending': { Pending: 'unavailable-viewer' },
    './Dock': { DocumentDock: 'document-dock' },
    './tabs': tabs,
    './workspace': {
      useDocumentWorkspace: () => ({ tabs: {} }),
      useWorkspaceController: () => ({}),
    },
  }
  const loaded = {
    exports: {} as { Workbench: () => React.ReactElement<{ children: React.ReactNode }> },
  }
  runInNewContext(compiled, {
    module: loaded,
    exports: loaded.exports,
    require: (name: string) => {
      assert.ok(name in dependencies, `Unexpected dependency: ${name}`)
      return dependencies[name]
    },
  })
  return React.Children.toArray(loaded.exports.Workbench().props.children).filter(
    React.isValidElement
  )
}

test('a standalone viewer may retain the hidden dock only while a dockable page is visible', () => {
  const viewer: ViewerPlugin = {
    kind: standalone.kind,
    render: renderViewer,
    retainDocumentDock: true,
  }
  const visible = renderWorkbench(viewer)
  assert.deepEqual(
    visible.map((element) => element.type),
    ['document-dock', 'viewer']
  )
  assert.deepEqual(visible[0]?.props, { hidden: true })
  const otherView = renderWorkbench(viewer, {
    ...dockPage,
    navigationView: 'literature',
  })
  assert.deepEqual(
    otherView.map((element) => element.type),
    ['viewer']
  )
})

test('undeclared retention and an unknown viewer do not keep the dock mounted', () => {
  assert.deepEqual(
    renderWorkbench({ kind: standalone.kind, render: renderViewer }).map((element) => element.type),
    ['viewer']
  )
  const fallback = renderWorkbench()
  assert.deepEqual(
    fallback.map((element) => element.type),
    ['unavailable-viewer']
  )
  assert.deepEqual(fallback[0]?.props, {
    feature: 'unavailable.tab',
    owner: 'unavailable.workspace',
    detail: 'unavailable.viewer:review',
  })
})
