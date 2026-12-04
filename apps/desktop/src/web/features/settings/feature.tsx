import { legacySettingsPages } from '../../components/business/AccountPanel'
import type { FeatureModule } from '../../contracts/features'
import { settingsWorkbenchTools } from './tools'

export function settingsFeature(): FeatureModule {
  return {
    id: 'settings',
    settingsPages: legacySettingsPages,
    workbenchTools: settingsWorkbenchTools,
  }
}
