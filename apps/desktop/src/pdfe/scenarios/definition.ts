import type { AccountSettingsPage, MainView } from '../../common/contracts/navigation.ts'
import { PREVIEW_PROJECT_ID, PREVIEW_SESSION_ID } from '../constants.ts'
import { PREVIEW_DOCUMENTS } from '../../web/features/workbench/scenarios/documents.ts'
import zh from '../console/locales/zh.json' with { type: 'json' }
import type { PreviewScenario, PreviewTarget } from './contracts.ts'

const UNVERIFIED = 'unverified'
const MOCK_LIMITATION = '仅验证模拟响应的 UI 消费，不证明真实服务、模型、工具或持久化行为。'
const PENDING_LIMITATION = '目录登记不代表场景已接入；须由消费测试及真实预览证据确认。'

export function location(
  view: MainView,
  settingsPage: AccountSettingsPage | null = null
): PreviewTarget {
  return {
    view,
    projectId: null,
    sessionId: null,
    sessionProjectId: null,
    settingsPage,
    browserSettingsSection: settingsPage === 'browser' ? 'overview' : null,
    aiPanelOpen: false,
    aiPanelCover: false,
    target: null,
  }
}

export function projectConversationLocation(): PreviewTarget {
  return {
    ...location('resource'),
    projectId: PREVIEW_PROJECT_ID,
    sessionId: PREVIEW_SESSION_ID,
    sessionProjectId: PREVIEW_PROJECT_ID,
    aiPanelOpen: true,
  }
}

export function sampleDocument(kind: string): PreviewTarget | null {
  const sample = PREVIEW_DOCUMENTS.find((document) => document.viewer === kind)
  if (!sample) return null
  return {
    ...location('resource'),
    projectId: PREVIEW_PROJECT_ID,
    target: {
      kind: 'document',
      source: { kind: 'project', project: PREVIEW_PROJECT_ID, path: sample.path },
      viewKind: sample.viewKind,
      title: sample.path,
    },
  }
}

export function scenario(
  id: string,
  title: string,
  states: readonly string[],
  expected: readonly string[],
  limitations: readonly string[] = []
): PreviewScenario {
  return {
    id,
    title,
    states,
    expected,
    limitations: [MOCK_LIMITATION, PENDING_LIMITATION, ...limitations],
    status: UNVERIFIED,
  }
}

export function homeScenario(
  id: string,
  title: string,
  states: readonly string[],
  expectedKeys: readonly (keyof typeof zh)[],
  extraLimitations: readonly (keyof typeof zh)[] = []
): PreviewScenario {
  const limitationKeys = ['mockLimitation', 'registrationLimitation', ...extraLimitations] as const
  return {
    id,
    title,
    states,
    expectedKeys,
    limitationKeys,
    expected: expectedKeys.map((key) => zh[key]),
    limitations: limitationKeys.map((key) => zh[key]),
    status: UNVERIFIED,
  }
}
