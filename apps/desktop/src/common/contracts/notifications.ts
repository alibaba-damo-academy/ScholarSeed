import type { AttentionSnapshot } from './attention.ts'

export const NOTIFICATION_PATH = '/api/serve/notifications/events'
export const NOTIFICATION_CHANNEL = 'scholarseed:notification-state'
export const NOTIFICATION_SYNC_CHANNEL = 'scholarseed:notification-sync'
export const ATTENTION_STATE_CHANNEL = 'scholarseed:attention-state'
export const NOTIFICATION_TOPICS = [
  'attention',
  'sessions',
  'projects',
  'records',
  'literature',
  'resources',
] as const
export type NotificationTopic = (typeof NOTIFICATION_TOPICS)[number]
export interface NotificationFrame {
  instanceId: string
  reset: boolean
  changes: Array<{ topic: NotificationTopic; subject: string; fileEvent?: true }>
}
export interface NotificationBridge {
  onChange(callback: (frame: NotificationFrame) => void): () => void
  onAttention(callback: (snapshot: AttentionSnapshot | null) => void): () => void
  sync(): Promise<void>
}

export function notificationFrame(event: string, value: unknown): NotificationFrame {
  const data = value as { instance_id?: unknown; changes?: unknown }
  if (
    !data ||
    typeof data.instance_id !== 'string' ||
    !data.instance_id ||
    !Array.isArray(data.changes) ||
    !['ready', 'changed'].includes(event)
  )
    throw new Error('Invalid notification frame')
  const changes = data.changes.map((entry: unknown) => {
    const item = entry as { topic?: NotificationTopic; subject?: unknown; file_event?: unknown }
    if (
      !item ||
      !NOTIFICATION_TOPICS.includes(item.topic as NotificationTopic) ||
      typeof item.subject !== 'string'
    )
      throw new Error('Invalid notification change')
    return {
      topic: item.topic as NotificationTopic,
      subject: item.subject,
      ...(item.file_event === true ? { fileEvent: true as const } : {}),
    }
  })
  return { instanceId: data.instance_id, reset: event === 'ready', changes }
}
