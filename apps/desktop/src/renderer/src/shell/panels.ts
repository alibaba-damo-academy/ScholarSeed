import { featureRegistry } from '../app/composition'

export function modulePanelForView(view: string) {
  return featureRegistry.panels.find((entry) => entry.route === view && entry.slot === 'module')
}
