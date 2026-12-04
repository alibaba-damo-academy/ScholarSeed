import { createContext, useContext } from 'react'
import type { DocumentContributions, ViewerQuery } from './features'

export const ViewerQueryContext = createContext<ViewerQuery>(() => undefined)

export const DocumentContributionsContext = createContext<DocumentContributions>({
  toolbarItems: [],
  panels: [],
})

export function useViewerQuery(): ViewerQuery {
  return useContext(ViewerQueryContext)
}
