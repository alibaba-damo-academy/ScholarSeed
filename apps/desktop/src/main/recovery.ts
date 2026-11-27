type RecoveryOwner = object | 'released'
type SuccessorEligibility = 'rejected' | 'unrejected'
type RecoveryInput<T extends RecoveryOwner, E extends SuccessorEligibility> = {
  owner: T | 'pending' | null
  successorEligibility: E
}
type Hold = {
  action: 'hold'
  errorFallback: 'activation_recovery_required' | 'activation_pending'
}
type Check = { action: 'check'; errorFallback: 'activation_candidate_changed' }
type Prepare<T> = { action: 'prepare'; handoff: T }

// The owner describes the existing native handoff. A released slot needs no
// owner proof. Eligibility describes the candidate we want to prepare next.
export function decideUpdateRecovery<T extends RecoveryOwner, E extends SuccessorEligibility>(
  input: RecoveryInput<T, E>
): Hold | (E extends 'rejected' ? Check : Prepare<T>)
export function decideUpdateRecovery<T extends RecoveryOwner>({
  owner,
  successorEligibility,
}: RecoveryInput<T, SuccessorEligibility>): Hold | Check | Prepare<T> {
  if (owner === null) return { action: 'hold', errorFallback: 'activation_recovery_required' }
  if (owner === 'pending') return { action: 'hold', errorFallback: 'activation_pending' }
  if (successorEligibility === 'rejected')
    return { action: 'check', errorFallback: 'activation_candidate_changed' }
  // Preparation must recheck the proof at publication. It grants no installation authority.
  return { action: 'prepare', handoff: owner }
}
