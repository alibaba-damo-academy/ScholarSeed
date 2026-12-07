import type { ProjectRef } from '../../../contracts/content.ts'

export interface PreviewProject extends ProjectRef {
  created_at: number
  description?: string
  pinned?: boolean
}
