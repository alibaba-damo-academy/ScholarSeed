import type { FeatureModule } from '../../contracts/features'
import { useApp } from '../../store'
import { GlobalSearch } from './GlobalSearch'

function SearchSurface() {
  const { state } = useApp()
  return state.globalSearchOpen ? <GlobalSearch /> : null
}

export function searchFeature(): FeatureModule {
  return {
    id: 'search',
    globalSurfaces: [{ id: 'global-search', scope: 'workbench', render: () => <SearchSurface /> }],
  }
}
