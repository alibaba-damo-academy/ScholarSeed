// A preparation permit carries the native proof that must be rechecked at publication.
// It never grants permission to install a release.
export function decideUpdateRecovery<T extends object | 'available'>(
  handoff: T | 'pending' | null,
  eligibility: 'rejected' | 'unrejected'
) {
  if (handoff === null)
    return { action: 'hold', errorFallback: 'activation_recovery_required' } as const
  if (handoff === 'pending') return { action: 'hold', errorFallback: 'activation_pending' } as const
  if (eligibility === 'rejected')
    return { action: 'check', errorFallback: 'activation_candidate_changed' } as const
  return { action: 'prepare', handoff } as const
}
