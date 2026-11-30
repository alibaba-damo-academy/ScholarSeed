#import "cleanup.h"
#import "preparation.h"
#import "readiness.h"
#include <assert.h>
#include <errno.h>
#include <fcntl.h>
#include <sys/file.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>

static NSFileManager *Manager;
static NSUInteger Passed;
static NSUInteger PreferenceWrites;

#if !defined(CFPreferencesSetValue) || !defined(CFPreferencesSynchronize)
#error readonly preference contracts require compile-time preference stubs
#endif

void SSReadOnlyPreferenceSet(CFStringRef key, CFPropertyListRef value, CFStringRef application, CFStringRef user, CFStringRef host) {
    (void)key; (void)value; (void)application; (void)user; (void)host;
    PreferenceWrites++;
}

Boolean SSReadOnlyPreferenceSync(CFStringRef application, CFStringRef user, CFStringRef host) {
    (void)application; (void)user; (void)host;
    PreferenceWrites++;
    return false;
}

static void Check(BOOL value, NSString *name) {
    if (!value) NSLog(@"FAIL %@", name);
    assert(value);
    Passed++;
}

static NSString *Directory(NSString *path) {
    assert([Manager createDirectoryAtPath:path withIntermediateDirectories:YES attributes:@{NSFilePosixPermissions:@0700} error:NULL]);
    return path;
}

static NSURL *Bundle(NSString *path) {
    Directory([path stringByAppendingPathComponent:@"Contents"]);
    return [NSURL fileURLWithPath:path];
}

static NSDictionary *Read(NSString *path) {
    return [NSPropertyListSerialization propertyListWithData:[NSData dataWithContentsOfFile:path] options:NSPropertyListMutableContainers format:NULL error:NULL];
}

static void Write(NSString *path, NSDictionary *record) {
    NSData *bytes = [NSPropertyListSerialization dataWithPropertyList:record format:NSPropertyListBinaryFormat_v1_0 options:0 error:NULL];
    assert([bytes writeToFile:path atomically:NO]);
    assert(chmod(path.fileSystemRepresentation, 0600) == 0);
}

static void Abandon(NSString *root, NSDictionary *binding) {
    NSString *cleanup = Directory([root stringByAppendingPathComponent:@"abandon-cleanup"]);
    NSString *preparation = Directory([root stringByAppendingPathComponent:@"abandon-preparation"]);
    NSURL *source = Bundle([root stringByAppendingPathComponent:@"abandon-update/source.app"]);
    NSURL *target = Bundle([root stringByAppendingPathComponent:@"abandon-target.app"]);
    assert(SSCleanupOpenDirectory(cleanup, NULL));
    SSCleanupClose();
    assert(SSPreparationOpenDirectory(preparation, NULL));
    assert(SSPreparationCopy(source, target, binding, NULL));
    SSPreparationClose();
    assert(SSReadinessPublishBound(source, target, binding, YES, 0, NULL));
    assert(SSCleanupOpenMaintenanceDirectory(cleanup, NULL));
    assert(SSPreparationOpenMaintenanceDirectory(preparation, NULL));
    SSPreparationActivity (^idle)(void) = ^SSPreparationActivity { return SSPreparationActivityAbsent; };
    NSDictionary *(^verified)(NSError **) = ^NSDictionary *(NSError **error) {
        return SSPreparationAbandonSnapshot(preparation, source, target, binding, NO, error);
    };
    NSDictionary *snapshot = verified(NULL);
    assert(snapshot);
    NSError *error = nil;
    Check(!SSPreparationAbandon(source, target, binding, snapshot,
        ^SSPreparationActivity { return SSPreparationActivityActive; }, verified, &error) && error.code == EBUSY,
        @"still-active helper cannot publish abandonment");
    Check(!SSPreparationAbandon(source, target, binding, snapshot, idle,
        ^NSDictionary *(NSError **failure) { (void)failure; return nil; }, NULL),
        @"unverified grant or rollback state cannot publish abandonment");
    Check(SSReadinessReadBound(source, target, binding, NULL) == SSReadinessReady,
        @"refused abandonment preserves readiness");
    Check(SSPreparationAbandon(source, target, binding, snapshot, idle, verified, NULL),
        @"idle prepared transaction becomes cancelled without an existing failure");
    Check(SSPreparationAbandon(source, target, binding, verified(NULL), idle, verified, NULL),
        @"interrupted abandonment can be retried with the same scope");
    SSPreparationClose(); SSCleanupClose();
    error = nil;
    Check(SSReadinessReadBound(source, target, binding, &error) == SSReadinessFailed && error.code == ECANCELED,
        @"abandonment replaces readiness with a bound cancellation");
    NSDictionary *journal = Read([preparation stringByAppendingPathComponent:@"journal.plist"]);
    Check(journal[@"record"][@"failure"][@"publication"] != nil && journal[@"record"][@"failure"][@"launched"] == nil,
        @"abandonment commits terminal evidence without relaunching");
}

static NSDictionary *EarlierMount(NSDictionary *capture, unsigned int mask) {
    NSMutableDictionary *result = [capture mutableCopy];
    for (NSString *part in @[@"parent", @"item", @"contents"]) {
        NSMutableDictionary *identity = [capture[part] mutableCopy];
        if (!identity) continue;
        NSNumber *previous = identity[@"dev"];
        assert(mask && [previous isKindOfClass:NSNumber.class]);
        identity[@"dev"] = @([previous unsignedLongLongValue] ^ mask);
        assert(![identity[@"dev"] isEqual:previous]);
        result[part] = identity;
    }
    return result;
}
static void SetEarlierTerminalMount(NSString *journal, unsigned int mask) {
    NSDictionary *disk = Read(journal);
    NSMutableDictionary *record = disk[@"record"], *failure = record[@"failure"], *publication = failure[@"publication"];
    for (NSString *key in @[@"source", @"target", @"directory", @"candidate"]) {
        record[key] = EarlierMount(record[key], mask);
        publication[key] = record[key];
    }
    failure[@"target"] = publication[@"failureTarget"] = record[@"target"];
    Write(journal, disk);
}
static void AbandonMissing(NSString *root, NSDictionary *binding, BOOL remounted) {
    NSString *cleanup = Directory([root stringByAppendingPathComponent:@"cleanup"]);
    NSString *preparation = Directory([root stringByAppendingPathComponent:@"preparation"]);
    NSURL *source = Bundle([root stringByAppendingPathComponent:@"update/source.app"]);
    NSURL *target = Bundle([root stringByAppendingPathComponent:@"target.app"]);
    NSURL *state = [NSURL fileURLWithPath:[Directory([root stringByAppendingPathComponent:@"com.scholarseed.fixture.ShipIt"]) stringByAppendingPathComponent:@"ShipItState.plist"]];
    NSMutableDictionary *request = [@{@"bundleIdentifier":@"com.scholarseed.fixture", @"binding":binding,
        @"updateBundleURL":source.absoluteString, @"targetBundleURL":target.absoluteString,
        @"installationAuthorized":@NO, @"launchAfterInstallation":@NO, @"useUpdateBundleName":@YES} mutableCopy];
    assert([[NSJSONSerialization dataWithJSONObject:request options:0 error:NULL] writeToURL:state atomically:NO]);
    assert(chmod(state.fileSystemRepresentation, 0600) == 0);
    assert(SSCleanupOpenDirectory(cleanup, NULL));
    SSCleanupClose();
    assert(SSPreparationOpenDirectory(preparation, NULL));
    NSURL *candidate = SSPreparationCopy(source, target, binding, NULL);
    assert(candidate);
    SSPreparationClose();
    assert(SSReadinessPublishBound(source, target, binding, YES, 0, NULL));
    if (!remounted) {
        // The journal and its lock remain readable at the moved location; the copy moved with its parent.
        NSString *moved = [root stringByAppendingPathComponent:@"relocated-preparation"];
        assert([Manager moveItemAtPath:preparation toPath:moved error:NULL]);
        NSString *journal = [moved stringByAppendingPathComponent:@"journal.plist"];
        NSData *before = [NSData dataWithContentsOfFile:journal];
        NSError *error = nil;
        Check(!SSPreparationAbandonSnapshot(moved, source, target, binding, YES, &error) && error.code == ESTALE,
            @"a missing recorded parent cannot prove abandonment of the moved copy");
        Check(before && [[NSData dataWithContentsOfFile:journal] isEqual:before] &&
            SSReadinessReadBound(source, target, binding, NULL) == SSReadinessReady,
            @"inconclusive parent absence preserves the journal and readiness");
        assert([Manager moveItemAtPath:moved toPath:preparation error:NULL]);
        assert([Manager fileExistsAtPath:candidate.path]);
    }
    assert([Manager removeItemAtURL:candidate.URLByDeletingLastPathComponent error:NULL]);
    NSString *journal = [preparation stringByAppendingPathComponent:@"journal.plist"];
    NSMutableDictionary *initial = [Read(journal) mutableCopy];
    NSDictionary *original = Read(journal)[@"record"];
    NSDictionary *sourceIdentity = original[@"source"];
    NSDictionary *targetIdentity = original[@"target"];
    void (^expectStale)(BOOL, NSString *) = ^(BOOL allowMissing, NSString *label) {
        NSError *error = nil;
        NSDictionary *snapshot = SSPreparationAbandonSnapshot(preparation, source, target, binding, allowMissing, &error);
        Check(!snapshot && [error.domain isEqual:NSPOSIXErrorDomain] && error.code == ESTALE, label);
    };
    if (remounted) {
        NSMutableDictionary *record = initial[@"record"];
        NSDictionary *persistent = record[@"persistent"];
        assert(persistent);
        // Simulate the old mount device number without changing the probed objects.
        for (NSString *key in @[@"source", @"target", @"directory", @"candidate"]) {
            for (NSString *part in @[@"parent", @"item", @"contents"]) {
                NSMutableDictionary *identity = record[key][part];
                if (identity) identity[@"dev"] = @([identity[@"dev"] unsignedLongLongValue] ^ 1ULL);
            }
        }
        [record removeObjectForKey:@"persistent"];
        Write(journal, initial);
        expectStale(YES, @"legacy mount-device change has no persistent identity proof");
        NSMutableDictionary *substituted = [persistent mutableCopy];
        substituted[@"parent"] = persistent[@"source"][@"item"];
        assert(![substituted isEqual:persistent]);
        record[@"persistent"] = substituted;
        Write(journal, initial);
        expectStale(YES, @"another persistent directory identity refuses the cancellation");
        record[@"persistent"] = persistent;
        NSMutableDictionary *item = record[@"source"][@"item"];
        for (NSString *field in @[@"ino", @"uid"]) {
            NSNumber *originalValue = item[field];
            item[field] = @(originalValue.unsignedLongLongValue ^ 1ULL);
            Write(journal, initial);
            expectStale(YES, [NSString stringWithFormat:@"a changed %@ refuses the remounted source", field]);
            item[field] = originalValue;
        }
        Write(journal, initial);
    }
    expectStale(NO, @"missing copy requires explicit qualification");
    SSPreparationActivity (^idle)(void) = ^SSPreparationActivity { return SSPreparationActivityAbsent; };
    NSString *nextAck = [[source.path stringByDeletingLastPathComponent] stringByAppendingPathComponent:@".scholarseed-prepare.next"];
    assert(symlink("fixture-missing", nextAck.fileSystemRepresentation) == 0);
    NSDictionary *cancelledJournal = nil;
    for (NSUInteger attempt = 0; attempt < 3; attempt++) {
        assert(SSCleanupOpenMaintenanceDirectory(cleanup, NULL));
        assert(SSPreparationOpenMaintenanceDirectory(preparation, NULL));
        NSDictionary *snapshot = SSPreparationAbandonSnapshot(preparation, source, target, binding, YES, NULL);
        Check(snapshot[@"missingCandidate"] != nil, @"absent private copy is bound to the held source and target");
        NSDictionary *(^verify)(NSError **) = ^NSDictionary *(NSError **error) {
            return SSPreparationAbandonSnapshot(preparation, source, target, binding, YES, error);
        };
        if (attempt == 1) {
            NSError *busy = nil;
            Check(!SSPreparationAbandon(source, target, binding, snapshot, ^{ return SSPreparationActivityUnknown; },
                verify, &busy) && busy.code == EBUSY, @"uncertain activity after restart cannot resume cancellation");
        }
        BOOL abandoned = SSPreparationAbandon(source, target, binding, snapshot, idle, verify, NULL);
        Check(abandoned == (attempt > 0), @"interrupted acknowledgement can be republished from the same cancellation");
        NSDictionary *current = SSPreparationAbandonSnapshot(preparation, source, target, binding, YES, NULL)[@"journal"];
        if (attempt == 0) cancelledJournal = current;
        Check(current && [current isEqual:cancelledJournal], @"reopened sessions never replace the cancelled journal on retry");
        SSPreparationClose(); SSCleanupClose();
        if (attempt == 0) assert(unlink(nextAck.fileSystemRepresentation) == 0);
    }
    if (remounted) {
        NSString *ack = [source.path.stringByDeletingLastPathComponent stringByAppendingPathComponent:@".scholarseed-prepare.plist"];
        NSMutableDictionary *earlier = [Read(ack) mutableCopy];
        earlier[@"source"] = EarlierMount(earlier[@"source"], 1);
        earlier[@"target"] = EarlierMount(earlier[@"target"], 1);
        SetEarlierTerminalMount(journal, 1);
        Write(ack, earlier);
        NSData *previousReceipt = [NSData dataWithContentsOfFile:ack];
        BOOL (^resume)(void) = ^BOOL {
            assert(SSCleanupOpenMaintenanceDirectory(cleanup, NULL));
            assert(SSPreparationOpenMaintenanceDirectory(preparation, NULL));
            NSDictionary *(^verify)(NSError **) = ^NSDictionary *(NSError **failure) {
                return SSPreparationAbandonSnapshot(preparation, source, target, binding, YES, failure);
            };
            BOOL result = SSPreparationAbandon(source, target, binding, verify(NULL), idle, verify, NULL);
            assert(SSPreparationCloseChecked(NULL) && SSCleanupCloseChecked(NULL));
            return result;
        };
        // Interrupt after the rebinding journal is durable but before receipt publication.
        assert(symlink("fixture-missing", nextAck.fileSystemRepresentation) == 0);
        Check(!resume() && Read(journal)[@"record"][@"failure"][@"previousReceipt"] != nil,
            @"rebind durably remembers the exact previous cancellation");
        assert(unlink(nextAck.fileSystemRepresentation) == 0);
        SetEarlierTerminalMount(journal, 2);
        NSMutableDictionary *different = [Read(ack) mutableCopy];
        different[@"source"][@"contents"][@"ino"] = @0;
        Write(ack, different);
        Check(!resume(), @"a different prior scoped receipt cannot be replaced on another remount");
        Write(ack, @{@"schema":@1, @"source":sourceIdentity, @"target":targetIdentity, @"ready":@YES, @"code":@0, @"binding":binding});
        Check(!resume(), @"a changed predecessor cannot be downgraded to an ordinary readiness receipt");
        assert([previousReceipt writeToFile:ack atomically:NO]);
        Check(resume() && resume(), @"successive remounts recover the original scoped receipt and permit idempotent retries");
        Check([Read(ack)[@"source"] isEqual:sourceIdentity] && [Read(ack)[@"target"] isEqual:targetIdentity],
            @"the republished receipt identifies the current mount");
    }
    NSDictionary *record = Read(journal)[@"record"];
    Check([record[@"source"] isEqual:sourceIdentity] && [record[@"target"] isEqual:targetIdentity] &&
        [record[@"failure"][@"code"] isEqual:@(ECANCELED)] && record[@"failure"][@"publication"] != nil &&
        record[@"failure"][@"launched"] == nil, @"terminal evidence retains the exact current installation and cached source");
    NSError *error = nil;
    Check(SSReadinessReadBound(source, target, binding, &error) == SSReadinessFailed && error.code == ECANCELED,
        @"bound cancellation acknowledgement fences the abandoned source");
    assert(SSCleanupOpenExistingDirectory(cleanup, NULL));
    assert(SSPreparationOpenExistingDirectory(preparation, NULL));
    Check(SSPreparationRetrySnapshot(source, target, binding, state, idle, NULL) != nil,
        @"fresh preparation can qualify the native cancellation under its locks");
    request[@"installationAuthorized"] = @YES;
    request[@"launchAfterInstallation"] = @YES;
    assert([[NSJSONSerialization dataWithJSONObject:request options:0 error:NULL] writeToURL:state atomically:NO]);
    Check(!SSPreparationRetrySnapshot(source, target, binding, state, idle, NULL),
        @"a lost copy cannot qualify an authorized request as cancelled");
    if (!remounted) {
        request[@"installationAuthorized"] = @NO;
        request[@"launchAfterInstallation"] = @NO;
        request[@"bundleIdentifier"] = @"com.scholarseed.other";
        assert([[NSJSONSerialization dataWithJSONObject:request options:0 error:NULL] writeToURL:state atomically:NO]);
        Check(!SSPreparationRetrySnapshot(source, target, binding, state, idle, NULL),
            @"a cancellation from another job label cannot qualify the missing copy");
        request[@"bundleIdentifier"] = @"com.scholarseed.fixture";
        assert([[NSJSONSerialization dataWithJSONObject:request options:0 error:NULL] writeToURL:state atomically:NO]);
        Check(SSPreparationRetrySnapshot(source, target, binding, state, idle, NULL) != nil,
            @"restoring the bound job name restores eligibility with no cleanup evidence");
        SSCleanupClose();
        assert(SSCleanupOpenDirectory(cleanup, NULL));
        NSURL *stage = Bundle([root stringByAppendingPathComponent:@"competing/stage.app"]);
        NSURL *previous = Bundle([root stringByAppendingPathComponent:@"competing/previous.app"]);
        NSURL *other = Bundle([root stringByAppendingPathComponent:@"competing/other.app"]);
        assert(SSCleanupCommit(source, stage, previous, other, other, NULL));
        SSCleanupClose();
        assert(SSCleanupOpenExistingDirectory(cleanup, NULL));
        Check(SSCleanupKnownRequest(source) && !SSCleanupCommittedRequest(source, target) &&
            !SSPreparationRetrySnapshot(source, target, binding, state, idle, NULL),
            @"a known cleanup for a different target precludes missing-copy cancellation evidence");
    }
    SSPreparationClose(); SSCleanupClose();
    assert(SSPreparationOpenDirectory(preparation, NULL));
    Check(SSPreparationCopy(source, target, binding, NULL) == nil, @"cancelled source cannot be prepared again");
    NSURL *successor = Bundle([root stringByAppendingPathComponent:@"next/source.app"]);
    NSMutableDictionary *nextBinding = [binding mutableCopy];
    nextBinding[@"requestId"] = [@"c" stringByPaddingToLength:64 withString:@"c" startingAtIndex:0];
    Check(SSPreparationCopy(successor, target, nextBinding, NULL) != nil,
        @"a fresh source and binding can be prepared normally");
    SSPreparationClose();
}

static void Maintenance(NSString *root, NSURL *source, NSURL *target) {
    NSString *directory = Directory([root stringByAppendingPathComponent:@"maintenance"]);
    NSString *lock = [directory stringByAppendingPathComponent:@"lock"];
    NSError *error = nil;
    Check(!SSCleanupOpenMaintenanceDirectory(directory, &error) && error.code == ENOENT, @"maintenance requires an existing cleanup lock");
    Check(![Manager fileExistsAtPath:lock], @"maintenance never creates a missing cleanup lock");
    error = nil;
    Check(SSCleanupOpenDirectory(directory, &error) && !error, @"absent journal open succeeds without an NSError");
    NSDictionary *first = SSCleanupMaintenanceSnapshot(&error);
    Check(first && [first[@"journal"][@"state"] isEqual:@"absent"] && !error, @"writable cleanup snapshot represents absent journal without an NSError");
    Check([first isEqual:SSCleanupMaintenanceSnapshot(&error)] && !error, @"consecutive absent cleanup snapshots match");
    Check(!SSCleanupReadOnlySnapshot(&error) && error.code == EBADF, @"writable cleanup cannot use readonly snapshot API");
    SSCleanupClose();
    assert(chmod(lock.fileSystemRepresentation, 0644) == 0);
    for (NSUInteger mode = 0; mode < 3; mode++) {
        error = nil;
        BOOL opened;
        if (mode == 0) opened = SSCleanupOpenDirectory(directory, &error);
        else if (mode == 1) opened = SSCleanupOpenExistingDirectory(directory, &error);
        else opened = SSCleanupOpenMaintenanceDirectory(directory, &error);
        Check(!opened && error.code == EPERM, @"all cleanup sessions refuse an existing nonprivate lock");
    }
    assert(chmod(lock.fileSystemRepresentation, 0600) == 0);
    error = nil;
    Check(SSCleanupOpenMaintenanceDirectory(directory, &error) && !error, @"maintenance opens an existing private lock");
    first = SSCleanupMaintenanceSnapshot(&error);
    Check(first && [first isEqual:SSCleanupMaintenanceSnapshot(&error)] && !error, @"maintenance freezes the absent cleanup baseline");
    Check(!SSCleanupReadOnlySnapshot(&error) && error.code == EBADF, @"maintenance and ordinary readonly APIs remain distinct");
    error = nil;
    Check(!SSCleanupCommit(source, source, source, target, target, &error) && error.code == EROFS, @"maintenance cannot commit cleanup");
    errno = 0;
    Check(!SSCleanupDrain(target) && errno == EROFS, @"maintenance cannot delete bundles");
    errno = 0;
    Check(!SSCleanupMarkLaunched(source, target) && errno == EROFS, @"maintenance cannot record a launch");
    NSUInteger before = PreferenceWrites;
    errno = 0;
    Check(!SSCleanupClearRollback(@"com.fixture.maintenance", @"rollback") && errno == EROFS && PreferenceWrites == before, @"maintenance cannot alter rollback preferences");
    NSString *journal = [directory stringByAppendingPathComponent:@"journal.plist"];
    Check(![Manager fileExistsAtPath:journal], @"refused maintenance mutations create no journal");
    Write(journal, @{@"schema":@"1", @"records":@[]});
    error = nil;
    Check(!SSCleanupMaintenanceSnapshot(&error) && error.code == ESTALE, @"maintenance detects cleanup journal changes after opening");
    SSCleanupClose();
    assert(SSCleanupOpenExistingDirectory(directory, NULL));
    error = nil;
    Check(!SSCleanupMaintenanceSnapshot(&error) && error.code == EBADF, @"ordinary readonly session cannot use maintenance snapshot API");
    SSCleanupClose();
}

static NSDictionary *Observe(NSString *cleanup, NSString *preparation, NSURL *source, NSURL *target, NSDictionary *binding, NSString *state) {
    SSPreparationClose();
    SSCleanupClose();
    if (!SSCleanupOpenExistingDirectory(cleanup, NULL) || !SSPreparationOpenExistingDirectory(preparation, NULL)) return nil;
    return SSPreparationFailureSnapshot(source, target, binding, [NSURL fileURLWithPath:state], ^SSPreparationActivity { return SSPreparationActivityAbsent; }, NULL);
}

int main(int argc, const char **argv) {
    @autoreleasepool {
        assert(argc == 2 && geteuid() != 0);
        NSUInteger initialPreferences = PreferenceWrites;
        CFPreferencesSetValue(CFSTR("canary"), NULL, CFSTR("com.fixture.readonly"), kCFPreferencesCurrentUser, kCFPreferencesCurrentHost);
        assert(PreferenceWrites == initialPreferences + 1);
        Manager = NSFileManager.defaultManager;
        NSString *root = Directory(@(argv[1]));
        NSString *cleanup = Directory([root stringByAppendingPathComponent:@"cleanup"]);
        NSString *preparation = Directory([root stringByAppendingPathComponent:@"preparation"]);
        NSURL *source = Bundle([root stringByAppendingPathComponent:@"update/source.app"]);
        NSURL *target = Bundle([root stringByAppendingPathComponent:@"target.app"]);
        Maintenance(root, source, target);
        NSDictionary *binding = @{@"schema":@1, @"requestId":[@"a" stringByPaddingToLength:64 withString:@"a" startingAtIndex:0], @"candidate":@"candidate", @"sha512":[@"b" stringByPaddingToLength:128 withString:@"b" startingAtIndex:0], @"size":@100};
        Abandon(root, binding);
        AbandonMissing([root stringByAppendingPathComponent:@"missing-copy"], binding, NO);
        AbandonMissing([root stringByAppendingPathComponent:@"remounted-copy"], binding, YES);
        Check(!SSCleanupOpenExistingDirectory(cleanup, NULL), @"missing cleanup lock refuses");
        Check(![Manager fileExistsAtPath:[cleanup stringByAppendingPathComponent:@"lock"]], @"inspection never creates cleanup lock");
        Check(!SSPreparationOpenExistingDirectory(preparation, NULL), @"missing preparation lock refuses");
        Check(![Manager fileExistsAtPath:[preparation stringByAppendingPathComponent:@"lock"]], @"inspection never creates preparation lock");
        assert(SSCleanupOpenDirectory(cleanup, NULL));
        SSCleanupClose();
        assert(SSPreparationOpenDirectory(preparation, NULL));
        assert(SSPreparationCopy(source, target, binding, NULL));
        assert(SSPreparationRecordFailure(source, target, binding, ETIMEDOUT, NULL));
        assert(SSPreparationFinishFailure(source, target, binding, NO, nil, nil, NULL));
        SSPreparationClose();
        NSString *state = [root stringByAppendingPathComponent:@"state.json"];
        NSDictionary *request = @{@"binding":binding, @"updateBundleURL":source.absoluteString, @"targetBundleURL":target.absoluteString, @"bundleIdentifier":@"com.fixture.desktop", @"useUpdateBundleName":@YES, @"installationAuthorized":@NO, @"launchAfterInstallation":@YES};
        assert([[NSJSONSerialization dataWithJSONObject:request options:0 error:NULL] writeToFile:state atomically:NO]);
        assert(chmod(state.fileSystemRepresentation, 0600) == 0);
        NSString *journal = [preparation stringByAppendingPathComponent:@"journal.plist"];
        NSString *ack = [source.path.stringByDeletingLastPathComponent stringByAppendingPathComponent:@".scholarseed-prepare.plist"];
        NSData *journalBefore = [NSData dataWithContentsOfFile:journal];
        NSData *ackBefore = [NSData dataWithContentsOfFile:ack];
        NSData *stateBefore = [NSData dataWithContentsOfFile:state];
        NSArray *cleanupBefore = [Manager contentsOfDirectoryAtPath:cleanup error:NULL];
        NSArray *preparationBefore = [Manager contentsOfDirectoryAtPath:preparation error:NULL];
        assert(SSCleanupOpenExistingDirectory(cleanup, NULL));
        assert(SSPreparationOpenExistingDirectory(preparation, NULL));
        NSDictionary *snapshot = SSPreparationFailureSnapshot(source, target, binding, [NSURL fileURLWithPath:state], ^SSPreparationActivity { return SSPreparationActivityAbsent; }, NULL);
        Check(snapshot != nil, @"exact terminal failure is observed");
        Check([snapshot[@"binding"] isEqual:binding] && [snapshot[@"code"] isEqual:@ETIMEDOUT], @"observation preserves exact binding and code");
        Check([snapshot[@"journal"][@"sha256"] length] == 64 && [snapshot[@"ack"][@"sha256"] length] == 64 && [snapshot[@"state"][@"sha256"] length] == 64, @"observation binds all original bytes");
        Check([snapshot[@"source"][@"contents"] isKindOfClass:NSDictionary.class] && [snapshot[@"target"][@"contents"] isKindOfClass:NSDictionary.class], @"observation retains full native captures");
        Check(!snapshot[@"authority"] && !snapshot[@"granted"] && !snapshot[@"apply"], @"observation does not grant recovery authority");
        Check(!SSPreparationFailureSnapshot(source, target, binding, [NSURL fileURLWithPath:state], ^SSPreparationActivity { return SSPreparationActivityUnknown; }, NULL), @"unknown process evidence refuses");
        Check(!SSPreparationFailureSnapshot(source, target, binding, [NSURL fileURLWithPath:state], ^SSPreparationActivity { return SSPreparationActivityActive; }, NULL), @"active process evidence refuses");
        NSMutableDictionary *wrong = [binding mutableCopy]; wrong[@"candidate"] = @"other";
        Check(!SSPreparationFailureSnapshot(source, target, wrong, [NSURL fileURLWithPath:state], ^SSPreparationActivity { return SSPreparationActivityAbsent; }, NULL), @"binding mismatch refuses");
        __block NSUInteger observations = 0;
        Check(!SSPreparationFailureSnapshot(source, target, binding, [NSURL fileURLWithPath:state], ^SSPreparationActivity { return ++observations == 1 ? SSPreparationActivityAbsent : SSPreparationActivityUnknown; }, NULL), @"process evidence is repeated before returning");
        Check(!SSPreparationCopy(source, target, binding, NULL), @"readonly mode cannot prepare");
        NSError *writeError = nil;
        Check(!SSPreparationBeginOwnership(source, target, binding, nil, &writeError) && writeError.code == EROFS, @"readonly mode cannot record ownership intent");
        writeError = nil;
        Check(!SSPreparationAcceptOwnership(source, target, binding, nil, &writeError) && writeError.code == EROFS, @"readonly mode cannot accept ownership");
        writeError = nil;
        Check(!SSPreparationRecordFailure(source, target, binding, ETIMEDOUT, &writeError) && writeError.code == EROFS, @"readonly mode cannot rewrite failure");
        writeError = nil;
        Check(!SSPreparationFinishFailure(source, target, binding, YES, nil, nil, &writeError) && writeError.code == EROFS, @"readonly mode cannot publish or launch");
        Check(!SSPreparationRetire(source, target, NULL), @"readonly mode cannot retire");
        Check(SSPreparationRecoverFailure(source, target, binding, NULL, NULL) == SSPreparationFailureInvalid, @"readonly mode cannot perform recovery");
        Check(!SSCleanupDrain(target), @"readonly mode cannot collect bundles");
        writeError = nil;
        Check(!SSCleanupCommit(source, source, source, target, target, &writeError) && writeError.code == EROFS, @"readonly mode cannot commit cleanup");
        errno = 0;
        Check(!SSCleanupMarkLaunched(source, target) && errno == EROFS, @"readonly mode cannot mark a launch");
        errno = 0;
        NSUInteger preferencesBefore = PreferenceWrites;
        Check(!SSCleanupClearRollback(@"com.fixture.readonly", @"rollback") && errno == EROFS && PreferenceWrites == preferencesBefore, @"readonly mode cannot write preferences");
        Check([[NSData dataWithContentsOfFile:journal] isEqual:journalBefore] && [[NSData dataWithContentsOfFile:ack] isEqual:ackBefore] && [[NSData dataWithContentsOfFile:state] isEqual:stateBefore], @"observation and refused mutation leave records byte-identical");
        Check([[Manager contentsOfDirectoryAtPath:cleanup error:NULL] isEqual:cleanupBefore] && [[Manager contentsOfDirectoryAtPath:preparation error:NULL] isEqual:preparationBefore], @"observation creates no journal or temporary leaf");
        assert([Manager removeItemAtPath:ack error:NULL]);
        NSDictionary *retry = SSPreparationRetrySnapshot(source, target, binding, [NSURL fileURLWithPath:state], ^SSPreparationActivity { return SSPreparationActivityAbsent; }, NULL);
        Check(retry[@"ack"] == NSNull.null && [retry[@"state"] isEqual:snapshot[@"state"]], @"retry can observe a published terminal failure without an acknowledgement");
        Check(!SSPreparationRetrySnapshot(source, target, binding, [NSURL fileURLWithPath:state], ^SSPreparationActivity { return SSPreparationActivityActive; }, NULL), @"missing acknowledgement does not exempt a running helper");
        Check(!SSPreparationFailureSnapshot(source, target, binding, [NSURL fileURLWithPath:state], ^SSPreparationActivity { return SSPreparationActivityAbsent; }, NULL), @"standalone inspection still requires the acknowledgement");
        assert([[NSData dataWithBytes:"bad" length:3] writeToFile:ack atomically:NO]);
        Check(!SSPreparationRetrySnapshot(source, target, binding, [NSURL fileURLWithPath:state], ^SSPreparationActivity { return SSPreparationActivityAbsent; }, NULL), @"corrupt acknowledgement is not absence");
        assert([ackBefore writeToFile:ack atomically:NO]);
        assert(chmod(ack.fileSystemRepresentation, 0644) == 0);
        SSPreparationClose(); SSCleanupClose();
        assert(chmod([preparation stringByAppendingPathComponent:@"lock"].fileSystemRepresentation, 0644) == 0);
        assert(SSCleanupOpenExistingDirectory(cleanup, NULL));
        Check(!SSPreparationOpenExistingDirectory(preparation, NULL), @"nonprivate lock refuses");
        assert(chmod([preparation stringByAppendingPathComponent:@"lock"].fileSystemRepresentation, 0600) == 0);
        NSMutableDictionary *record = [Read(journal) mutableCopy];
        record[@"record"][@"ownership"] = @YES;
        Write(journal, record);
        assert(SSCleanupOpenExistingDirectory(cleanup, NULL));
        Check(!SSPreparationOpenExistingDirectory(preparation, NULL), @"published failure with ownership intent refuses at open");
        [record[@"record"] removeObjectForKey:@"terminalVersion"];
        [record[@"record"][@"failure"] removeObjectForKey:@"publication"];
        Write(journal, record);
        assert(SSPreparationOpenExistingDirectory(preparation, NULL));
        Check(!SSPreparationFailureSnapshot(source, target, binding, [NSURL fileURLWithPath:state], ^SSPreparationActivity { return SSPreparationActivityAbsent; }, NULL), @"ownership intent refuses");
        SSPreparationClose(); SSCleanupClose();
        assert([journalBefore writeToFile:journal atomically:NO]);
        for (NSDictionary *change in @[@{@"ready":@YES}, @{@"ready":@0}, @{@"code":@YES}, @{@"code":@61}, @{@"schema":@YES}]) {
            NSMutableDictionary *changedAck = [Read(ack) mutableCopy];
            [changedAck addEntriesFromDictionary:change];
            Write(ack, changedAck);
            Check(!Observe(cleanup, preparation, source, target, binding, state), @"nonterminal or inexact typed acknowledgement refuses");
            assert([ackBefore writeToFile:ack atomically:NO]);
        }
        for (NSString *field in @[@"binding", @"installationAuthorized", @"targetBundleURL"]) {
            NSMutableDictionary *changedState = [request mutableCopy];
            changedState[field] = [field isEqual:@"binding"] ? wrong : [field isEqual:@"installationAuthorized"] ? @1 : @"file:///unknown.app";
            assert([[NSJSONSerialization dataWithJSONObject:changedState options:0 error:NULL] writeToFile:state atomically:NO]);
            Check(!Observe(cleanup, preparation, source, target, binding, state), @"native request mismatch refuses");
            assert([stateBefore writeToFile:state atomically:NO]);
        }
        NSMutableDictionary *numericSchema = [Read(journal) mutableCopy]; numericSchema[@"schema"] = @1;
        Write(journal, numericSchema);
        Check(!Observe(cleanup, preparation, source, target, binding, state), @"native journal string schema is not interchangeable with numeric schema");
        assert([journalBefore writeToFile:journal atomically:NO]);
        NSMutableDictionary *changedIdentity = [Read(journal) mutableCopy]; changedIdentity[@"record"][@"source"][@"contents"][@"uid"] = @(geteuid() + 1);
        Write(journal, changedIdentity);
        Check(!Observe(cleanup, preparation, source, target, binding, state), @"source Contents owner mismatch refuses");
        assert([journalBefore writeToFile:journal atomically:NO]);
        Check(Observe(cleanup, preparation, source, target, binding, state) != nil, @"restored fixture can be inspected again");
        pid_t child = fork(); assert(child >= 0);
        if (child == 0) {
            SSPreparationClose(); SSCleanupClose();
            _exit(SSCleanupOpenExistingDirectory(cleanup, NULL) ? EXIT_FAILURE : EXIT_SUCCESS);
        }
        int status = 0; assert(waitpid(child, &status, 0) == child);
        Check(WIFEXITED(status) && WEXITSTATUS(status) == EXIT_SUCCESS, @"held native lock refuses another process");
        SSPreparationClose(); SSCleanupClose();
        NSString *linked = [root stringByAppendingPathComponent:@"journal.link"];
        assert(link(journal.fileSystemRepresentation, linked.fileSystemRepresentation) == 0);
        Check(!Observe(cleanup, preparation, source, target, binding, state), @"journal hardlink refuses");
        assert(unlink(linked.fileSystemRepresentation) == 0);
        assert(chmod(journal.fileSystemRepresentation, 0666) == 0);
        Check(!Observe(cleanup, preparation, source, target, binding, state), @"writable journal refuses");
        assert(chmod(journal.fileSystemRepresentation, 0600) == 0);
        SSPreparationClose(); SSCleanupClose();
        NSString *lock = [preparation stringByAppendingPathComponent:@"lock"], *savedLock = [preparation stringByAppendingPathComponent:@"saved-lock"];
        assert(rename(lock.fileSystemRepresentation, savedLock.fileSystemRepresentation) == 0);
        assert(symlink(savedLock.fileSystemRepresentation, lock.fileSystemRepresentation) == 0);
        Check(!Observe(cleanup, preparation, source, target, binding, state), @"symlink lock refuses");
        assert(unlink(lock.fileSystemRepresentation) == 0);
        assert(mkfifo(lock.fileSystemRepresentation, 0600) == 0);
        Check(!Observe(cleanup, preparation, source, target, binding, state), @"FIFO preparation lock refuses without blocking");
        assert(unlink(lock.fileSystemRepresentation) == 0);
        assert(rename(savedLock.fileSystemRepresentation, lock.fileSystemRepresentation) == 0);
        SSPreparationClose(); SSCleanupClose();
        NSString *cleanupLock = [cleanup stringByAppendingPathComponent:@"lock"], *savedCleanupLock = [cleanup stringByAppendingPathComponent:@"saved-lock"];
        assert(rename(cleanupLock.fileSystemRepresentation, savedCleanupLock.fileSystemRepresentation) == 0);
        assert(mkfifo(cleanupLock.fileSystemRepresentation, 0600) == 0);
        Check(!SSCleanupOpenExistingDirectory(cleanup, NULL), @"FIFO cleanup lock refuses without blocking");
        assert(unlink(cleanupLock.fileSystemRepresentation) == 0);
        assert(rename(savedCleanupLock.fileSystemRepresentation, cleanupLock.fileSystemRepresentation) == 0);
        NSString *savedTarget = [target.path stringByAppendingString:@".held"];
        assert(rename(target.path.fileSystemRepresentation, savedTarget.fileSystemRepresentation) == 0);
        Bundle(target.path);
        Check(!Observe(cleanup, preparation, source, target, binding, state), @"same-path substituted target refuses");
        assert([Manager removeItemAtURL:target error:NULL]);
        assert(rename(savedTarget.fileSystemRepresentation, target.path.fileSystemRepresentation) == 0);
        Check(Observe(cleanup, preparation, source, target, binding, state) != nil, @"matching target identity remains observable");
        __block NSUInteger rounds = 0;
        Check(!SSPreparationFailureSnapshot(source, target, binding, [NSURL fileURLWithPath:state], ^SSPreparationActivity {
            if (++rounds == 2) {
                NSMutableData *changed = [stateBefore mutableCopy]; [changed appendData:[@"\n" dataUsingEncoding:NSUTF8StringEncoding]];
                assert([changed writeToFile:state atomically:NO]);
            }
            return SSPreparationActivityAbsent;
        }, NULL), @"changed original request bytes invalidate the observation");
        assert([stateBefore writeToFile:state atomically:NO]);
        Check(Observe(cleanup, preparation, source, target, binding, state) != nil, @"a fresh observation can follow a rejected stale observation");
        SSPreparationClose(); SSCleanupClose();
        Check([[NSData dataWithContentsOfFile:journal] isEqual:journalBefore] && [[NSData dataWithContentsOfFile:ack] isEqual:ackBefore] && [[NSData dataWithContentsOfFile:state] isEqual:stateBefore], @"negative inspection never rewrites fixture evidence");
        NSLog(@"readonly contracts passed=%lu", (unsigned long)Passed);
    }
    return 0;
}
