#import <ServiceManagement/ServiceManagement.h>
#import "readiness.h"
#import "succession.h"
#include <limits.h>
#include <signal.h>

static const NSUInteger SSParkingArguments = 3;
static NSString * const SSParkingHelperPath = @"Contents/Frameworks/Squirrel.framework/Resources/ShipIt";
static inline SSPreparationActivity SSParkingActivity(NSDictionary *config, NSDictionary *expected, SSProcessExemption exemption) {
  NSURL *source = [NSURL fileURLWithPath:config[@"source"]], *target = [NSURL fileURLWithPath:config[@"target"]];
  SSPreparationActivity current = InspectActivityPolicy(source, target, exemption);
  if (current != SSPreparationActivityAbsent) return current;
  NSData *bytes = nil;
  if (expected) bytes = [[NSData alloc] initWithBase64EncodedString:expected[@"journalBytes"] options:0];
  else {
    int directory = SSObservationOpenDirectory(config[@"preparation"]);
    if (directory < 0) return SSPreparationActivityUnknown;
    bytes = SSObservationReadAt(directory, @"journal.plist", SSSuccessionStateBytes, YES, NO, NULL)[@"data"];
    if (close(directory) != 0) return SSPreparationActivityUnknown;
  }
  NSDictionary *journal = bytes ? [NSPropertyListSerialization propertyListWithData:bytes options:0 format:NULL error:NULL] : nil;
  if (![journal isKindOfClass:NSDictionary.class] || ![journal[@"record"] isKindOfClass:NSDictionary.class]) return SSPreparationActivityUnknown;
  NSString *historicalSource = journal[@"record"][@"source"][@"path"];
  if (historicalSource && ![historicalSource isEqual:source.path]) {
    if (![historicalSource isKindOfClass:NSString.class] || ![historicalSource hasPrefix:@"/"])
      return SSPreparationActivityUnknown;
    current = InspectActivityPolicy([NSURL fileURLWithPath:historicalSource], target, exemption);
    if (current != SSPreparationActivityAbsent) return current;
  }
  NSString *candidate = journal[@"record"][@"candidate"][@"path"];
  if (!candidate) return SSPreparationActivityAbsent;
  if (![candidate isKindOfClass:NSString.class] || ![candidate hasPrefix:@"/"]) return SSPreparationActivityUnknown;
  return InspectActivityPolicy([NSURL fileURLWithPath:candidate], target, exemption);
}

static inline NSDictionary *SSParkingJobDomain(NSString *label, CFStringRef domain, NSError **error) {
  NSArray *jobs = CFBridgingRelease(SMCopyAllJobDictionaries(domain));
  if (![jobs isKindOfClass:NSArray.class]) { SSObservationFail(error, EIO); return nil; }
  NSDictionary *selected = @{};
  for (id job in jobs) {
    if (![job isKindOfClass:NSDictionary.class]) { SSObservationFail(error, EINVAL); return nil; }
    if ([job[@"Label"] isEqual:label]) {
      if (selected.count) { SSObservationFail(error, EEXIST); return nil; }
      selected = job;
    }
  }
  return selected;
}
static inline NSDictionary *SSParkingJob(NSString *label, NSError **error) {
  return SSParkingJobDomain(label, kSMDomainUserLaunchd, error);
}
static inline BOOL SSParkingSystemAbsent(NSString *label, NSError **error) {
  NSDictionary *job = SSParkingJobDomain(label, kSMDomainSystemLaunchd, error);
  return job && !job.count ? YES : SSObservationFail(error, EBUSY);
}

static inline BOOL SSParkingSiblingStateAbsent(NSString *state, NSString *sibling, NSError **error) {
  NSString *cache = state.stringByDeletingLastPathComponent.stringByDeletingLastPathComponent;
  int root = SSObservationOpenDirectory(cache);
  if (root < 0) return SSObservationFail(error, errno);
  int directory = openat(root, sibling.fileSystemRepresentation, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
  int failure = directory < 0 && errno != ENOENT ? errno : 0;
  if (directory >= 0) {
    struct stat file;
    if (fstatat(directory, state.lastPathComponent.fileSystemRepresentation, &file, AT_SYMLINK_NOFOLLOW) == 0)
      failure = EBUSY;
    else if (errno != ENOENT) failure = errno;
    if (close(directory) != 0) failure = errno;
  }
  if (close(root) != 0) failure = errno;
  return failure ? SSObservationFail(error, failure) : YES;
}

static inline BOOL SSParkingExclusiveSlot(NSString *bundle, NSDictionary *config, NSError **error) {
  NSString *state = config[@"state"], *label = SSSuccessionStateLabel(bundle, state);
  if (!label) return SSObservationFail(error, EINVAL);
  NSString *standard = [bundle stringByAppendingString:SSSuccessionHelperSuffix];
  NSString *other = [label isEqual:standard] ? [bundle stringByAppendingString:SSSuccessionAlternateSuffix] : standard;
  NSDictionary *job = SSParkingJob(other, error);
  if (!job || job.count) return SSObservationFail(error, EBUSY);
  return SSParkingSystemAbsent(other, error) && SSParkingSystemAbsent(label, error) &&
    SSSuccessionRollbackAbsent(other, SSSuccessionRollbackKey, error) &&
    (![config[@"automatic"] boolValue] || SSParkingSiblingStateAbsent(state, other, error));
}

static inline BOOL SSParkingDormant(NSDictionary *job) {
  id pid = job[@"PID"];
  return job && (!pid || (SSObservationInteger(pid) && [pid isEqual:@0]));
}

static inline BOOL SSParkingAutomaticSlotsIdle(NSString *bundle, NSDictionary *config, NSError **error) {
  if (!SSParkingExclusiveSlot(bundle, config, error)) return NO;
  NSDictionary *job = SSParkingJob(SSSuccessionStateLabel(bundle, config[@"state"]), error);
  return job && !job.count ? YES : SSObservationFail(error, EBUSY);
}

static inline BOOL SSParkingMatches(NSDictionary *job, NSString *helper, NSString *label, NSString *state) {
  NSArray *arguments = job[@"ProgramArguments"];
  if (![job[@"Label"] isEqual:label] || ![arguments isKindOfClass:NSArray.class] || arguments.count != SSParkingArguments ||
      ![arguments[0] isKindOfClass:NSString.class] || ![arguments[1] isEqual:label] || ![arguments[2] isEqual:state] ||
      (job[@"Program"] && ![job[@"Program"] isEqual:arguments[0]])) return NO;
  char canonical[PATH_MAX];
  return realpath([arguments[0] fileSystemRepresentation], canonical) && [@(canonical) isEqual:helper];
}

static inline BOOL SSParkingPublisherExited(NSDictionary *config) {
  id publisher = config[@"publisher"];
  return SSObservationInteger(publisher) && [publisher longLongValue] > 0 &&
    [publisher longLongValue] <= INT_MAX && kill([publisher intValue], 0) == -1 && errno == ESRCH;
}

// The failed request and its acknowledgement stay pinned by the read-only
// holder. Only the dormant user job for that exact request may be removed.
static inline BOOL SSParkRestoredJob(NSString *bundle, NSDictionary *config, BOOL allowRemoval,
    BOOL (^verify)(NSError **), NSError **error) {
  NSString *state = config[@"state"], *label = SSSuccessionStateLabel(bundle, state);
  if (!label || !verify) return SSObservationFail(error, EINVAL);
  BOOL (^otherAbsent)(NSError **) = ^BOOL(NSError **failure) {
    return SSParkingExclusiveSlot(bundle, config, failure);
  };
  if (!otherAbsent(error) || !verify(error)) return NO;
  NSDictionary *job = SSParkingJob(label, error);
  if (!job) return NO;
  if (!job.count) return otherAbsent(error);
  char resolved[PATH_MAX];
  NSString *target = config[@"target"];
  NSString *executable = [target stringByAppendingPathComponent:SSParkingHelperPath];
  if (!allowRemoval || !realpath(executable.fileSystemRepresentation, resolved))
    return SSObservationFail(error, EBUSY);
  NSString *helper = @(resolved);
  BOOL (^matches)(NSDictionary *) = ^BOOL(NSDictionary *entry) {
    return SSParkingDormant(entry) &&
      [helper hasPrefix:[target stringByAppendingPathComponent:@"Contents/"]] &&
      SSParkingMatches(entry, helper, label, state);
  };
  if (!matches(job) || !otherAbsent(error) || !verify(error) || !matches(SSParkingJob(label, error)))
    return SSObservationFail(error, ESTALE);
  CFErrorRef failure = NULL;
  if (!SMJobRemove(kSMDomainUserLaunchd, (__bridge CFStringRef)label, NULL, true, &failure)) {
    if (error && failure) *error = CFBridgingRelease(failure); else if (failure) CFRelease(failure);
    return NO;
  }
  NSDictionary *remaining = SSParkingJob(label, error);
  if (!remaining || remaining.count || !verify(error) || !otherAbsent(error)) return NO;
  remaining = SSParkingJob(label, error);
  return remaining && !remaining.count;
}

static inline BOOL SSParkRequestJob(NSDictionary *config, NSString *expectedBundle,
    NSDictionary **parkedRequest, NSDictionary **preparationSnapshot, NSError **error) {
  BOOL retirement = [config[@"mode"] isEqual:@"retire"];
  BOOL automatic = [config[@"automatic"] boolValue];
  BOOL abandon = parkedRequest != NULL;
  id missingOptIn = config[@"allowMissingCandidate"];
  if ((abandon && !preparationSnapshot) ||
      (missingOptIn && (!abandon || ![config[@"mode"] isEqual:@"abandon"] || !SSObservationBoolean(missingOptIn) || ![missingOptIn boolValue])))
    return SSObservationFail(error, EINVAL);
  NSString *label = nil;
  NSURL *state = [NSURL fileURLWithPath:config[@"state"]];
  int parent = SSObservationOpenDirectory(state.path.stringByDeletingLastPathComponent);
  if (parent < 0) return SSObservationFail(error, errno);
  NSDictionary *observed = SSObservationReadAt(parent, state.lastPathComponent, SSSuccessionStateBytes, NO, NO, error);
  int code = errno;
  if (close(parent) != 0) return SSObservationFail(error, errno);
  if (!observed) {
    if (code != ENOENT || !config[@"expected"]) return SSObservationFail(error, code);
    NSDictionary *expected = config[@"expected"];
    label = SSSuccessionStateLabel(expected[@"bundleIdentifier"], state.path);
    if (!label) return SSObservationFail(error, EINVAL);
    if (automatic ? !SSParkingExclusiveSlot(expected[@"bundleIdentifier"], config, error) : !SSParkingSystemAbsent(label, error)) return NO;
    NSDictionary *job = SSParkingJob(label, error);
    return job && !job.count ? YES : SSObservationFail(error, EBUSY);
  }
  NSMutableDictionary *request = [[NSJSONSerialization JSONObjectWithData:observed[@"data"] options:NSJSONReadingMutableContainers error:error] mutableCopy];
  if (![request isKindOfClass:NSDictionary.class] ||
      (request[@"binding"] ? ![request[@"binding"] isEqual:config[@"binding"]] : !retirement)) return SSObservationFail(error, ESTALE);
  for (NSArray *pair in @[@[@"updateBundleURL", @"source"], @[@"targetBundleURL", @"target"]]) {
    id value = request[pair[0]];
    NSURL *url = [value isKindOfClass:NSString.class] ? [NSURL URLWithString:value] : nil;
    if (!url.isFileURL || url.host.length || ![url.path isEqual:config[pair[1]]]) return SSObservationFail(error, ESTALE);
    request[pair[0]] = url;
  }
  label = SSSuccessionStateLabel(request[@"bundleIdentifier"], state.path);
  if (!label) return SSObservationFail(error, EINVAL);
  if (abandon && ![request[@"bundleIdentifier"] isEqual:expectedBundle])
    return SSObservationFail(error, EPERM);
  NSString *bundle = request[@"bundleIdentifier"];
  if (automatic ? !SSParkingExclusiveSlot(bundle, config, error) : !SSParkingSystemAbsent(label, error)) return NO;
  NSDictionary *job = SSParkingJob(label, error);
  if (!job) return NO;
  if (automatic && !SSParkingDormant(job)) return SSObservationFail(error, EBUSY);
  __block NSDictionary *prepared = nil;
  NSURL *source = request[@"updateBundleURL"], *target = request[@"targetBundleURL"];
  BOOL (^verify)(NSDictionary *, NSError **) = ^BOOL(NSDictionary *observedUserJob, NSError **failure) {
    if (abandon) {
      if (!SSParkingPublisherExited(config)) return SSObservationFail(failure, EBUSY);
      if (!SSVerifySuccession(request, state, label, SSSuccessionRollbackKey, failure)) return NO;
      BOOL allowMissingCandidate = missingOptIn && observedUserJob && !observedUserJob.count;
      if (allowMissingCandidate) {
        NSDictionary *current = SSParkingJob(label, failure);
        if (!current) return NO;
        if (current.count) return SSObservationFail(failure, EBUSY);
        if (!SSParkingSystemAbsent(label, failure)) return NO;
      }
      NSDictionary *snapshot = SSPreparationAbandonSnapshot(config[@"preparation"], source, target, config[@"binding"], allowMissingCandidate, failure);
      if (!snapshot) return SSObservationFail(failure, ESTALE);
      if (prepared && ![prepared isEqual:snapshot]) {
        // After parking, the copy can be gone while its exact journal and lock remain.
        if (!allowMissingCandidate || prepared[@"missingCandidate"] || !snapshot[@"missingCandidate"])
          return SSObservationFail(failure, ESTALE);
        NSMutableDictionary *journalAndLockScope = [snapshot mutableCopy];
        [journalAndLockScope removeObjectForKey:@"missingCandidate"];
        if (![prepared isEqual:journalAndLockScope]) return SSObservationFail(failure, ESTALE);
      }
      prepared = snapshot;
      return YES;
    }
    if (!retirement) return SSVerifySuccession(request, state, label, SSSuccessionRollbackKey, failure);
    int directory = SSObservationOpenDirectory(state.path.stringByDeletingLastPathComponent);
    if (directory < 0) return SSObservationFail(failure, errno);
    NSDictionary *current = SSObservationReadAt(directory, state.lastPathComponent, SSSuccessionStateBytes, NO, NO, failure);
    BOOL valid = [current[@"snapshot"] isEqual:observed[@"snapshot"]] && SSVerifyRetirementTrust(request, label, failure);
    if (close(directory) != 0) return SSObservationFail(failure, errno);
    return valid;
  };
  if (!job.count) {
    if (abandon && !verify(job, error)) return NO;
    if (abandon) { *parkedRequest = request; *preparationSnapshot = prepared; }
    return YES;
  }
  NSString *path = [config[@"target"] stringByAppendingPathComponent:SSParkingHelperPath];
  char canonical[PATH_MAX];
  if (!realpath(path.fileSystemRepresentation, canonical)) return SSObservationFail(error, errno);
  NSString *helper = @(canonical);
  if (![helper hasPrefix:[config[@"target"] stringByAppendingPathComponent:@"Contents/"]] ||
      !SSParkingMatches(job, helper, label, state.path) ||
      !verify(job, error)) return SSObservationFail(error, EPERM);
  SSProcessExemption exemption = nil;
  id process = job[@"PID"];
  if (process && (!SSObservationInteger(process) || [process longLongValue] < 0 || [process longLongValue] > INT_MAX)) return SSObservationFail(error, EINVAL);
  if ([process intValue] > 0) {
    SSProcessIdentity identity;
    BOOL present = NO;
    if (!ObserveIdentity([process intValue], &identity, &present)) return SSObservationFail(error, errno);
    if (present) {
      if (identity.owner != getuid() || identity.real != getuid() || identity.saved != getuid()) return SSObservationFail(error, EBUSY);
      exemption = ^BOOL(SSProcessIdentity current, NSString *image) {
        char resolved[PATH_MAX];
        return EqualProcess(identity, current) && realpath(image.fileSystemRepresentation, resolved) && [@(resolved) isEqual:helper];
      };
    }
  }
  if (!abandon) {
    NSDictionary *proof = retirement
      ? SSPreparationRetirementSnapshot(source, target, config[@"binding"], state, config[@"expected"],
          ^SSPreparationActivity { return SSParkingActivity(config, config[@"expected"], exemption); }, error)
      : SSPreparationOrphanSnapshot(source, target, config[@"binding"], state, config[@"expected"],
          ^SSPreparationActivity { return SSParkingActivity(config, config[@"expected"], exemption); }, error);
    if (!proof) return NO;
    if (automatic) {
      if (!SSParkingExclusiveSlot(bundle, config, error)) return NO;
      NSDictionary *beforeArchive = SSParkingJob(label, error);
      if (!SSParkingDormant(beforeArchive) || !SSParkingMatches(beforeArchive, helper, label, state.path))
        return SSObservationFail(error, EBUSY);
    }
    if (!SSPreparationArchiveSnapshot(proof, error)) return NO;
  } else if (process && [process intValue] > 0 && !exemption) {
    // The inventory can race a respawn. Re-observe on the next recovery attempt.
    return SSObservationFail(error, ESTALE);
  } else if (exemption) {
    SSProcessIdentity identity;
    BOOL present = NO;
    if (!ObserveIdentity([process intValue], &identity, &present) || !present)
      return SSObservationFail(error, ESTALE);
    NSString *image = nil;
    BOOL exited = NO;
    if (!ObserveImage(identity, ^BOOL(pid_t pid, SSProcessIdentity *current, BOOL *found) {
          return ObserveIdentity(pid, current, found);
        }, ^NSString *(pid_t pid) { return ObserveExecutable(pid); }, &image, &exited) ||
        exited || !image || !exemption(identity, image)) return SSObservationFail(error, ESTALE);
  }
  if (!verify(job, error) || (automatic && !SSParkingExclusiveSlot(bundle, config, error))) return NO;
  NSDictionary *fresh = SSParkingJob(label, error);
  if (!fresh || !SSParkingMatches(fresh, helper, label, state.path) ||
      (automatic && !SSParkingDormant(fresh)) ||
      (abandon && ![(fresh[@"PID"] ?: @0) isEqual:process ?: @0])) return SSObservationFail(error, ESTALE);
  // A ready journal is saved before the live helper finishes candidate
  // metadata and signing checks. Wait for its bound readiness publication.
  if (abandon && [process intValue] > 0 &&
      SSReadinessReadBound(source, target, config[@"binding"], error) != SSReadinessReady)
    return SSObservationFail(error, EBUSY);
  CFErrorRef failure = NULL;
  if (!SMJobRemove(kSMDomainUserLaunchd, (__bridge CFStringRef)label, NULL, true, &failure)) {
    if (error) *error = CFBridgingRelease(failure); else if (failure) CFRelease(failure);
    return NO;
  }
  NSDictionary *remaining = SSParkingJob(label, error);
  if (!remaining || remaining.count || (abandon && !SSParkingSystemAbsent(label, error)) || !verify(remaining, error) ||
      (automatic && !SSParkingExclusiveSlot(bundle, config, error))) return SSObservationFail(error, ESTALE);
  if (abandon) { *parkedRequest = request; *preparationSnapshot = prepared; }
  NSLog(@"[shipit-preparation] event=legacy-user-job-parked label=%@", label);
  return YES;
}

static inline BOOL SSParkSuccession(NSDictionary *config, NSError **error) {
  return SSParkRequestJob(config, nil, NULL, NULL, error);
}
