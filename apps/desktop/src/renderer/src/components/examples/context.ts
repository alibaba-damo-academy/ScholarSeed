import { createContext, type ReactNode } from 'react'

export const AtomicInstanceContext = createContext<string | null>(null)
export const ExampleResetTargetContext = createContext<HTMLElement | null>(null)

export const ExampleNavigationContext = createContext<{
  category: string
  title: string
  heading: string
  initialExample: string
  onSelect?: (id: string) => void
  renderOverview?: (onSelect: (id: string) => void, sample: (id: string) => ReactNode) => ReactNode
  description?: (id: string) => string
  overviewLabel?: string
  usageLabel?: string
  renderToolbar?: (activeId: string, onSelect: (id: string) => void) => ReactNode
  renderReference?: (id: string, usage?: () => string[], code?: string) => ReactNode
  writeCode?: (text: string) => Promise<void>
  renderDirectoryHeader?: () => ReactNode
  renderDirectory: (activeId: string, onSelect: (id: string) => void) => ReactNode
} | null>(null)
