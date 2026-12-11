#import "preparation.h"
#import "cleanup.h"
#import "readiness.h"
#import "observation.h"
#include <assert.h>
#include <sys/stat.h>
#include <unistd.h>
#include <limits.h>
#include <stdlib.h>


static CFPropertyListRef FixtureRollback;
static NSUInteger FixturePreferenceReads;
static CFPropertyListRef FixtureCopyPreference(CFStringRef key, CFStringRef application, CFStringRef user, CFStringRef host) {
  (void)key; (void)application; (void)user; (void)host;
  FixturePreferenceReads++;
  return FixtureRollback ? CFRetain(FixtureRollback) : NULL;
}
#define CFPreferencesCopyValue FixtureCopyPreference
#import "succession.h"
#undef CFPreferencesCopyValue

static NSFileManager *Manager;
static NSUInteger Passed;
static NSString *Root;

static NSString *Directory(NSString *path) {
  assert([Manager createDirectoryAtPath:path withIntermediateDirectories:YES attributes:@{NSFilePosixPermissions:@0700} error:NULL]);
  return path;
}
static NSURL *Bundle(NSString *path) {
  Directory([path stringByAppendingPathComponent:@"Contents"]);
  return [NSURL fileURLWithPath:path];
}
static NSDictionary *Binding(NSString *character) {
  return @{@"schema":@1, @"requestId":[character stringByPaddingToLength:64 withString:character startingAtIndex:0],
    @"sha512":[@"b" stringByPaddingToLength:128 withString:@"b" startingAtIndex:0], @"size":@1, @"candidate":character};
}
static NSData *Bytes(NSString *store) {
  NSData *data = [NSData dataWithContentsOfFile:[store stringByAppendingPathComponent:@"journal.plist"]];
  assert(data); return data;
}
static void WriteBytes(NSString *store, NSData *data) {
  NSString *path = [store stringByAppendingPathComponent:@"journal.plist"];
  assert([data writeToFile:path atomically:YES]);
  assert(chmod(path.fileSystemRepresentation, 0600) == 0);
}
static void Write(NSString *store, NSDictionary *journal) {
  WriteBytes(store, [NSPropertyListSerialization dataWithPropertyList:journal format:NSPropertyListBinaryFormat_v1_0 options:0 error:NULL]);
}
static NSURL *UnauthorizedRequest(NSString *fixture, NSURL *source, NSURL *target, NSDictionary *binding) {
  NSURL *state = [NSURL fileURLWithPath:[fixture stringByAppendingPathComponent:@"ShipItState.plist"]];
  NSData *bytes = [NSJSONSerialization dataWithJSONObject:@{@"binding":binding, @"bundleIdentifier":@"com.scholarseed.desktop",
    @"updateBundleURL":source.absoluteString, @"targetBundleURL":target.absoluteString,
    @"installationAuthorized":@NO, @"launchAfterInstallation":@NO, @"useUpdateBundleName":@YES} options:0 error:NULL];
  assert([bytes writeToURL:state atomically:YES]); assert(chmod(state.path.fileSystemRepresentation, 0600) == 0);
  return state;
}
static void Check(BOOL value, NSString *label) {
  if (!value) NSLog(@"FAIL %@", label);
  assert(value); Passed++;
}
static void TrustRefusals(void) {
  NSString *label = @"com.scholarseed.fixture.ShipIt";
  NSDictionary *request = @{@"bundleIdentifier":@"com.scholarseed.fixture", @"binding":Binding(@"a"),
    @"updateBundleURL":[NSURL fileURLWithPath:@"/fixture/source.app"], @"targetBundleURL":[NSURL fileURLWithPath:@"/fixture/target.app"],
    @"installationAuthorized":@NO, @"launchAfterInstallation":@NO, @"useUpdateBundleName":@YES};
  NSError *error = nil;
  NSMutableDictionary *invalid = [request mutableCopy]; invalid[@"bundleIdentifier"] = @"invalid\"bundle";
  Check(!SSVerifySuccessionTrust(invalid, label, SSSuccessionRollbackKey, &error) && error.code == EINVAL, @"succession rejects invalid bundle syntax before signature construction");
  error = nil;
  Check(!SSVerifySuccessionTrust(request, @"other.ShipIt", SSSuccessionRollbackKey, &error) && error.code == EINVAL, @"succession requires exact bundle and helper label binding");
  NSUInteger readsBeforeInvalid = FixturePreferenceReads;
  id invalidArguments[] = { nil, @"", @42, NSNull.null };
  for (NSUInteger i = 0; i < sizeof(invalidArguments) / sizeof(invalidArguments[0]); i++) {
    error = nil;
    Check(!SSSuccessionRollbackAbsent(invalidArguments[i], SSSuccessionRollbackKey, &error) &&
      [error.domain isEqual:NSPOSIXErrorDomain] && error.code == EINVAL, @"rollback observation rejects an invalid label");
    error = nil;
    Check(!SSSuccessionRollbackAbsent(label, invalidArguments[i], &error) &&
      [error.domain isEqual:NSPOSIXErrorDomain] && error.code == EINVAL, @"rollback observation rejects an invalid preference key");
  }
  error = nil;
  Check(!SSVerifySuccessionTrust(request, label, (id)@42, &error) && error.code == EINVAL,
    @"succession trust delegates preference key validation to rollback observation");
  Check(FixturePreferenceReads == readsBeforeInvalid, @"invalid rollback domains never read preferences");
  FixtureRollback = kCFBooleanTrue;
  error = nil;
  Check(!SSSuccessionRollbackAbsent(label, SSSuccessionRollbackKey, &error) && error.code == EBUSY,
    @"ordinary unauthorized preparation and cancellation cannot qualify with rollback present");
  error = nil;
  Check(!SSVerifySuccessionTrust(request, label, SSSuccessionRollbackKey, &error) && error.code == EBUSY, @"succession refuses an existing rollback before trust admission");
  FixtureRollback = NULL;
  error = nil;
  Check(SSSuccessionRollbackAbsent(label, SSSuccessionRollbackKey, &error) && !error,
    @"rollback absence can be observed through the exact ShipIt preference domain");
  Check(!SSVerifySuccessionTrust(request, label, SSSuccessionRollbackKey, &error) && error.code == EPERM, @"ad-hoc test host cannot authorize Developer ID succession");
  error = nil;
  Check(!SSSuccessionSigned(request[@"updateBundleURL"], NULL, &error) && error, @"missing signed candidate is not trusted");
  error = nil;
  Check(!SSVerifySuccession(request, [NSURL URLWithString:@"https://invalid/state"], label, SSSuccessionRollbackKey, &error) && error.code == EINVAL, @"succession requires a local state URL");
}
static void PublishedConflict(void) {
  NSString *fixture = Directory([Root stringByAppendingPathComponent:@"published-conflict"]);
  NSString *store = Directory([fixture stringByAppendingPathComponent:@"preparation"]);
  NSString *cleanup = Directory([fixture stringByAppendingPathComponent:@"cleanup"]);
  NSURL *source = Bundle([fixture stringByAppendingPathComponent:@"cache/update.old/ScholarSeed.app"]);
  NSURL *target = Bundle([fixture stringByAppendingPathComponent:@"installed/ScholarSeed.app"]);
  NSURL *next = Bundle([fixture stringByAppendingPathComponent:@"cache/update.new/ScholarSeed.app"]);
  NSDictionary *binding = Binding(@"a"), *nextBinding = Binding(@"c");
  assert(SSCleanupOpenDirectory(cleanup, NULL) && SSPreparationOpenDirectory(store, NULL));
  NSURL *candidate = SSPreparationCopy(source, target, binding, NULL);
  assert(candidate && SSPreparationRecordFailure(source, target, binding, ETIMEDOUT, NULL));
  NSURL *state = UnauthorizedRequest(fixture, next, target, nextBinding);
  NSData *request = [NSData dataWithContentsOfURL:state];
  SSPreparationActivity (^idle)(void) = ^SSPreparationActivity {return SSPreparationActivityAbsent;};
  Check(!SSPreparationOrphanPlan(next, target, nextBinding, state, NULL), @"uncommitted historical failure does not qualify");
  assert(SSPreparationFinishFailure(source, target, binding, NO, nil, nil, NULL));
  assert([Manager moveItemAtPath:target.path toPath:[target.path stringByAppendingString:@".previous"] error:NULL]);
  Bundle(target.path);
  NSData *historical = Bytes(store);
  Check(!SSPreparationReconcile(next, target, nextBinding, ^BOOL(__unused NSError **error) {return YES;}, NULL), @"automatic legacy reconciliation does not consume conflict");
  Check(!SSPreparationOrphanSnapshot(next, target, nextBinding, state, nil, ^SSPreparationActivity {return SSPreparationActivityActive;}, NULL), @"active processes block mixed recovery");
  NSMutableDictionary *authorized = [[NSJSONSerialization JSONObjectWithData:request options:0 error:NULL] mutableCopy];
  authorized[@"installationAuthorized"] = @YES;
  authorized[@"launchAfterInstallation"] = @YES;
  NSData *grant = [NSJSONSerialization dataWithJSONObject:authorized options:0 error:NULL];
  assert([grant writeToURL:state atomically:NO]);
  Check(!SSPreparationOrphanPlan(next, target, nextBinding, state, NULL), @"a granted newer native request must remain untouched");
  assert([request writeToURL:state atomically:NO]);
  NSMutableArray *entries = [NSMutableArray array];
  for (NSUInteger i = 0; i < 127; i++)
    [entries addObject:@{@"operation":[NSString stringWithFormat:@"%064lx", (unsigned long)i],
      @"request":SSObservationDigest(request), @"journal":SSObservationDigest(historical), @"source":source.path, @"target":target.path}];
  NSString *ledger = [store stringByAppendingPathComponent:@"retired.plist"];
  NSData *full = [NSPropertyListSerialization dataWithPropertyList:@{@"schema":@"1", @"entries":entries} format:NSPropertyListBinaryFormat_v1_0 options:0 error:NULL];
  assert([full writeToFile:ledger atomically:YES] && chmod(ledger.fileSystemRepresentation, 0600) == 0);
  NSError *capacity = nil;
  Check(!SSPreparationOrphanPlan(next, target, nextBinding, state, &capacity) && capacity.code == ENOSPC,
    @"both retirements must fit before either transaction is changed");
  Check([Bytes(store) isEqual:historical] && [[NSData dataWithContentsOfURL:state] isEqual:request],
    @"blocked repair leaves both originals intact");
  assert([Manager removeItemAtPath:ledger error:NULL]);
  NSDictionary *proof = SSPreparationOrphanSnapshot(next, target, nextBinding, state, nil, idle, NULL);
  assert(proof);
  NSString *oldArchive = [store stringByAppendingPathComponent:[NSString stringWithFormat:@"superseded-%@.plist", SSObservationDigest(historical)]];
  NSError *changed = nil;
  Check(!SSPreparationRepair(next, target, nextBinding, state, proof, idle, ^BOOL(__unused NSError **error) {
    assert([grant writeToURL:state atomically:YES] && chmod(state.path.fileSystemRepresentation, 0600) == 0);
    return YES;
  }, &changed) && changed.code == ESTALE, @"authorization during signature verification invalidates the observation");
  Check([Bytes(store) isEqual:historical] && [[NSData dataWithContentsOfURL:state] isEqual:grant] &&
      ![Manager fileExistsAtPath:oldArchive] && ![Manager fileExistsAtPath:ledger],
      @"late authorization preserves both live records without starting retirement");
  assert([request writeToURL:state atomically:NO]);
  proof = SSPreparationOrphanSnapshot(next, target, nextBinding, state, nil, idle, NULL);
  assert(proof);
  __block BOOL activated = NO;
  Check(!SSPreparationRepair(next, target, nextBinding, state, proof, ^SSPreparationActivity {
    return activated ? SSPreparationActivityActive : SSPreparationActivityAbsent;
  }, ^BOOL(__unused NSError **error) { activated = YES; return YES; }, NULL),
      @"late process activity blocks retirement after signature verification");
  Check([Bytes(store) isEqual:historical] && ![Manager fileExistsAtPath:oldArchive] &&
      ![Manager fileExistsAtPath:ledger], @"late activity leaves retirement untouched");
  BOOL (^verify)(NSError **) = ^BOOL(__unused NSError **error) {return YES;};
  NSString *archive = [store stringByAppendingPathComponent:[NSString stringWithFormat:@"superseded-state-%@.plist", SSObservationDigest(request)]];
  Directory(archive);
  Check(!SSPreparationRepair(next, target, nextBinding, state, proof, idle, verify, NULL), @"state archive failure leaves new request intact");
  Check([[NSData dataWithContentsOfURL:state] isEqual:request], @"the remaining request retains original bytes");
  assert([Manager removeItemAtPath:archive error:NULL]);
  SSPreparationClose();
  assert(SSPreparationOpenDirectory(store, NULL));
  Check(SSPreparationRepair(next, target, nextBinding, state, proof, idle, verify, NULL), @"repair resumes after the historical journal was retired");
  Check(![Manager fileExistsAtPath:state.path], @"retired unauthorized state was consumed");
  Check([[NSData dataWithContentsOfFile:archive] isEqual:request], @"new request archive preserves bytes");
  Check([[NSData dataWithContentsOfFile:oldArchive] isEqual:historical], @"historical archive preserves bytes");
  Check(SSPreparationRepair(next, target, nextBinding, state, proof, idle, verify, NULL), @"complete native recovery is retryable for Desktop intent");
  Check(!SSPreparationCopy(source, target, binding, NULL) && !SSPreparationCopy(next, target, nextBinding, NULL), @"both retired sources are denied replay");
  NSURL *fresh = Bundle([fixture stringByAppendingPathComponent:@"cache/update.fresh/ScholarSeed.app"]);
  Check(SSPreparationCopy(fresh, target, Binding(@"d"), NULL) != nil, @"a separately bound fresh source can prepare normally");
  SSPreparationClose();
  SSCleanupClose();
}
int main(int argc, const char **argv) {
  @autoreleasepool {
    assert(argc == 2 && geteuid() != 0);
    Manager = NSFileManager.defaultManager;
    char canonical[PATH_MAX];
    assert(realpath(Directory(@(argv[1])).fileSystemRepresentation, canonical));
    Root = @(canonical);
    TrustRefusals();
    PublishedConflict();
    for (NSString *name in @[@"cleanup-history-auto", @"cleanup-history-repair", @"cleanup-awaiting-launch", @"cleanup-pending", @"cleanup-race",
        @"machine", @"repair-resume", @"source-live", @"candidate-live", @"source-link", @"candidate-link", @"signature", @"target-race", @"journal-race", @"ownership", @"archive-link", @"archive-corrupt", @"save", @"same-binding", @"different-target", @"new-protocol", @"interrupted-auto", @"interrupted-repair", @"interrupted-changed-parent", @"interrupted-source-live", @"unversioned-persistent", @"partial-archive"]) {
      NSString *fixture = Directory([Root stringByAppendingPathComponent:name]);
      NSString *store = Directory([fixture stringByAppendingPathComponent:@"preparation"]);
      NSString *cleanup = Directory([fixture stringByAppendingPathComponent:@"cleanup"]);
      NSURL *source = Bundle([fixture stringByAppendingPathComponent:@"cache/update.old/ScholarSeed.app"]);
      NSURL *target = Bundle([fixture stringByAppendingPathComponent:@"installed/ScholarSeed.app"]);
      NSURL *next = Bundle([fixture stringByAppendingPathComponent:@"cache/update.new/ScholarSeed.app"]);
      NSDictionary *binding = Binding(@"a"), *nextBinding = Binding(@"c");
      assert(SSCleanupOpenDirectory(cleanup, NULL));
      BOOL awaitingLaunch = [name isEqual:@"cleanup-awaiting-launch"];
      BOOL cleanupPending = [name isEqual:@"cleanup-pending"];
      NSURL *committedSource = nil;
      NSData *cleanupBefore = nil;
      if ([name hasPrefix:@"cleanup-"]) {
        committedSource = Bundle([fixture stringByAppendingPathComponent:@"cache/update.committed/ScholarSeed.app"]);
        NSURL *stage = Bundle([fixture stringByAppendingPathComponent:@"cleanup-stage/ScholarSeed.app"]);
        NSURL *previous = Bundle([fixture stringByAppendingPathComponent:@"cleanup-previous/ScholarSeed.app"]);
        assert(SSCleanupCommit(committedSource, stage, previous, target, target, NULL));
        if (!awaitingLaunch) assert(SSCleanupMarkLaunched(committedSource, target));
        if (!cleanupPending) assert(SSCleanupDrain(target));
        cleanupBefore = Bytes(cleanup);
      }
      assert(SSPreparationOpenDirectory(store, NULL));
      NSURL *candidate = SSPreparationCopy(source, target, binding, NULL); assert(candidate);
      assert(SSPreparationRecordFailure(source, target, binding, ETIMEDOUT, NULL));
      SSPreparationClose();
      NSMutableDictionary *journal = [NSPropertyListSerialization propertyListWithData:Bytes(store) options:NSPropertyListMutableContainers format:NULL error:NULL];
      BOOL interrupted = [name hasPrefix:@"interrupted-"];
      if (!interrupted && ![name isEqual:@"new-protocol"]) {
        [journal[@"record"] removeObjectForKey:@"terminalVersion"];
        if ([name isEqual:@"unversioned-persistent"]) journal[@"record"][@"persistent"] = journal[@"record"][@"persistent"] ?: @{};
        else [journal[@"record"] removeObjectForKey:@"persistent"];
      }
      if ([name isEqual:@"interrupted-changed-parent"]) journal[@"record"][@"persistent"][@"parent"] = @"different";
      if ([name isEqual:@"ownership"]) journal[@"record"][@"ownership"] = @YES;
      Write(store, journal);
      NSString *oldDirectory = candidate.path.stringByDeletingLastPathComponent;
      if (![name isEqual:@"candidate-live"]) assert([Manager removeItemAtPath:oldDirectory error:NULL]);
      if (![name isEqual:@"source-live"] && ![name isEqual:@"interrupted-source-live"]) assert([Manager removeItemAtPath:source.path.stringByDeletingLastPathComponent error:NULL]);
      if ([name isEqual:@"source-link"]) assert(symlink(next.path.stringByDeletingLastPathComponent.fileSystemRepresentation, source.path.stringByDeletingLastPathComponent.fileSystemRepresentation) == 0);
      if ([name isEqual:@"candidate-link"]) assert(symlink(next.path.stringByDeletingLastPathComponent.fileSystemRepresentation, oldDirectory.fileSystemRepresentation) == 0);
      if (!interrupted) {
        assert([Manager moveItemAtPath:target.path toPath:[target.path stringByAppendingString:@".previous"] error:NULL]);
        Bundle(target.path);
      }
      NSData *before = Bytes(store);
      NSString *archive = [store stringByAppendingPathComponent:[NSString stringWithFormat:@"superseded-%@.plist", SSObservationDigest(before)]];
      if ([name isEqual:@"archive-link"]) assert(symlink([store stringByAppendingPathComponent:@"journal.plist"].fileSystemRepresentation, archive.fileSystemRepresentation) == 0);
      if ([name isEqual:@"archive-corrupt"]) { assert([@"corrupt" writeToFile:archive atomically:YES encoding:NSUTF8StringEncoding error:NULL]); assert(chmod(archive.fileSystemRepresentation, 0600) == 0); }
      if ([name isEqual:@"partial-archive"]) { assert([@"partial" writeToFile:[archive stringByAppendingString:@".next"] atomically:YES encoding:NSUTF8StringEncoding error:NULL]); assert(chmod([archive stringByAppendingString:@".next"].fileSystemRepresentation, 0600) == 0); }
      if ([name isEqual:@"save"]) Directory([store stringByAppendingPathComponent:@"journal.next"]);
      if ([name isEqual:@"same-binding"]) nextBinding = binding;
      if ([name isEqual:@"different-target"]) target = Bundle([fixture stringByAppendingPathComponent:@"other/ScholarSeed.app"]);
      if ([name isEqual:@"cleanup-history-repair"]) {
        SSCleanupClose();
        assert(SSCleanupOpenMaintenanceDirectory(cleanup, NULL));
      }
      assert(SSPreparationOpenDirectory(store, NULL));
      Check(SSPreparationRecoverFailure(next, target, nextBinding, NULL, NULL) == SSPreparationFailureInvalid, @"normal admission does not guess an orphan outcome");
      NSUInteger __block verifications = 0;
      BOOL (^verify)(NSError **) = ^BOOL(NSError **error) {
        (void)error; verifications++;
        if ([name isEqual:@"target-race"]) {
          assert([Manager moveItemAtPath:target.path toPath:[target.path stringByAppendingString:@".raced"] error:NULL]);
          Bundle(target.path);
        }
        if ([name isEqual:@"journal-race"]) Write(store, journal);
        if ([name isEqual:@"cleanup-race"]) WriteBytes(cleanup, cleanupBefore);
        return ![name isEqual:@"signature"];
      };
      if (awaitingLaunch || cleanupPending) {
        NSURL *state = UnauthorizedRequest(fixture, next, target, nextBinding);
        Check(!SSPreparationOrphanPlan(next, target, nextBinding, state, NULL), @"repair planning refuses unfinished cleanup transactions");
      }
      BOOL recovered;
      BOOL nativeRepair = [@[@"machine", @"repair-resume", @"cleanup-history-repair", @"interrupted-repair"] containsObject:name];
      if (nativeRepair) {
        NSURL *state = UnauthorizedRequest(fixture, next, target, nextBinding);
        SSPreparationActivity (^idle)(void) = ^SSPreparationActivity {return SSPreparationActivityAbsent;};
        if ([name isEqual:@"machine"]) {
          for (id malformed in @[@[], @[@"first", @"second"], @"invalid", @42, @{@"schema":@"1", @"record":@[]}, @{@"schema":@"1", @"record":@42}]) {
            NSData *invalid = [NSPropertyListSerialization dataWithPropertyList:malformed format:NSPropertyListBinaryFormat_v1_0 options:0 error:NULL];
            NSString *journalPath = [store stringByAppendingPathComponent:@"journal.plist"];
            assert([invalid writeToFile:journalPath atomically:YES]); assert(chmod(journalPath.fileSystemRepresentation, 0600) == 0);
            NSError *error = nil;
            Check(!SSPreparationReconcile(next, target, nextBinding, verify, &error) && error.code == ESTALE, @"malformed reread journal refuses reconciliation without throwing");
            error = nil;
            Check(!SSPreparationOrphanSnapshot(next, target, nextBinding, state, nil, idle, &error) && error.code == ESTALE, @"malformed current journal refuses orphan qualification without throwing");
            Check(verifications == 0 && [Bytes(store) isEqual:invalid], @"malformed journals neither enter verification nor mutate evidence");
            assert([before writeToFile:journalPath atomically:YES]); assert(chmod(journalPath.fileSystemRepresentation, 0600) == 0);
          }
        }
        Check(SSPreparationOrphanPlan(next, target, nextBinding, state, NULL) != nil, @"repair planning accepts qualified historical records");
        NSDictionary *proof = SSPreparationOrphanSnapshot(next, target, nextBinding, state, nil, idle, NULL); assert(proof);
        if ([name isEqual:@"machine"]) {
          for (id malformed in @[@[], @[@"first", @"second"], @"invalid", @42, @{@"schema":@"1", @"record":@[]}, @{@"schema":@"1", @"record":@42}]) {
            NSMutableDictionary *invalidProof = [proof mutableCopy];
            invalidProof[@"journalBytes"] = [[NSPropertyListSerialization dataWithPropertyList:malformed format:NSPropertyListBinaryFormat_v1_0 options:0 error:NULL] base64EncodedStringWithOptions:0];
            NSError *error = nil;
            NSInteger expectedCode = [malformed isKindOfClass:NSDictionary.class] ? EINVAL : ESTALE;
            Check(!SSPreparationOrphanSnapshot(next, target, nextBinding, state, invalidProof, idle, &error) && error.code == expectedCode, @"malformed archived proof refuses without throwing");
            Check([Bytes(store) isEqual:before], @"invalid archived proof leaves native journal unchanged");
          }
        }
        if ([name isEqual:@"repair-resume"]) {
          assert(SSPreparationReconcile(next, target, nextBinding, verify, NULL));
          SSPreparationClose(); assert(SSPreparationOpenMaintenanceDirectory(store, NULL));
          Check(SSPreparationOrphanSnapshot(next, target, nextBinding, state, proof, idle, NULL) != nil, @"interrupted native retirement reopens only with its exact archived proof");
        }
        recovered = SSPreparationRepair(next, target, nextBinding, state, proof, idle, verify, NULL);
        Check(![Manager fileExistsAtPath:state.path], @"native repair consumes the exact unauthorized pending request");
        Check(SSPreparationOrphanSnapshot(next, target, nextBinding, state, proof, idle, NULL) != nil, @"native proof survives complete retirement for Desktop WAL continuation");
      } else recovered = SSPreparationReconcile(next, target, nextBinding, verify, NULL);
      BOOL success = [name isEqual:@"interrupted-auto"] || [name isEqual:@"interrupted-repair"] || [@[@"cleanup-history-auto", @"cleanup-history-repair", @"machine", @"repair-resume", @"partial-archive"] containsObject:name];
      Check(recovered == success, [name stringByAppendingString:@" reconciliation result"]);
      if (cleanupBefore) {
        Check([Bytes(cleanup) isEqual:cleanupBefore], @"succession preserves the original cleanup journal bytes");
        Check(SSCleanupKnownRequest(committedSource), @"the original commit still fences replay");
      }
      if (awaitingLaunch || cleanupPending) Check(verifications == 0, @"unfinished transactions refuse before fresh signature verification");
      if ([name isEqual:@"cleanup-race"]) Check(verifications == 1, @"replacing the cleanup journal during verification refuses even with identical bytes");
      if (success) {
        Check(verifications == ([name isEqual:@"repair-resume"] ? 2u : 1u), @"fresh request trust is verified before retirement");
        Check([[NSData dataWithContentsOfFile:archive] isEqual:before], @"retirement retains the exact legacy journal bytes");
        if ([name isEqual:@"interrupted-repair"]) {
          Check(SSPreparationRecoverFailure(next, target, nextBinding, NULL, NULL) == SSPreparationFailureInvalid,
            @"repair fences the pending source as well as the historical source");
          next = Bundle([fixture stringByAppendingPathComponent:@"cache/update.fresh/ScholarSeed.app"]);
          nextBinding = Binding(@"d");
        }
        Check(SSPreparationRecoverFailure(next, target, nextBinding, NULL, NULL) == SSPreparationFailureNone, @"retirement does not grant installation or replay the old failure");
        SSPreparationClose(); assert(SSPreparationOpenDirectory(store, NULL));
        if (cleanupBefore || interrupted) {
          Bundle(source.path);
          Check(!SSPreparationCopy(source, target, binding, NULL), @"the retired preparation cannot replay after reopening");
        }
        NSURL *prepared = SSPreparationCopy(next, target, nextBinding, NULL);
        Check(prepared != nil && SSPreparationValidate(next, target, nextBinding, prepared, NULL), @"reopening continues through normal candidate preparation and validation");
        Check(!SSPreparationValidate(next, target, binding, prepared, NULL), @"old request cannot use the new prepared candidate");
        Check([Manager fileExistsAtPath:next.path] && [Manager fileExistsAtPath:target.path], @"recovery preserves current application and selected update");
        assert([Manager removeItemAtPath:prepared.path.stringByDeletingLastPathComponent error:NULL]);
      } else {
        Check([Bytes(store) isEqual:before], @"refused or failed recovery preserves the original journal");
      }
      SSPreparationClose(); SSCleanupClose();
      if ([Manager fileExistsAtPath:oldDirectory] && ![name isEqual:@"candidate-link"]) assert([Manager removeItemAtPath:oldDirectory error:NULL]);
      NSLog(@"[shipit-succession-test] %@ PASS", name);
    }
    NSLog(@"[shipit-succession-test] passed=%lu", (unsigned long)Passed);
  }
  return 0;
}
