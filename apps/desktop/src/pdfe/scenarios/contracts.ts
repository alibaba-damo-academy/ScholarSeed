import type { RendererPreferences } from '../../preferences.ts'
import type { AccountSettingsPage } from '../../navigation.ts'
import type { PreviewDeveloperPolicy } from '../../renderer/src/features/settings/scenarios/keys.ts'
import type { PreviewConversationPolicy } from '../../renderer/src/features/assistant/scenarios/conversation.ts'
import type { PreviewLiteraturePolicy } from '../../renderer/src/features/literature/scenarios/library.ts'
import type { PreviewArchivePolicy } from '../../renderer/src/features/project/scenarios/policies.ts'
import type { PreviewBrowserPolicy } from '../../renderer/src/features/browser/scenarios/browser.ts'
import type { PreviewArtifactPolicy } from '../../renderer/src/features/assistant/scenarios/publications.ts'
import type { PreviewStoragePolicy } from '../bridge/directory.ts'
import type { PreviewBrowsingPolicy } from '../../renderer/src/features/project/scenarios/listing.ts'
import type {
  PreviewSchedulePolicy,
  PreviewScheduleRecommendations,
} from '../../renderer/src/features/schedules/scenarios/examples.ts'
import type { PROJECT_SEARCH_SCENARIO } from '../../renderer/src/features/search/scenarios/index.ts'
import type { PreviewHomePolicy } from '../../renderer/src/features/home/scenarios/home.ts'
import type zh from '../console/locales/zh.json'

export type PreviewTarget = NonNullable<RendererPreferences['lastLocation']>
export type PreviewAvailability = 'pending' | 'hidden' | 'native-only'
export type PreviewImplementation = 'surface' | 'alias' | 'placeholder'

export interface PreviewScenario {
  readonly developmentStage?:
    'prototypeComplete' | 'designComplete' | 'developmentComplete' | 'reviewComplete'
  readonly feature?: string
  readonly expectedKeys?: readonly (keyof typeof zh)[]
  readonly limitationKeys?: readonly (keyof typeof zh)[]
  readonly section?: 'areaDaily' | 'areaBoundaries' | 'areaRecovery'
  readonly group?: 'homeRegularGroup' | 'homeProjectBoundaryGroup' | 'homeTaskBoundaryGroup'
  readonly aliasOf?: string
  readonly capabilityKeys?: readonly (keyof typeof zh)[]
  readonly titleKey?: keyof typeof zh
  readonly home?: PreviewHomePolicy
  readonly target?: PreviewTarget
  readonly id: string
  readonly title: string
  readonly states: readonly string[]
  readonly expected: readonly string[]
  readonly limitations: readonly string[]
  readonly status: 'unverified'
  readonly simulation?: {
    readonly memory?: 'sample' | 'empty' | 'review'
    readonly projectSearch?: typeof PROJECT_SEARCH_SCENARIO.sample
    readonly schedules?: PreviewSchedulePolicy
    readonly scheduleRecommendations?: PreviewScheduleRecommendations
    readonly paperDiscovery?: true
    readonly personalizedDiscovery?: true
    readonly artifacts?: PreviewArtifactPolicy
    readonly browser?: PreviewBrowserPolicy
    readonly literature?: PreviewLiteraturePolicy
    readonly conversation?: PreviewConversationPolicy
    readonly developer?: PreviewDeveloperPolicy
    readonly archives?: PreviewArchivePolicy
    readonly projectCreation?: 'fail-once'
    readonly feedback?: 'failed' | 'rate-limited'
    readonly versionHistory?: 'sample-change'
    readonly reviewBatch?: 'pending' | 'fail-once' | 'conflict'
    readonly close?: 'success' | 'delayed' | 'fail-once'
    readonly permissions?: 'normal' | 'delayed' | 'failed'
    readonly literatureSearch?: 'results'
    readonly account?: 'ready' | 'delayed' | 'failed' | 'anonymous' | 'no-base'
    readonly contentRead?: { readonly mode: 'delayed' | 'failed' | 'fail-once' }
    readonly browsing?: PreviewBrowsingPolicy
    readonly storage?: PreviewStoragePolicy
    readonly fileSettings?: { readonly write: 'normal' | 'delayed' | 'fail-once' }
    readonly modelProfiles?: { readonly read: 'sample' | 'empty' | 'delayed' | 'failed' }
    readonly mcp?: {
      readonly read: 'normal' | 'delayed' | 'failed'
      readonly write: 'normal' | 'delayed' | 'fail-once'
    }
  }
}

export interface PreviewPage {
  readonly navigationGroup?: 'dialogs'
  readonly navigationCollection?: { readonly id: string; readonly titleKey: keyof typeof zh }
  readonly dialogOrigin?: {
    readonly pageId: string
    readonly sceneId: string
    readonly kind: 'modal' | 'confirmation'
  }
  readonly navigation?:
    | 'hidden'
    | { readonly parentPage: string; readonly section: NonNullable<PreviewScenario['section']> }
  readonly entryInstructionKeys?: readonly (keyof typeof zh)[]
  readonly titleKey?: keyof typeof zh
  readonly pendingStates?: readonly string[]
  readonly isolationKey?:
    'hiddenSettingsScope' | 'browserSurfaceScope' | 'rendererDemo' | 'componentsDemoScope'
  readonly id: string
  readonly title: string
  readonly owner: string
  readonly source: string
  readonly entry: string
  readonly entryInstructions?: readonly string[]
  readonly launch?: { readonly kind: 'components' }
  readonly category: 'page' | 'settings' | 'viewer' | 'surface' | 'development'
  readonly availability: PreviewAvailability
  readonly implementation: PreviewImplementation
  readonly aliasOf?: string
  readonly requirementSource: string
  readonly target: PreviewTarget | null
  readonly host?:
    | { readonly kind: 'settings'; readonly page: AccountSettingsPage }
    | { readonly kind: 'close' | 'error' | 'browser' }
  readonly scenarios: readonly PreviewScenario[]
}
