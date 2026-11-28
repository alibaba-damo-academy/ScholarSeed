export interface PreparationPublication {
  publish(operation: () => void): boolean
}

export type MacRestartReadiness = 'ready' | 'ineligible' | 'probe-unavailable' | 'invalid'

export function macRestartFailure(
  status: Exclude<MacRestartReadiness, 'ready'>,
  { committed, shutdown }: { committed: boolean; shutdown: boolean }
) {
  if (status === 'probe-unavailable' && !shutdown) return 'preparation_probe_unavailable'
  if (!committed) return 'preparation_failed'
  if (!shutdown || status === 'ineligible') return 'preparation_restart_required'
  return 'activation_recovery_required'
}

type RecoveryOwner = PreparationPublication | 'retained' | 'released'
type SuccessorEligibility = 'rejected' | 'unrejected'
type RecoveryInput<T extends RecoveryOwner, E extends SuccessorEligibility> = {
  owner: T | 'pending' | 'probe-unavailable' | null
  successorEligibility: E
}
type Hold = {
  action: 'hold'
  errorFallback:
    'activation_recovery_required' | 'activation_pending' | 'preparation_probe_unavailable'
}
type Check = { action: 'check'; errorFallback: 'activation_candidate_changed' }
type Prepare<T extends RecoveryOwner> = T extends PreparationPublication
  ? { action: 'prepare'; handoff: T }
  : { action: 'prepare' }

// The owner describes the existing native handoff. A released slot needs no
// owner proof. Eligibility describes the candidate we want to prepare next.
export function decideUpdateRecovery<T extends RecoveryOwner, E extends SuccessorEligibility>(
  input: RecoveryInput<T, E>
): Hold | (E extends 'rejected' ? Check : Prepare<T>)
export function decideUpdateRecovery({
  owner,
  successorEligibility,
}: RecoveryInput<RecoveryOwner, SuccessorEligibility>): Hold | Check | Prepare<RecoveryOwner> {
  if (owner === null) return { action: 'hold', errorFallback: 'activation_recovery_required' }
  if (owner === 'pending') return { action: 'hold', errorFallback: 'activation_pending' }
  if (owner === 'probe-unavailable')
    return { action: 'hold', errorFallback: 'preparation_probe_unavailable' }
  if (successorEligibility === 'rejected')
    return { action: 'check', errorFallback: 'activation_candidate_changed' }
  if (owner === 'released' || owner === 'retained') return { action: 'prepare' }
  // Preparation must recheck the proof at publication. It grants no installation authority.
  return { action: 'prepare', handoff: owner }
}
