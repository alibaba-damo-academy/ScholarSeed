import type { FeatureModule } from '../../contracts/features'
import { ProjectSearchAction, SearchSurface, TopBarSearchAction } from './Contribution'

export function searchFeature(): FeatureModule {
  return {
    id: 'search',
    panels: [
      {
        key: 'project-search',
        slot: 'project-action',
        title: (i18n) => i18n.getFixedT(null, 'shell')('chrome.search'),
        render: () => <ProjectSearchAction />,
      },
      {
        key: 'topbar-search',
        slot: 'topbar-action',
        title: (i18n) => i18n.getFixedT(null, 'shell')('chrome.search'),
        render: () => <TopBarSearchAction />,
      },
    ],
    globalSurfaces: [{ id: 'global-search', scope: 'workbench', render: () => <SearchSurface /> }],
  }
}
