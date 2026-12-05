#import <Foundation/Foundation.h>

typedef NS_ENUM(NSInteger, SSReadinessState) {
    SSReadinessFailed = -1,
    SSReadinessPending = 0,
    SSReadinessReady = 1,
};

// Inspect the held descriptor. An unsupported or unreadable ACL cannot qualify a receipt.
BOOL SSReadinessFileHasNoACL(int fd);
int SSReadinessOpenPrivateDraft(int directory, const char *name);

// Scheduling acknowledgement only. Never grants permission to install or skip
// ShipIt's private preparation journal, recovery checks or signature validation.
BOOL SSReadinessPublish(NSURL *source, NSURL *target, BOOL success, NSInteger code, NSError **error);
NSInteger SSReadinessRead(NSURL *source, NSURL *target, NSError **error);
BOOL SSReadinessFailedRequest(NSURL *source, NSURL *target);
BOOL SSReadinessPublishBound(NSURL *source, NSURL *target, NSDictionary *binding, BOOL success, NSInteger code, NSError **error);
// Publish a denial qualified by the helper that owns the terminal preparation journal.
BOOL SSReadinessPublishOwnerFailure(NSURL *source, NSURL *target, NSDictionary *binding, NSInteger code,
    NSDictionary *sourceCapture, NSDictionary *targetCapture, NSString *candidate, NSDictionary *state, NSError **error);
// A waiting helper may reuse only the original acknowledgement for this exact private copy.
BOOL SSReadinessPublishWitness(NSURL *source, NSURL *target, NSDictionary *binding, NSString *preparation, NSError **error);
// Cancellation requires preparation captures with path, parent, item and contents; all three
// identities carry dev, ino and uid. Only these cancellations use acknowledgement schema 2.
BOOL SSReadinessPublishCancellation(NSURL *source, NSURL *target, NSDictionary *binding,
    NSDictionary *expectedSource, NSDictionary *expectedTarget, NSError **error);
// Preserve the exact prior receipt through a remount and a crash between journal and receipt publication.
BOOL SSReadinessCapturePredecessor(NSURL *source, NSDictionary *publication, NSString *previousDigest, NSString **digest, NSError **error);
BOOL SSReadinessRepublishCancellation(NSURL *source, NSURL *target, NSDictionary *binding,
    NSDictionary *expectedSource, NSDictionary *expectedTarget, NSString *previousDigest, NSError **error);
NSInteger SSReadinessReadBound(NSURL *source, NSURL *target, NSDictionary *binding, NSError **error);
BOOL SSReadinessFailedRequestBound(NSURL *source, NSURL *target, NSDictionary *binding);
// Ordinary journal recovery accepts only a plain bound failure. An ownerFailure
// receipt requires the separate root descriptor, request-state and process checks.
NSDictionary *SSReadinessFailureSnapshot(NSURL *source, NSURL *target, NSDictionary *binding, NSInteger code, BOOL *missing, NSError **error);
BOOL SSReadinessRemove(NSURL *source, NSError **error);
BOOL SSReadinessRemoveForRequest(NSURL *source, NSDictionary *binding, NSError **error);
