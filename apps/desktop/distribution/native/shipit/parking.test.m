#define SS_PREFLIGHT_EMBED 1
#import "preflight.m"
#import <ServiceManagement/ServiceManagement.h>
#import "succession.h"
#include <sys/wait.h>
static NSUInteger RemoveCalls;
static BOOL UseFixtureJobs;
static BOOL AuthorizeFixtureParking;
static NSArray *FixtureJobs;
static NSArray *FixtureSystemJobs;
static BOOL UseOrphanProof;
static NSArray *JobsAfterArchive;
static void (^AfterRemoval)(void);
static void (^DuringVerification)(void);
static CFArrayRef FixtureAllJobs(CFStringRef domain) {
  if (UseFixtureJobs)
    return CFBridgingRetain(CFEqual(domain, kSMDomainUserLaunchd) ? FixtureJobs : (FixtureSystemJobs ?: @[]));
  return SMCopyAllJobDictionaries(domain);
}
static Boolean FixtureRemoveJob(CFStringRef domain, CFStringRef label, AuthorizationRef authorization, Boolean wait, CFErrorRef *error) {
  (void)authorization; (void)error;
  RemoveCalls++;
  if (!AuthorizeFixtureParking || !CFEqual(domain, kSMDomainUserLaunchd) || !wait ||
      ![FixtureJobs.firstObject[@"Label"] isEqual:(__bridge NSString *)label]) return false;
  FixtureJobs = @[];
  if (AfterRemoval) AfterRemoval();
  return true;
}
static BOOL FixtureVerifyRequest(NSDictionary *request, NSURL *state, NSString *label,
    NSString *rollbackKey, NSError **error) {
  if (!AuthorizeFixtureParking) return SSVerifySuccession(request, state, label, rollbackKey, error);
  if (DuringVerification) DuringVerification();
  NSData *bytes = [NSData dataWithContentsOfURL:state options:0 error:error];
  if (!bytes) return NO;
  id current = [NSJSONSerialization JSONObjectWithData:bytes options:0 error:error];
  if (!current) return NO;
  return [current isEqual:SSSuccessionRequest(request)] && ![request[@"installationAuthorized"] boolValue] &&
    ![request[@"launchAfterInstallation"] boolValue] ? YES : SSObservationFail(error, EPERM);
}
static NSDictionary *FixtureOrphanSnapshot(NSURL *source, NSURL *target, NSDictionary *binding, NSURL *state,
    NSDictionary *expected, SSPreparationActivity (^activity)(void), NSError **error) {
  return UseOrphanProof ? @{@"binding":binding} : SSPreparationOrphanSnapshot(source, target, binding, state, expected, activity, error);
}
static BOOL FixtureArchive(NSDictionary *proof, NSError **error) {
  if (!UseOrphanProof) return SSPreparationArchiveSnapshot(proof, error);
  if (JobsAfterArchive) FixtureJobs = JobsAfterArchive;
  return YES;
}
#define SMCopyAllJobDictionaries FixtureAllJobs
#define SMJobRemove FixtureRemoveJob
#define SSVerifySuccession FixtureVerifyRequest
#define SSPreparationOrphanSnapshot FixtureOrphanSnapshot
#define SSPreparationArchiveSnapshot FixtureArchive
#import "parking.h"
#include <assert.h>

static void CheckDesktopActivity(NSString *source, NSString *target) {
  NSString *desktop = [target stringByAppendingPathComponent:@"Contents/MacOS/Fixture"];
  NSString *backend = [target stringByAppendingPathComponent:@"Contents/Resources/backend/python/bin/python3"];
  NSString *worker = [target stringByAppendingPathComponent:@"Contents/Resources/backend/codex"];
  NSString *shipIt = [target stringByAppendingPathComponent:SSParkingHelperPath];
  NSString *sourceImage = [source stringByAppendingPathComponent:@"Contents/MacOS/Fixture"];
  for (NSString *image in @[desktop, backend, worker, shipIt, sourceImage]) {
    assert([NSFileManager.defaultManager createDirectoryAtPath:image.stringByDeletingLastPathComponent
        withIntermediateDirectories:YES attributes:nil error:NULL]);
    assert([NSData.data writeToFile:image atomically:NO]);
  }
  SSProcessIdentity caller;
  BOOL present = NO;
  assert(ObserveIdentity(getpid(), &caller, &present) && present);
  pid_t child = getpid() + 1, grandchild = child + 1;
  __block NSString *childImage = backend;
  SSProcessIdentityRead identities = ^BOOL(pid_t pid, SSProcessIdentity *value, BOOL *found) {
    *found = pid == getpid() || pid == child || pid == grandchild;
    *value = caller;
    value->process = pid;
    value->parentPidAtSnapshot = pid == getpid() ? caller.parentPidAtSnapshot : pid - 1;
    return YES;
  };
  SSProcessImageRead images = ^NSString *(pid_t pid) { return pid == getpid() ? desktop : childImage; };
  SSProcessExemption exemption = SSParkingDesktopExemption(target, desktop, identities, images);
  assert(exemption && !SSParkingDesktopExemption(target, shipIt, identities, images));
  SSPreparationActivity (^inspect)(pid_t, pid_t, NSString *, SSProcessExemption) =
      ^SSPreparationActivity(pid_t pid, pid_t parent, NSString *image, SSProcessExemption allowed) {
    SSProcessIdentity process = caller;
    process.process = pid;
    process.parentPidAtSnapshot = parent;
    BOOL live = NO;
    return ClassifyProcess(process, @[[source stringByAppendingPathComponent:@"Contents/"],
        [target stringByAppendingPathComponent:@"Contents/"]],
        ^BOOL(__unused SSProcessIdentity identity, NSString **path, BOOL *exited) { *path = image; *exited = NO; return YES; },
        ^NSString *(NSString *path) { return path; }, &live, allowed, nil);
  };
  assert(inspect(caller.process, caller.parentPidAtSnapshot, desktop, nil) == SSPreparationActivityActive);
  assert(inspect(caller.process, caller.parentPidAtSnapshot, desktop, exemption) == SSPreparationActivityAbsent);
  assert(inspect(child, caller.process, backend, exemption) == SSPreparationActivityAbsent);
  assert(inspect(grandchild, child, worker, exemption) == SSPreparationActivityAbsent);
  assert(inspect(child, caller.process, shipIt, exemption) == SSPreparationActivityActive);
  assert(inspect(child, caller.process, desktop, exemption) == SSPreparationActivityActive);
  assert(inspect(child, grandchild, backend, exemption) == SSPreparationActivityActive);
  assert(inspect(caller.process, caller.parentPidAtSnapshot, sourceImage, exemption) == SSPreparationActivityActive);
  childImage = desktop;
  assert(inspect(grandchild, child, worker, exemption) == SSPreparationActivityActive);
  childImage = shipIt;
  assert(inspect(grandchild, child, worker, exemption) == SSPreparationActivityActive);
}

int main(int argc, const char **argv) {
  (void)InspectActivity;
  (void)InspectSelection;
  @autoreleasepool {
    assert(argc == 2);
    NSString *directory = @(argv[1]);
    assert([NSFileManager.defaultManager createDirectoryAtPath:directory withIntermediateDirectories:YES attributes:@{NSFilePosixPermissions:@0700} error:NULL]);
    NSString *helper = [directory stringByAppendingPathComponent:@"ShipIt"];
    assert([@"fixture" writeToFile:helper atomically:YES encoding:NSUTF8StringEncoding error:NULL]);
    NSString *label = @"com.scholarseed.fixture.ShipIt.next", *owner = [directory stringByAppendingPathComponent:label];
    assert([NSFileManager.defaultManager createDirectoryAtPath:owner withIntermediateDirectories:YES attributes:@{NSFilePosixPermissions:@0700} error:NULL]);
    NSString *state = [owner stringByAppendingPathComponent:@"ShipItState.plist"];
    assert([SSSuccessionStateLabel(@"com.scholarseed.fixture", state) isEqual:label]);
    assert(!SSSuccessionStateLabel(@"different.bundle", state));
    assert(!SSSuccessionStateLabel(@"com.scholarseed.fixture", [state stringByAppendingString:@".other"]));
    NSDictionary *job = @{@"Label":label, @"ProgramArguments":@[helper, label, state]};
    assert(SSParkingMatches(job, helper, label, state));
    assert(!SSParkingMatches(job, helper, @"other.job", state));
    assert(!SSParkingMatches(job, helper, label, [state stringByAppendingString:@".new"]));
    assert(!SSParkingMatches(@{@"Label":label, @"Program":@"/usr/bin/true", @"ProgramArguments":job[@"ProgramArguments"]}, helper, label, state));
    assert(!SSParkingMatches(@{@"Label":label, @"ProgramArguments":@[helper, label, state, @"extra"]}, helper, label, state));
    assert(!SSParkingMatches(@{@"Label":label, @"ProgramArguments":@[@1, label, state]}, helper, label, state));
    NSError *error = nil;
    NSDictionary *absent = SSParkingJob([@"com.scholarseed.fixture." stringByAppendingString:NSUUID.UUID.UUIDString], &error);
    assert(absent && !absent.count && !error);
    assert(SSParkingSystemAbsent([@"com.scholarseed.fixture." stringByAppendingString:NSUUID.UUID.UUIDString], &error));
    assert(!error);

    NSDictionary *config = @{@"state":state, @"source":directory, @"target":directory, @"binding":@{}};
    error = nil;
    assert(!SSParkSuccession(config, &error) && error.code == ENOENT && RemoveCalls == 0);
    assert([[NSJSONSerialization dataWithJSONObject:@[] options:0 error:NULL] writeToFile:state atomically:NO]);
    assert(chmod(state.fileSystemRepresentation, 0600) == 0);
    error = nil;
    assert(!SSParkSuccession(config, &error) && error.code == ESTALE && RemoveCalls == 0);
    NSString *source = [directory stringByAppendingPathComponent:@"source.app"], *target = [directory stringByAppendingPathComponent:@"target.app"];
    CheckDesktopActivity([directory stringByAppendingPathComponent:@"activity/source.app"],
        [directory stringByAppendingPathComponent:@"activity/target.app"]);
    NSString *installedHelper = [target stringByAppendingPathComponent:SSParkingHelperPath];
    assert([NSFileManager.defaultManager createDirectoryAtPath:installedHelper.stringByDeletingLastPathComponent withIntermediateDirectories:YES attributes:@{NSFilePosixPermissions:@0700} error:NULL]);
    assert([@"fixture" writeToFile:installedHelper atomically:NO encoding:NSUTF8StringEncoding error:NULL]);
    NSDictionary *binding = @{@"schema":@1, @"requestId":[@"a" stringByPaddingToLength:64 withString:@"a" startingAtIndex:0],
      @"sha512":[@"b" stringByPaddingToLength:128 withString:@"b" startingAtIndex:0], @"candidate":@"fixture", @"size":@1};
    NSDictionary *request = @{@"bundleIdentifier":@"com.scholarseed.fixture", @"binding":binding,
      @"updateBundleURL":[NSURL fileURLWithPath:source].absoluteString, @"targetBundleURL":[NSURL fileURLWithPath:target].absoluteString,
      @"installationAuthorized":@NO, @"launchAfterInstallation":@NO, @"useUpdateBundleName":@YES};
    assert([[NSJSONSerialization dataWithJSONObject:request options:0 error:NULL] writeToFile:state atomically:NO]);
    config = @{@"state":state, @"source":source, @"target":target, @"binding":binding};
    UseFixtureJobs = YES;
    FixtureJobs = @[];
    assert(SSParkSuccession(config, NULL) && RemoveCalls == 0);
    NSDictionary *installedJob = @{@"Label":label, @"ProgramArguments":@[installedHelper, label, state]};
    FixtureJobs = @[installedJob];
    error = nil;
    assert(!SSParkSuccession(config, &error) && error.code == EPERM && RemoveCalls == 0);
    FixtureJobs = @[@{@"Label":label, @"Program":@"/usr/bin/true", @"ProgramArguments":@[installedHelper, label, state]}];
    error = nil;
    assert(!SSParkSuccession(config, &error) && error.code == EPERM && RemoveCalls == 0);
    NSLog(@"parking refusal checks passed=5; mutation calls=0; ServiceManagement removal is stubbed only in this contract");
    NSLog(@"parking ownership checks passed=7; user launchd query passed; no job mutated");

    pid_t publisher = fork();
    if (!publisher) _exit(0);
    assert(publisher > 0 && waitpid(publisher, NULL, 0) == publisher);
    NSString *preparation = [directory stringByAppendingPathComponent:@"preparation"];
    assert([NSFileManager.defaultManager createDirectoryAtPath:[source stringByAppendingPathComponent:@"Contents"] withIntermediateDirectories:YES attributes:@{NSFilePosixPermissions:@0700} error:NULL]);
    assert([NSFileManager.defaultManager createDirectoryAtPath:preparation withIntermediateDirectories:YES attributes:@{NSFilePosixPermissions:@0700} error:NULL]);
    config = @{@"mode":@"abandon", @"publisher":@(publisher), @"state":state, @"source":source, @"target":target,
      @"binding":binding, @"preparation":preparation};
    NSDictionary *parked = nil;
    NSDictionary *prepared = nil;
    NSString *bundle = request[@"bundleIdentifier"];
    AuthorizeFixtureParking = YES;
    assert(!SSParkRequestJob(config, bundle, &parked, &prepared, NULL) && RemoveCalls == 0);
    FixtureJobs = @[installedJob];
    assert(!SSParkRequestJob(config, @"com.other.fixture", &parked, &prepared, NULL) && RemoveCalls == 0);
    NSMutableDictionary *granted = [request mutableCopy];
    granted[@"installationAuthorized"] = @YES;
    granted[@"launchAfterInstallation"] = @YES;
    assert([[NSJSONSerialization dataWithJSONObject:granted options:0 error:NULL] writeToFile:state atomically:NO]);
    assert(!SSParkRequestJob(config, bundle, &parked, &prepared, NULL) && RemoveCalls == 0);
    assert([[NSJSONSerialization dataWithJSONObject:request options:0 error:NULL] writeToFile:state atomically:NO]);
    assert(SSPreparationOpenDirectory(preparation, NULL));
    assert(!SSParkRequestJob(config, bundle, &parked, &prepared, NULL) && RemoveCalls == 0 && FixtureJobs.count == 1);
    NSURL *candidate = SSPreparationCopy([NSURL fileURLWithPath:source], [NSURL fileURLWithPath:target], binding, NULL);
    assert(candidate);
    SSPreparationClose();
    NSString *journal = [preparation stringByAppendingPathComponent:@"journal.plist"];
    NSData *ready = [NSData dataWithContentsOfFile:journal];
    NSMutableDictionary *entry = [NSPropertyListSerialization propertyListWithData:ready options:NSPropertyListMutableContainers format:NULL error:NULL];
    entry[@"record"][@"state"] = @"copying";
    assert([[NSPropertyListSerialization dataWithPropertyList:entry format:NSPropertyListBinaryFormat_v1_0 options:0 error:NULL] writeToFile:journal atomically:NO]);
    assert(!SSParkRequestJob(config, bundle, &parked, &prepared, NULL) && RemoveCalls == 0 && FixtureJobs.count == 1);
    entry[@"record"][@"state"] = @"ready";
    NSMutableDictionary *wrongBinding = [binding mutableCopy];
    wrongBinding[@"requestId"] = [@"c" stringByPaddingToLength:64 withString:@"c" startingAtIndex:0];
    entry[@"record"][@"binding"] = wrongBinding;
    assert([[NSPropertyListSerialization dataWithPropertyList:entry format:NSPropertyListBinaryFormat_v1_0 options:0 error:NULL] writeToFile:journal atomically:NO]);
    assert(!SSParkRequestJob(config, bundle, &parked, &prepared, NULL) && RemoveCalls == 0 && FixtureJobs.count == 1);
    assert([ready writeToFile:journal atomically:NO]);
    assert(SSParkRequestJob(config, bundle, &parked, &prepared, NULL) && RemoveCalls == 1 && FixtureJobs.count == 0);
    assert([parked[@"binding"] isEqual:binding]);
    assert(prepared[@"journal"] != nil);
    assert(SSParkRequestJob(config, bundle, &parked, &prepared, NULL) && RemoveCalls == 1);
    NSLog(@"automatic parking checks passed=10; the matching user job was removed only in the fixture");

    NSFileManager *manager = NSFileManager.defaultManager;
    NSURL *contents = [candidate URLByAppendingPathComponent:@"Contents" isDirectory:YES];
    NSURL *movedContents = [contents URLByAppendingPathExtension:@"fixture"];
    assert([manager moveItemAtURL:contents toURL:movedContents error:NULL]);
    assert(!SSParkRequestJob(config, bundle, &parked, &prepared, NULL) && RemoveCalls == 1);
    assert([manager moveItemAtURL:movedContents toURL:contents error:NULL]);

    NSURL *movedCandidate = [candidate URLByAppendingPathExtension:@"fixture"];
    assert([manager moveItemAtURL:candidate toURL:movedCandidate error:NULL]);
    assert(!SSParkRequestJob(config, bundle, &parked, &prepared, NULL) && RemoveCalls == 1);
    NSMutableDictionary *missingConfig = [config mutableCopy];
    missingConfig[@"allowMissingCandidate"] = @NO;
    error = nil;
    assert(!SSParkRequestJob(missingConfig, bundle, &parked, &prepared, &error) && error.code == ESTALE && RemoveCalls == 1);
    assert([manager moveItemAtURL:movedCandidate toURL:candidate error:NULL]);
    assert(SSParkRequestJob(missingConfig, bundle, &parked, &prepared, NULL) && !prepared[@"missingCandidate"] && RemoveCalls == 1);
    assert([manager moveItemAtURL:candidate toURL:movedCandidate error:NULL]);
    for (id invalid in @[@1, @"true", NSNull.null]) {
      missingConfig[@"allowMissingCandidate"] = invalid;
      error = nil;
      assert(!SSParkRequestJob(missingConfig, bundle, &parked, &prepared, &error) && error.code == EINVAL && RemoveCalls == 1);
    }
    missingConfig[@"allowMissingCandidate"] = @YES;
    missingConfig[@"mode"] = @"retry";
    error = nil;
    assert(!SSParkRequestJob(missingConfig, bundle, &parked, &prepared, &error) && error.code == EINVAL && RemoveCalls == 1);
    missingConfig[@"mode"] = @"abandon";
    assert(SSParkRequestJob(missingConfig, bundle, &parked, &prepared, NULL) && RemoveCalls == 1);
    for (NSString *domain in @[@"user", @"system"]) {
      DuringVerification = ^{
        if ([domain isEqual:@"user"]) FixtureJobs = @[installedJob];
        else FixtureSystemJobs = @[installedJob];
      };
      assert(!SSParkRequestJob(missingConfig, bundle, &parked, &prepared, NULL) && RemoveCalls == 1);
      DuringVerification = nil;
      FixtureJobs = @[];
      FixtureSystemJobs = @[];
    }
    FixtureSystemJobs = @[@{@"Label":label}];
    assert(!SSParkRequestJob(missingConfig, bundle, &parked, &prepared, NULL) && RemoveCalls == 1);
    FixtureSystemJobs = @[];
    FixtureJobs = @[installedJob];
    assert(!SSParkRequestJob(missingConfig, bundle, &parked, &prepared, NULL) && RemoveCalls == 1 && FixtureJobs.count == 1);
    FixtureJobs = @[];
    assert([manager createSymbolicLinkAtURL:candidate withDestinationURL:movedCandidate error:NULL]);
    assert(!SSParkRequestJob(missingConfig, bundle, &parked, &prepared, NULL) && RemoveCalls == 1);
    assert([manager removeItemAtURL:candidate error:NULL]);
    assert([manager createDirectoryAtURL:contents withIntermediateDirectories:YES attributes:@{NSFilePosixPermissions:@0700} error:NULL]);
    assert(!SSParkRequestJob(missingConfig, bundle, &parked, &prepared, NULL) && RemoveCalls == 1);
    assert([manager removeItemAtURL:candidate error:NULL]);
    assert([manager moveItemAtURL:movedCandidate toURL:candidate error:NULL]);

    NSURL *privateDirectory = candidate.URLByDeletingLastPathComponent;
    NSURL *movedDirectory = [privateDirectory URLByAppendingPathExtension:@"fixture"];
    assert([manager moveItemAtURL:privateDirectory toURL:movedDirectory error:NULL]);
    assert(SSParkRequestJob(missingConfig, bundle, &parked, &prepared, NULL) && RemoveCalls == 1);
    FixtureJobs = @[installedJob];
    assert(!SSParkRequestJob(missingConfig, bundle, &parked, &prepared, NULL) && RemoveCalls == 1 && FixtureJobs.count == 1);
    FixtureJobs = @[];
    assert([manager createDirectoryAtURL:privateDirectory withIntermediateDirectories:NO attributes:@{NSFilePosixPermissions:@0700} error:NULL]);
    assert(!SSParkRequestJob(missingConfig, bundle, &parked, &prepared, NULL) && RemoveCalls == 1);
    assert([manager removeItemAtURL:privateDirectory error:NULL]);
    assert([manager moveItemAtURL:movedDirectory toURL:privateDirectory error:NULL]);
    NSLog(@"missing preparation parking checks passed; no further user job was removed");

    NSDictionary *idleJob = @{@"Label":label, @"ProgramArguments":@[installedHelper, label, state]};
    NSString *sibling = [bundle stringByAppendingString:@".ShipIt"];
    BOOL (^valid)(NSError **) = ^BOOL(NSError **failure) { (void)failure; return YES; };
    BOOL (^invalid)(NSError **) = ^BOOL(NSError **failure) { return SSObservationFail(failure, ESTALE); };
    FixtureJobs = @[idleJob];
    assert(!SSParkRestoredJob(bundle, config, YES, invalid, NULL) && RemoveCalls == 1);
    assert(!SSParkRestoredJob(bundle, config, NO, valid, NULL) && RemoveCalls == 1);
    FixtureJobs = @[@{@"Label":label, @"ProgramArguments":idleJob[@"ProgramArguments"], @"PID":@(getpid())}];
    assert(!SSParkRestoredJob(bundle, config, YES, valid, NULL) && RemoveCalls == 1);
    FixtureJobs = @[idleJob, @{@"Label":sibling}];
    assert(!SSParkRestoredJob(bundle, config, YES, valid, NULL) && RemoveCalls == 1);
    FixtureJobs = @[idleJob];
    FixtureSystemJobs = @[@{@"Label":label}];
    assert(!SSParkRestoredJob(bundle, config, YES, valid, NULL) && RemoveCalls == 1);
    FixtureSystemJobs = @[];
    assert(SSParkRestoredJob(bundle, config, YES, valid, NULL) && RemoveCalls == 2);
    assert(SSParkRestoredJob(bundle, config, NO, valid, NULL) && RemoveCalls == 2);
    NSMutableDictionary *automatic = [config mutableCopy];
    automatic[@"mode"] = @"orphan";
    automatic[@"automatic"] = @YES;
    for (id pid in @[@(getpid()), @(-1), @"0", @NO]) {
      FixtureJobs = @[@{@"Label":label, @"ProgramArguments":idleJob[@"ProgramArguments"], @"PID":pid}];
      error = nil;
      assert(!SSParkSuccession(automatic, &error) && error.code == EBUSY && RemoveCalls == 2);
    }
    FixtureJobs = @[@{@"Label":sibling}];
    assert(!SSParkSuccession(automatic, NULL) && RemoveCalls == 2);
    FixtureJobs = @[];
    for (NSString *conflict in @[label, sibling]) {
      FixtureSystemJobs = @[@{@"Label":conflict}];
      assert(!SSParkSuccession(automatic, NULL) && RemoveCalls == 2);
    }
    FixtureSystemJobs = @[];
    FixtureJobs = nil;
    assert(!SSParkSuccession(automatic, NULL) && RemoveCalls == 2);
    FixtureJobs = @[];
    assert(SSParkSuccession(automatic, NULL) && RemoveCalls == 2);
    UseOrphanProof = YES;
    FixtureJobs = @[idleJob];
    JobsAfterArchive = @[@{@"Label":label, @"ProgramArguments":idleJob[@"ProgramArguments"], @"PID":@(getpid())}];
    assert(!SSParkSuccession(automatic, NULL) && RemoveCalls == 2);
    JobsAfterArchive = @[idleJob, @{@"Label":sibling}];
    FixtureJobs = @[idleJob];
    assert(!SSParkSuccession(automatic, NULL) && RemoveCalls == 2);
    JobsAfterArchive = nil;
    FixtureJobs = @[idleJob];
    assert(SSParkSuccession(automatic, NULL) && RemoveCalls == 3 && FixtureJobs.count == 0);
    NSLog(@"automatic parking accepted the exact dormant fixture and refused conflicting or active jobs");

    NSData *originalState = [NSData dataWithContentsOfFile:state];
    for (NSString *change in @[@"candidate", @"no-opt-in", @"journal", @"lock", @"system-job"]) {
      FixtureJobs = @[installedJob];
      NSUInteger beforeRemoval = RemoveCalls;
      AfterRemoval = ^{
        assert([manager moveItemAtURL:candidate toURL:movedCandidate error:NULL]);
        if ([change isEqual:@"journal"]) {
          // Preserve all journal bytes but replace the file that supplied the initial proof.
          assert([ready writeToFile:journal atomically:YES]);
          assert(chmod(journal.fileSystemRepresentation, 0600) == 0);
        }
        if ([change isEqual:@"lock"]) {
          NSString *lock = [preparation stringByAppendingPathComponent:@"lock"];
          assert([[NSData dataWithContentsOfFile:lock] writeToFile:lock atomically:YES]);
          assert(chmod(lock.fileSystemRepresentation, 0600) == 0);
        }
        if ([change isEqual:@"system-job"]) FixtureSystemJobs = @[installedJob];
      };
      parked = nil;
      prepared = nil;
      error = nil;
      NSDictionary *options = [change isEqual:@"no-opt-in"] ? config : missingConfig;
      BOOL accepted = SSParkRequestJob(options, bundle, &parked, &prepared, &error);
      if ([change isEqual:@"candidate"]) {
        assert(accepted && [parked[@"binding"] isEqual:binding] && prepared[@"missingCandidate"]);
      } else {
        assert(!accepted && error.code == ESTALE && !parked && !prepared);
      }
      assert(RemoveCalls == beforeRemoval + 1 && FixtureJobs.count == 0);
      assert([[NSData dataWithContentsOfFile:journal] isEqual:ready]);
      assert([[NSData dataWithContentsOfFile:state] isEqual:originalState]);
      AfterRemoval = nil;
      FixtureSystemJobs = @[];
      assert([manager moveItemAtURL:movedCandidate toURL:candidate error:NULL]);
    }

    NSString *cleanup = [directory stringByAppendingPathComponent:@"cleanup"];
    assert([manager createDirectoryAtPath:cleanup withIntermediateDirectories:NO attributes:@{NSFilePosixPermissions:@0700} error:NULL]);
    assert(SSCleanupOpenDirectory(cleanup, NULL));
    assert(SSCleanupCloseChecked(NULL));
    NSURL *stateURL = [NSURL fileURLWithPath:state];
    FixtureJobs = @[installedJob];
    NSUInteger beforeParking = RemoveCalls;
    assert(SSParkRequestJob(missingConfig, bundle, &parked, &prepared, NULL));
    assert(RemoveCalls == beforeParking + 1 && !FixtureJobs.count && prepared[@"journal"] && !prepared[@"missingCandidate"]);
    // The initial proof is intact. The copy disappears before either maintenance lock opens.
    assert([manager moveItemAtURL:candidate toURL:movedCandidate error:NULL]);
    assert(SSCleanupOpenMaintenanceDirectory(cleanup, NULL));
    assert(SSPreparationOpenMaintenanceDirectory(preparation, NULL));
    NSURL *sourceURL = parked[@"updateBundleURL"], *targetURL = parked[@"targetBundleURL"];
    SSPreparationActivity (^idle)(void) = ^{ return SSPreparationActivityAbsent; };
    BOOL (^abandon)(NSDictionary *, NSError **) = ^BOOL(NSDictionary *options, NSError **failure) {
      return SSPreparationAbandon(sourceURL, targetURL, binding, prepared, idle, ^NSDictionary *(NSError **verificationError) {
        return SSParkingAbandonSnapshot(options, parked, stateURL, label, YES, verificationError);
      }, failure);
    };
    error = nil;
    assert(!abandon(config, &error) && error.code == ESTALE);
    NSURL *consumedState = [stateURL URLByAppendingPathExtension:@"consumed"];
    assert([manager moveItemAtURL:stateURL toURL:consumedState error:NULL]);
    error = nil;
    assert(!abandon(missingConfig, &error) && [error.domain isEqual:NSCocoaErrorDomain] && error.code == NSFileReadNoSuchFileError);
    assert([manager moveItemAtURL:consumedState toURL:stateURL error:NULL]);
    assert([@"{" writeToURL:stateURL atomically:NO encoding:NSUTF8StringEncoding error:NULL]);
    error = nil;
    assert(!abandon(missingConfig, &error) && [error.domain isEqual:NSCocoaErrorDomain] && error.code == NSPropertyListReadCorruptError);
    assert([[NSJSONSerialization dataWithJSONObject:granted options:0 error:NULL] writeToFile:state atomically:NO]);
    error = nil;
    assert(!abandon(missingConfig, &error) && error.code == EPERM);
    assert([originalState writeToFile:state atomically:NO]);
    for (NSString *domain in @[@"user", @"system"]) {
      DuringVerification = ^{
        if ([domain isEqual:@"user"]) FixtureJobs = @[installedJob];
        else FixtureSystemJobs = @[installedJob];
      };
      error = nil;
      assert(!abandon(missingConfig, &error) && error.code == EBUSY);
      DuringVerification = nil;
      FixtureJobs = @[];
      FixtureSystemJobs = @[];
    }
    assert([[NSData dataWithContentsOfFile:journal] isEqual:ready]);
    assert(abandon(missingConfig, NULL));
    assert(SSPreparationCloseChecked(NULL) && SSCleanupCloseChecked(NULL));
    NSDictionary *terminal = [NSDictionary dictionaryWithContentsOfFile:journal][@"record"];
    assert([terminal[@"binding"] isEqual:binding] && [terminal[@"failure"][@"code"] isEqual:@(ECANCELED)] &&
      !terminal[@"failure"][@"launched"] && !terminal[@"ownership"]);
    error = nil;
    assert(SSReadinessReadBound(sourceURL, targetURL, binding, &error) == SSReadinessFailed && error.code == ECANCELED);
    assert(RemoveCalls == beforeParking + 1 && [[NSData dataWithContentsOfFile:state] isEqual:originalState]);
    NSLog(@"intact parking proof qualified an unauthorized missing copy under the maintenance locks");
  }
  return 0;
}
