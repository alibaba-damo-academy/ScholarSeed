#import "preparation.h"
#import "cleanup.h"
#import "readiness.h"
#include <errno.h>
#include <sys/file.h>

static BOOL RejectNextWitnessUnlock;
static int FixtureFlock(int descriptor, int operation) {
    if (operation == LOCK_UN && RejectNextWitnessUnlock) {
        RejectNextWitnessUnlock = NO;
        errno = EIO;
        return -1;
    }
    return flock(descriptor, operation);
}

#define flock FixtureFlock
#import "witness.h"
#undef flock
#import <objc/runtime.h>
#include <assert.h>
#include <dlfcn.h>
#include <signal.h>
#include <stdarg.h>
#include <string.h>

static NSTask *WaitingChild;
static NSUInteger RequestReadsUntilFailure;

int openat(int directory, const char *name, int flags, ...) {
    int (*openRelative)(int, const char *, int, ...) = dlsym(RTLD_NEXT, "openat");
    assert(openRelative);
    if (!strcmp(name, "ShipItState.plist") && RequestReadsUntilFailure && --RequestReadsUntilFailure == 0) {
        errno = EMFILE;
        return -1;
    }
    if (!(flags & O_CREAT)) return openRelative(directory, name, flags);
    va_list arguments;
    va_start(arguments, flags);
    int mode = va_arg(arguments, int);
    va_end(arguments);
    return openRelative(directory, name, flags, mode);
}

static void Check(BOOL valid, const char *message) {
    if (!valid) {
        fprintf(stderr, "FAIL %s\n", message);
        if (WaitingChild.running) {
            kill(WaitingChild.processIdentifier, SIGKILL);
            [WaitingChild waitUntilExit];
        }
    }
    assert(valid);
}

static void CheckStreamFragments(void) {
    int stream[2];
    Check(socketpair(AF_UNIX, SOCK_STREAM, 0, stream) == 0, "open witness fixture stream");
    int writer = stream[0], reader = stream[1];
    NSData *digest = [SSObservationDigest([NSData data]) dataUsingEncoding:NSASCIIStringEncoding];
    NSMutableData *received = [NSMutableData dataWithLength:digest.length];
    Check(SSWitnessTransfer(writer, POLLOUT, digest.length, SSWitnessDeadline(), ^ssize_t(size_t offset, size_t remaining) {
        return send(writer, (const unsigned char *)digest.bytes + offset, MIN(7u, remaining), MSG_DONTWAIT);
    }), "write the digest in fragments");
    Check(SSWitnessTransfer(reader, POLLIN, received.length, SSWitnessDeadline(), ^ssize_t(size_t offset, size_t remaining) {
        return recv(reader, (unsigned char *)received.mutableBytes + offset, MIN(3u, remaining), MSG_DONTWAIT);
    }) && [received isEqual:digest], "read all digest fragments");
    Check(send(writer, digest.bytes, 1, 0) == 1 && close(writer) == 0, "close a partial response");
    Check(!SSWitnessTransfer(reader, POLLIN, received.length, SSWitnessDeadline(), ^ssize_t(size_t offset, size_t remaining) {
        return recv(reader, (unsigned char *)received.mutableBytes + offset, remaining, MSG_DONTWAIT);
    }), "EOF cannot complete a partial witness digest");
    Check(close(reader) == 0, "close fixture stream");
}

static NSURL *Bundle(NSString *root, NSString *name) {
    NSString *path = [root stringByAppendingPathComponent:name];
    Check([NSFileManager.defaultManager createDirectoryAtPath:[path stringByAppendingPathComponent:@"Contents"]
        withIntermediateDirectories:YES attributes:nil error:NULL], "create bundle");
    return [NSURL fileURLWithPath:path];
}

static void AddACL(NSString *path, NSString *entry) {
    NSTask *chmod = [NSTask new];
    chmod.executableURL = [NSURL fileURLWithPath:@"/bin/chmod"];
    chmod.arguments = @[@"+a", entry, path];
    Check([chmod launchAndReturnError:NULL], "start fixture ACL change");
    [chmod waitUntilExit];
    Check(chmod.terminationStatus == 0, "set fixture ACL");
}
static BOOL ReceiptHasNoACL(NSString *path) {
    int fd = open(path.fileSystemRepresentation, O_RDONLY | O_NOFOLLOW | O_CLOEXEC);
    Check(fd >= 0, "open the ACL fixture inode");
    BOOL absent = SSReadinessFileHasNoACL(fd);
    Check(close(fd) == 0, "close ACL fixture inode");
    return absent;
}
static NSDictionary *Binding(void) {
    return @{@"schema":@1, @"requestId":[@"a" stringByPaddingToLength:64 withString:@"a" startingAtIndex:0],
        @"candidate":@"candidate", @"size":@100, @"sha512":[@"b" stringByPaddingToLength:128 withString:@"b" startingAtIndex:0]};
}

static NSURL *Prepare(NSString *store, NSURL *source, NSURL *target) {
    Check(SSPreparationOpenDirectory(store, NULL), "open preparation journal");
    NSURL *candidate = SSPreparationCopy(source, target, Binding(), NULL);
    Check(candidate != nil, "prepare or resume original candidate");
    return candidate;
}

static NSDictionary *Acknowledgement(NSURL *source) {
    int parent = open(source.path.stringByDeletingLastPathComponent.fileSystemRepresentation, O_RDONLY | O_DIRECTORY | O_CLOEXEC);
    Check(parent >= 0, "open original source parent");
    NSDictionary *ack = SSObservationReadAt(parent, @".scholarseed-prepare.plist", 4096, NO, NO, NULL);
    Check(close(parent) == 0 && ack != nil, "capture the published acknowledgement");
    return ack;
}

int main(int argc, const char **argv) {
    @autoreleasepool {
        Check(argc == 2 || argc == 3, "fixture arguments");
        if (argc == 2) CheckStreamFragments();
        NSString *input = @(argv[1]);
        char parent[PATH_MAX];
        Check(realpath(input.stringByDeletingLastPathComponent.fileSystemRepresentation, parent) != NULL, "canonical fixture parent");
        NSString *root = [@(parent) stringByAppendingPathComponent:input.lastPathComponent];
        NSString *bundle = @"org.scholarseed.witness";
        NSString *slot = [root stringByAppendingPathComponent:[bundle stringByAppendingString:@".ShipIt"]];
        NSString *statePath = [slot stringByAppendingPathComponent:@"ShipItState.plist"];
        NSString *cleanup = [root stringByAppendingPathComponent:@"cleanup-store"];
        NSURL *source = Bundle(slot, @"update/source.app"), *target = Bundle(root, @"target.app");
        NSDictionary *initial = @{@"bundleIdentifier":bundle, @"binding":Binding(), @"updateBundleURL":source.absoluteString,
            @"targetBundleURL":target.absoluteString, @"useUpdateBundleName":@YES, @"installationAuthorized":@NO, @"launchAfterInstallation":@NO};
        if (argc == 2) {
            Check([[NSJSONSerialization dataWithJSONObject:initial options:0 error:NULL] writeToFile:statePath atomically:YES] &&
                [NSFileManager.defaultManager createDirectoryAtPath:cleanup withIntermediateDirectories:NO
                attributes:@{NSFilePosixPermissions:@0700} error:NULL], "publish original ungranted request and create the cleanup journal");
        }
        NSString *store = [root stringByAppendingPathComponent:@"store"];
        Check([NSFileManager.defaultManager createDirectoryAtPath:store withIntermediateDirectories:YES
            attributes:@{NSFilePosixPermissions:@0700} error:NULL], "create private store");
        NSURL *candidate = Prepare(store, source, target);
        if (argc == 3) {
            Check(SSCleanupOpenDirectory(cleanup, NULL), "child opens cleanup owner");
            dispatch_block_t stop = SSPreparationWatch(source, target, Binding(), candidate, @(argv[2]), NULL);
            Check(stop != nil, "child serves its preparation");
            Check(write(STDOUT_FILENO, "R", 1) == 1, "signal ready");
            for (;;) pause();
        }
        SSPreparationClose();
        char temporary[] = "/private/tmp/ss-wit-XXXXXX";
        Check(mkdtemp(temporary) != NULL, "create short isolated socket path");
        NSString *directory = [@(temporary) stringByAppendingPathComponent:@"s"];
        NSTask *child = [NSTask new];
        child.executableURL = [NSURL fileURLWithPath:@(argv[0])];
        child.arguments = @[root, directory];
        NSPipe *ready = [NSPipe pipe];
        child.standardOutput = ready;
        Check([child launchAndReturnError:NULL], "launch waiting helper");
        WaitingChild = child;
        Check([ready.fileHandleForReading readDataOfLength:1].length == 1, "child is listening");
        NSDictionary *original = Acknowledgement(source);
        NSDictionary *receipt = [NSPropertyListSerialization propertyListWithData:original[@"data"] options:0 format:NULL error:NULL];
        NSDictionary *scope = [receipt dictionaryWithValuesForKeys:@[@"binding", @"source", @"target", @"preparation"]];
        Check(SSBindingHex(scope[@"preparation"], 64) && SSReadinessReadBound(source, target, Binding(), NULL) == SSReadinessReady,
            "framework accepts the helper's bound receipt");
        Check(SSWitnessQuery(directory, scope, geteuid()) == SSPreparationProofReady, "peer proves live scope");
        Check(SSWitnessQuery(directory, scope, geteuid() == 0 ? 1 : 0) == SSPreparationProofUnavailable, "wrong peer uid refused");
        Check(!SSWitnessServe(directory, scope, geteuid(), ^{return SSPreparationProofReady;}, NULL), "active endpoint cannot be reclaimed");
        NSString *unlockDirectory = [@(temporary) stringByAppendingPathComponent:@"u"];
        NSString *unlockSocket = [unlockDirectory stringByAppendingPathComponent:Binding()[@"requestId"]];
        RejectNextWitnessUnlock = YES;
        NSError *unlockError = nil;
        Check(!SSWitnessServe(unlockDirectory, scope, geteuid(), ^{return SSPreparationProofReady;}, &unlockError) &&
            unlockError.code == EIO && !RejectNextWitnessUnlock, "failed unlock stops witness initialization");
        struct stat failedEndpoint;
        Check(lstat(unlockSocket.fileSystemRepresentation, &failedEndpoint) == -1 && errno == ENOENT,
            "failed unlock removes the newly bound socket");
        dispatch_block_t stopAfterUnlockFailure = SSWitnessServe(unlockDirectory, scope, geteuid(), ^{return SSPreparationProofReady;}, NULL);
        Check(stopAfterUnlockFailure != nil, "failed unlock releases directory and allows a fresh witness");
        stopAfterUnlockFailure();
        Check(rmdir(unlockDirectory.fileSystemRepresentation) == 0, "remove isolated unlock fixture");
        for (NSString *key in @[@"source", @"target", @"binding"]) {
            NSMutableDictionary *different = [scope mutableCopy], *value = [scope[key] mutableCopy];
            if ([key isEqual:@"binding"]) value[@"candidate"] = @"other";
            else value[@"path"] = @"/other";
            different[key] = value;
            Check(SSWitnessQuery(directory, different, geteuid()) == SSPreparationProofUnavailable, "response belongs to original source, target and binding");
        }
        NSMutableDictionary *other = [scope mutableCopy];
        other[@"preparation"] = [@"f" stringByPaddingToLength:64 withString:@"f" startingAtIndex:0];
        Check(SSWitnessQuery(directory, other, geteuid()) == SSPreparationProofUnavailable, "another private preparation cannot answer the pinned receipt");
        NSString *private = candidate.path.stringByDeletingLastPathComponent;
        Check(chmod(private.fileSystemRepresentation, 0755) == 0 && SSWitnessQuery(directory, scope, geteuid()) == SSPreparationProofInvalid,
            "new private-directory permissions invalidate proof");
        Check(chmod(private.fileSystemRepresentation, 0700) == 0, "restore fixture mode");
        NSString *saved = [candidate.path stringByAppendingString:@".saved"];
        Check(rename(candidate.path.fileSystemRepresentation, saved.fileSystemRepresentation) == 0, "move fixture candidate");
        Check(SSWitnessQuery(directory, scope, geteuid()) == SSPreparationProofInvalid, "live helper reports missing private copy");
        Check(SSWitnessQuery(directory, other, geteuid()) == SSPreparationProofUnavailable, "denial belongs to the pinned scope");
        Bundle(private, candidate.lastPathComponent);
        Check(SSWitnessQuery(directory, scope, geteuid()) == SSPreparationProofInvalid, "replacement at same path invalidates proof");
        Check([NSFileManager.defaultManager removeItemAtURL:candidate error:NULL] &&
            rename(saved.fileSystemRepresentation, candidate.path.fileSystemRepresentation) == 0 &&
            SSWitnessQuery(directory, scope, geteuid()) == SSPreparationProofReady, "restore original candidate identity");
        Check(kill(child.processIdentifier, SIGKILL) == 0, "interrupt waiting helper");
        [child waitUntilExit];
        WaitingChild = nil;
        NSString *socketPath = [directory stringByAppendingPathComponent:Binding()[@"requestId"]];
        struct stat info;
        Check(lstat(socketPath.fileSystemRepresentation, &info) == 0 && S_ISSOCK(info.st_mode) &&
            SSWitnessQuery(directory, scope, geteuid()) == SSPreparationProofUnavailable, "orphan socket has no proof");
        Check(SSCleanupOpenDirectory(cleanup, NULL), "restarted helper opens cleanup owner");
        candidate = Prepare(store, source, target);
        dispatch_block_t stop = SSPreparationWatch(source, target, Binding(), candidate, directory, NULL);
        Check(stop != nil && SSWitnessQuery(directory, scope, geteuid()) == SSPreparationProofReady && [original isEqual:Acknowledgement(source)],
            "restarted helper reclaims stale socket and preserves all pinned public receipt bytes and inode metadata");
        stop();
        Check(SSWitnessQuery(directory, scope, geteuid()) == SSPreparationProofUnavailable, "stopping withdraws proof");
        Check([@"keep" writeToFile:socketPath atomically:NO encoding:NSUTF8StringEncoding error:NULL] &&
            !SSWitnessServe(directory, scope, geteuid(), ^{return SSPreparationProofReady;}, NULL) &&
            [@"keep" isEqual:[NSString stringWithContentsOfFile:socketPath encoding:NSUTF8StringEncoding error:NULL]], "unrelated entry preserved");
        Check(unlink(socketPath.fileSystemRepresentation) == 0, "remove fixture file");
        Check(rename(private.fileSystemRepresentation, [root stringByAppendingPathComponent:@"old-copy"].fileSystemRepresentation) == 0,
            "preserve original private directory outside the preparation store");
        candidate = SSPreparationCopy(source, target, Binding(), NULL);
        NSError *failure = nil;
        Check(candidate != nil && !SSPreparationWatch(source, target, Binding(), candidate, directory, &failure) && failure.code == ESTALE &&
            SSWitnessQuery(directory, scope, geteuid()) == SSPreparationProofUnavailable, "a rebuilt copy cannot resume the old preparation");
        SSPreparationClose();
        NSURL *next = Bundle(slot, @"next/source.app");
        NSDictionary *request = @{@"bundleIdentifier":bundle, @"binding":Binding(), @"updateBundleURL":next.absoluteString,
            @"targetBundleURL":target.absoluteString, @"useUpdateBundleName":@YES, @"installationAuthorized":@NO, @"launchAfterInstallation":@NO};
        NSData *requestBytes = [NSJSONSerialization dataWithJSONObject:request options:0 error:NULL];
        Check([requestBytes writeToFile:statePath atomically:YES], "write the original ungranted request");
        NSString *nextStore = [root stringByAppendingPathComponent:@"next-store"];
        Check([NSFileManager.defaultManager createDirectoryAtPath:nextStore withIntermediateDirectories:NO
            attributes:@{NSFilePosixPermissions:@0700} error:NULL], "create independent preparation store");
        NSString *sourceParent = next.path.stringByDeletingLastPathComponent;
        AddACL(sourceParent, @"everyone allow write,file_inherit");
        NSString *inherited = [sourceParent stringByAppendingPathComponent:@"inheritance-control"];
        Check([@"fixture" writeToFile:inherited atomically:NO encoding:NSUTF8StringEncoding error:NULL] && !ReceiptHasNoACL(inherited),
            "ordinary file creation inherits the publisher's writable ACL");
        candidate = Prepare(nextStore, next, target);
        Check(chmod(directory.fileSystemRepresentation, 0700) == 0 &&
            !SSPreparationWatch(next, target, Binding(), candidate, directory, &failure) && failure.code == EPERM &&
            stat(directory.fileSystemRepresentation, &info) == 0 && (info.st_mode & ALLPERMS) == 0700,
            "existing private namespace permissions preserved");
        failure = nil;
        Check(SSReadinessReadBound(next, target, Binding(), &failure) == SSReadinessFailed && failure.code == EPERM,
            "framework observes the endpoint error without polling for a timeout");
        BOOL missingOrdinaryAck = YES;
        Check(!SSReadinessFailureSnapshot(next, target, Binding(), EPERM, &missingOrdinaryAck, &failure) &&
            !missingOrdinaryAck && failure.code == EINVAL, "owner failure cannot substitute for an ordinary failure snapshot");
        NSInteger code = 0;
        Check(SSPreparationRecoverFailure(next, target, Binding(), &code, NULL) == SSPreparationFailureRestored && code == EPERM,
            "endpoint failure is durable in the original bound journal");
        SSPreparationClose();
        NSDictionary *denial = Acknowledgement(next);
        NSDictionary *failed = [NSPropertyListSerialization propertyListWithData:denial[@"data"] options:0 format:NULL error:NULL];
        Check([failed[@"ownerFailure"][@"state"][@"sha256"] isEqual:SSObservationDigest(requestBytes)] &&
            [failed[@"code"] isEqual:@(EPERM)], "owner binds the original non-cancellation failure to the exact ungranted state");
        Check(SSPreparationOpenDirectory(nextStore, NULL) &&
            SSPreparationFinishFailure(next, target, Binding(), NO, nil, nil, NULL) && [denial isEqual:Acknowledgement(next)],
            "reopened journal reuses the original denial inode and bytes");
        NSString *denialPath = [sourceParent stringByAppendingPathComponent:@".scholarseed-prepare.plist"];
        Check(ReceiptHasNoACL(denialPath), "owner denial is created without an inherited access grant");
        AddACL(denialPath, @"everyone allow write");
        Check(!ReceiptHasNoACL(denialPath) && SSPreparationFinishFailure(next, target, Binding(), NO, nil, nil, NULL) &&
            ReceiptHasNoACL(denialPath) && ![denial[@"snapshot"][@"identity"] isEqual:Acknowledgement(next)[@"snapshot"][@"identity"]],
            "an altered ACL rejects the pinned inode and the journal owner publishes a newly protected receipt");
        Check(!SSReadinessRemoveForRequest(next, Binding(), NULL) && !SSReadinessPublishBound(next, target, Binding(), YES, 0, NULL),
            "a terminally failed request cannot reuse its own receipt as a grant");
        Check(!SSPreparationFinishFailure(next, target, Binding(), YES, ^{ return NO; }, ^{ return YES; }, NULL),
            "later authorization cannot relaunch the terminally failed request");
        Check([requestBytes writeToFile:statePath atomically:YES] && !SSPreparationFinishFailure(next, target, Binding(), NO, nil, nil, NULL),
            "identical request bytes in a new inode cannot receive another owner denial");
        NSMutableDictionary *granted = [request mutableCopy];
        granted[@"installationAuthorized"] = @YES;
        granted[@"launchAfterInstallation"] = @YES;
        Check([[NSJSONSerialization dataWithJSONObject:granted options:0 error:NULL] writeToFile:statePath atomically:YES] &&
            !SSPreparationFinishFailure(next, target, Binding(), NO, nil, nil, NULL), "granted state cannot reuse the owner denial");
        NSURL *fresh = Bundle(slot, @"fresh/source.app");
        NSMutableDictionary *freshBinding = [Binding() mutableCopy], *freshRequest = [request mutableCopy];
        freshBinding[@"requestId"] = [@"c" stringByPaddingToLength:64 withString:@"c" startingAtIndex:0];
        freshRequest[@"binding"] = freshBinding;
        freshRequest[@"updateBundleURL"] = fresh.absoluteString;
        NSData *freshBytes = [NSJSONSerialization dataWithJSONObject:freshRequest options:0 error:NULL];
        Check([freshBytes writeToFile:statePath atomically:YES], "publish a fresh request");
        NSURL *freshCandidate = SSPreparationCopy(fresh, target, freshBinding, NULL);
        Method serializer = class_getClassMethod(NSJSONSerialization.class, @selector(dataWithJSONObject:options:error:));
        IMP originalSerializer = method_getImplementation(serializer);
        IMP rejectCaptures = imp_implementationWithBlock(^NSData *(id receiver, id captures, NSJSONWritingOptions options, NSError **error) {
            (void)receiver;
            Check(captures[@"directory"] && captures[@"candidate"] && options == NSJSONWritingSortedKeys && error,
                "only witness capture serialization fails");
            method_setImplementation(serializer, originalSerializer);
            *error = [NSError errorWithDomain:NSCocoaErrorDomain code:NSPropertyListWriteInvalidError userInfo:nil];
            return nil;
        });
        method_setImplementation(serializer, rejectCaptures);
        failure = nil;
        Check(freshCandidate && !SSPreparationWatch(fresh, target, freshBinding, freshCandidate, directory, &failure) &&
            [failure.domain isEqual:NSCocoaErrorDomain] && failure.code == NSPropertyListWriteInvalidError,
            "the witness caller retains the original serialization error");
        imp_removeBlock(rejectCaptures);
        NSDictionary *freshAck = [NSPropertyListSerialization propertyListWithData:Acknowledgement(fresh)[@"data"] options:0 format:NULL error:NULL];
        Check([freshAck[@"code"] isEqual:@(EIO)] &&
            SSPreparationRecoverFailure(fresh, target, freshBinding, &code, NULL) == SSPreparationFailureRestored && code == EIO,
            "the bound receipt and journal publish an I/O failure for Cocoa serialization");
        Check([freshAck[@"binding"] isEqual:freshBinding] &&
            [freshAck[@"ownerFailure"][@"state"][@"sha256"] isEqual:SSObservationDigest(freshBytes)] &&
            ![freshAck[@"ownerFailure"] isEqual:failed[@"ownerFailure"]], "a later failure cannot reuse the earlier denial");
        NSURL *watched = Bundle(slot, @"watched/source.app");
        freshBinding = [freshBinding mutableCopy];
        freshRequest[@"binding"] = freshBinding;
        freshBinding[@"requestId"] = [@"e" stringByPaddingToLength:64 withString:@"e" startingAtIndex:0];
        freshRequest[@"updateBundleURL"] = watched.absoluteString;
        NSData *watchedBytes = [NSJSONSerialization dataWithJSONObject:freshRequest options:0 error:NULL];
        Check([watchedBytes writeToFile:statePath atomically:YES] && chmod(directory.fileSystemRepresentation, 0711) == 0,
            "publish ungranted request with a working endpoint");
        NSURL *oldSource = Bundle(root, @"old-source/source.app");
        Check(SSCleanupCommit(oldSource, Bundle(root, @"old-stage/source.app"), Bundle(root, @"old-target/target.app"),
            target, target, NULL), "commit the previous installation");
        BOOL cleanupIdle = YES;
        Check(!SSCleanupAllowsPreparation(NULL) && errno == EINVAL, "idle output is required");
        Check(!SSCleanupAllowsPreparation(&cleanupIdle) && !cleanupIdle, "an unconfirmed launch still blocks a new witness");
        Check(SSCleanupMarkLaunched(oldSource, target) && !SSCleanupIdleMaintenanceSnapshot(NULL),
            "keep deferred cleanup for a previously launched installation");
        candidate = SSPreparationCopy(watched, target, freshBinding, NULL);
        stop = SSPreparationWatch(watched, target, freshBinding, candidate, directory, NULL);
        Check(stop != nil && SSReadinessReadBound(watched, target, freshBinding, NULL) == SSReadinessReady,
            "a fresh request becomes ready while an earlier installation still has deferred cleanup");
        NSDictionary *watchedAck = [NSPropertyListSerialization propertyListWithData:Acknowledgement(watched)[@"data"] options:0 format:NULL error:NULL];
        NSDictionary *watchedScope = [watchedAck dictionaryWithValuesForKeys:@[@"binding", @"source", @"target", @"preparation"]];
        Check(SSWitnessQuery(directory, watchedScope, geteuid()) == SSPreparationProofReady,
            "the helper independently proves the fresh candidate");
        stop();
        NSString *parked = [candidate.path stringByAppendingString:@".parked"];
        Check(rename(candidate.path.fileSystemRepresentation, parked.fileSystemRepresentation) == 0, "move the private copy");
        Check(!SSPreparationRecordFailure(watched, target, freshBinding, ECANCELED, NULL),
            "pending historical cleanup does not qualify a missing-copy cancellation");
        Check(SSCleanupDrain(target) && SSCleanupIdleMaintenanceSnapshot(NULL) &&
            !SSPreparationRecordFailure(watched, target, freshBinding, ECANCELED, NULL),
            "draining history cannot retroactively qualify the original witness for cancellation");
        Check(rename(parked.fileSystemRepresentation, candidate.path.fileSystemRepresentation) == 0,
            "restore the same private copy for a new observation");
        stop = SSPreparationWatch(watched, target, freshBinding, candidate, directory, NULL);
        Check(stop != nil, "observe the same request with the completed cleanup journal");
        stop();
        Check(rename(candidate.path.fileSystemRepresentation, parked.fileSystemRepresentation) == 0, "move the witnessed copy");
        Bundle(candidate.path.stringByDeletingLastPathComponent, candidate.lastPathComponent);
        Check(!SSPreparationRecordFailure(watched, target, freshBinding, ECANCELED, NULL),
            "a replacement cannot yield terminal proof of absence");
        Check([NSFileManager.defaultManager removeItemAtURL:candidate error:NULL] &&
            SSPreparationRecordFailure(watched, target, freshBinding, ECANCELED, NULL),
            "normal quit records witnessed absence under the original parent");
        SSPreparationClose();
        Check(SSPreparationOpenDirectory(nextStore, NULL) &&
            SSPreparationRecoverFailure(watched, target, freshBinding, &code, NULL) == SSPreparationFailureRestored &&
            code == ENOENT && SSPreparationFinishFailure(watched, target, freshBinding, NO, nil, nil, NULL),
            "helper restart finishes the durable denial without touching the missing copy");
        NSDictionary *missingAck = [NSPropertyListSerialization propertyListWithData:Acknowledgement(watched)[@"data"] options:0 format:NULL error:NULL];
        Check([missingAck[@"ownerFailure"][@"state"][@"sha256"] isEqual:SSObservationDigest(watchedBytes)] &&
            [missingAck[@"code"] isEqual:@(ENOENT)] && !SSPreparationFinishFailure(watched, target, freshBinding, YES, nil, nil, NULL),
            "only the original ungranted request can consume the missing-copy denial");
        NSURL *retry = Bundle(slot, @"retry/source.app");
        freshBinding = [freshBinding mutableCopy];
        freshRequest[@"binding"] = freshBinding;
        freshBinding[@"requestId"] = [@"f" stringByPaddingToLength:64 withString:@"f" startingAtIndex:0];
        freshRequest[@"updateBundleURL"] = retry.absoluteString;
        Check([[NSJSONSerialization dataWithJSONObject:freshRequest options:0 error:NULL] writeToFile:statePath atomically:YES] &&
            SSPreparationCopy(retry, target, freshBinding, NULL), "a new request can prepare after the confirmed missing-copy failure");
        SSPreparationClose();
        NSURL *unbound = Bundle(slot, @"unbound/source.app");
        NSString *unboundStore = [root stringByAppendingPathComponent:@"unbound-store"];
        Check([NSFileManager.defaultManager createDirectoryAtPath:unboundStore withIntermediateDirectories:NO
            attributes:@{NSFilePosixPermissions:@0700} error:NULL] && unlink(statePath.fileSystemRepresentation) == 0,
            "remove the native state before preparing");
        candidate = Prepare(unboundStore, unbound, target);
        Check(!SSPreparationWatch(unbound, target, Binding(), candidate, directory, NULL) &&
            SSReadinessReadBound(unbound, target, Binding(), NULL) == SSReadinessFailed,
            "a helper without the original ungranted state cannot publish readiness");
        SSPreparationClose();
        NSURL *legacy = Bundle(slot, @"legacy/source.app");
        NSMutableDictionary *legacyRequest = [initial mutableCopy];
        legacyRequest[@"updateBundleURL"] = legacy.absoluteString;
        Check([[NSJSONSerialization dataWithJSONObject:legacyRequest options:0 error:NULL] writeToFile:statePath atomically:YES],
            "publish the legacy request");
        NSString *legacyStore = [root stringByAppendingPathComponent:@"legacy-store"];
        Check([NSFileManager.defaultManager createDirectoryAtPath:legacyStore withIntermediateDirectories:NO
            attributes:@{NSFilePosixPermissions:@0700} error:NULL] && chmod(directory.fileSystemRepresentation, 0711) == 0,
            "create legacy preparation fixture");
        candidate = Prepare(legacyStore, legacy, target);
        for (NSUInteger read = 1; read <= 2; read++) {
            RequestReadsUntilFailure = read;
            failure = nil;
            Check(!SSPreparationWatch(legacy, target, Binding(), candidate, directory, &failure) &&
                RequestReadsUntilFailure == 0 && [failure.domain isEqual:NSPOSIXErrorDomain] && failure.code == EMFILE,
                "a temporary request read retains the system error");
            Check(SSReadinessReadBound(legacy, target, Binding(), NULL) == SSReadinessPending &&
                SSPreparationRecoverFailure(legacy, target, Binding(), NULL, NULL) == SSPreparationFailureNone,
                "a temporary observation leaves neither a terminal journal nor an acknowledgement");
        }
        Check(SSReadinessPublishBound(legacy, target, Binding(), YES, 0, NULL) &&
            SSReadinessReadBound(legacy, target, Binding(), NULL) == SSReadinessReady, "legacy scheduling receipt remains readable");
        failure = nil;
        Check(!SSPreparationWatch(legacy, target, Binding(), candidate, directory, &failure) && failure.code == ESTALE,
            "a legacy success cannot attest an earlier private copy");
        SSPreparationClose();
        SSCleanupClose();
        Check([NSFileManager.defaultManager removeItemAtPath:@(temporary) error:NULL], "remove isolated namespace");
        puts("live preparation, peer UID, request binding, private candidate, disconnect and crash recovery passed");
    }
    return 0;
}
