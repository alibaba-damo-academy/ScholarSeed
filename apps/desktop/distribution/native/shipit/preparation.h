#import <Foundation/Foundation.h>

// Stable refusal reasons for read-only retry inspection.
extern NSString * const SSPreparationRetryDomain;
typedef NS_ENUM(NSInteger, SSPreparationRetryReason) {
    SSPreparationOtherRequest = 1,
    SSPreparationMissingPublication,
};

// The installer holds SSCleanupOpen's lock as well for the complete lifecycle.
BOOL SSPreparationOpen(NSString *label, NSError **error);
BOOL SSPreparationOpenForRequest(NSString *label, NSDictionary *binding, NSError **error);
BOOL SSPreparationOpenDirectory(NSString *directory, NSError **error);
BOOL SSPreparationOpenExistingDirectory(NSString *directory, NSError **error);
// Explicit maintenance only: caller holds native/data locks and a stopped-job
// barrier, and has durably archived the exact journal and native request.
BOOL SSPreparationRetireRequest(NSDictionary *entry, NSError **error);
BOOL SSPreparationOpenMaintenanceDirectory(NSString *directory, NSError **error);
int SSPreparationUncertaintyCode(void);
typedef NS_ENUM(NSInteger, SSPreparationActivity) {
    SSPreparationActivityUnknown = -1,
    SSPreparationActivityActive = 0,
    SSPreparationActivityAbsent = 1,
};
NSDictionary *SSPreparationRetirementSnapshot(NSURL *source, NSURL *target, NSDictionary *binding,
    NSURL *state, NSDictionary *expected, SSPreparationActivity (^activity)(void), NSError **error);
BOOL SSPreparationRetirementRepair(NSURL *source, NSURL *target, NSDictionary *binding, NSURL *state,
    NSDictionary *expected, SSPreparationActivity (^activity)(void), BOOL (^verify)(NSError **), NSError **error);
BOOL SSPreparationArchiveSnapshot(NSDictionary *proof, NSError **error);
NSDictionary *SSPreparationFailureSnapshot(NSURL *source, NSURL *target, NSDictionary *binding,
    NSURL *state, SSPreparationActivity (^activity)(void), NSError **error);
NSDictionary *SSPreparationRetrySnapshot(NSURL *source, NSURL *target, NSDictionary *binding,
    NSURL *state, SSPreparationActivity (^activity)(void), NSError **error);
// Prepare before waiting for termination. Reuse does not replace signature validation.
NSURL *SSPreparationCopy(NSURL *source, NSURL *target, NSDictionary *binding, NSError **error);
// After a bound candidate fails signature verification during this ownership
// operation, copy its original source once. The installer must verify the result.
NSURL *SSPreparationRebuildCandidate(NSURL *source, NSURL *target, NSDictionary *binding, NSURL *candidate, NSError **error);
BOOL SSPreparationValidate(NSURL *source, NSURL *target, NSDictionary *binding, NSURL *candidate, NSError **error);
// A waiting helper exposes only a read-only check of its own prepared candidate.
FOUNDATION_EXPORT NSString *const SSPreparationWitnessDirectory;
dispatch_block_t SSPreparationWatch(NSURL *source, NSURL *target, NSDictionary *binding, NSURL *candidate, NSString *socketDirectory, NSError **error);
typedef NS_ENUM(NSInteger, SSPreparationProof) {
    SSPreparationProofUnavailable,
    SSPreparationProofReady,
    SSPreparationProofInvalid,
};
SSPreparationProof SSPreparationPrivilegedProof(NSDictionary *scope);
// A fresh file-security read may avoid rewriting already-normalized metadata.
BOOL SSPreparationFileSecurityMatches(CFFileSecurityRef security);
// Persist intent before any ownership mutation; an interrupted intent can only fail.
BOOL SSPreparationBeginOwnership(NSURL *source, NSURL *target, NSDictionary *binding, NSURL *candidate, NSError **error);
// Called only after the installer's ownership operation and signature check.
// Rebase owners, never the request, parent, bundle or Contents inode identities.
BOOL SSPreparationAcceptOwnership(NSURL *source, NSURL *target, NSDictionary *binding, NSURL *candidate, NSError **error);
typedef NS_ENUM(NSInteger, SSPreparationFailure) {
    SSPreparationFailureInvalid = -1,
    SSPreparationFailureNone = 0,
    SSPreparationFailureRestored = 1,
};
BOOL SSPreparationRecordFailure(NSURL *source, NSURL *actualTarget, NSDictionary *binding, NSInteger code, NSError **error);
SSPreparationFailure SSPreparationRecoverFailure(NSURL *source, NSURL *target, NSDictionary *binding, NSInteger *code, NSError **error);
BOOL SSPreparationReconcile(NSURL *source, NSURL *target, NSDictionary *binding,
    BOOL (^verify)(NSError **error), NSError **error);
NSDictionary *SSPreparationOrphanSnapshot(NSURL *source, NSURL *target, NSDictionary *binding,
    NSURL *state, NSDictionary *expected, SSPreparationActivity (^activity)(void), NSError **error);
NSDictionary *SSPreparationOrphanPlan(NSURL *source, NSURL *target, NSDictionary *binding, NSURL *state, NSError **error);
BOOL SSPreparationRepair(NSURL *source, NSURL *target, NSDictionary *binding, NSURL *state,
    NSDictionary *expected, SSPreparationActivity (^activity)(void), BOOL (^verify)(NSError **error), NSError **error);
// Publish terminal evidence before invoking the existing native launch protocol.
// A successful launch is durable; callbacks never grant installation authority.
BOOL SSPreparationFinishFailure(NSURL *source, NSURL *target, NSDictionary *binding, BOOL authorized,
    BOOL (^running)(void), BOOL (^launch)(void), NSError **error);
BOOL SSPreparationAbandon(NSURL *source, NSURL *target, NSDictionary *binding,
    NSDictionary *snapshot, SSPreparationActivity (^activity)(void), NSDictionary *(^verify)(NSError **), NSError **error);
BOOL SSPreparationAbandonScopeMatches(NSDictionary *previous, NSDictionary *current);
NSDictionary *SSPreparationAbandonSnapshot(NSString *directory, NSURL *source, NSURL *target,
    NSDictionary *binding, BOOL allowMissingCandidate, NSError **error);
BOOL SSPreparationRetire(NSURL *source, NSURL *target, NSError **error);
void SSPreparationClose(void);
BOOL SSPreparationCloseChecked(NSError **error);
