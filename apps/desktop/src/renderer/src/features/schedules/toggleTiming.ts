import { API_DIAGNOSTIC_HEADER } from '../../../../requests'

/** Correlates a user toggle with the existing server HTTP latency diagnostics. */
export class ScheduleToggleTiming {
  readonly requestId = crypto.randomUUID().replaceAll('-', '')
  readonly headers = { [API_DIAGNOSTIC_HEADER]: this.requestId }
  private readonly started = performance.now()
  private previous = this.started

  constructor(enabled: boolean, revision: number, eventTime?: number) {
    this.mark('toggle_clicked', {
      enabled,
      revision,
      ...(eventTime !== undefined ? { event_dispatch_ms: this.started - eventTime } : {}),
    })
  }

  mark(event: string, fields: Record<string, number | boolean | string> = {}): void {
    const now = performance.now()
    try {
      console.info(
        '[schedule-toggle-latency]',
        JSON.stringify({
          event,
          request_id: this.requestId,
          timestamp_ms: Date.now(),
          elapsed_ms: Math.round((now - this.started) * 100) / 100,
          stage_ms: Math.round((now - this.previous) * 100) / 100,
          ...fields,
        })
      )
    } catch {
      // Diagnostics must not change save behavior.
    }
    this.previous = now
  }
}
