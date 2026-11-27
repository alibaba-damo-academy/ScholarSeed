#import "preparation.h"
#import "readiness.h"
#import "witness.h"
#include <assert.h>
#include <signal.h>

static void Check(BOOL valid, const char *message) {
    if (!valid) fprintf(stderr, "FAIL %s\n", message);
    assert(valid);
}

static NSURL *Bundle(NSString *root, NSString *name) {
    NSString *path = [root stringByAppendingPathComponent:name];
    Check([NSFileManager.defaultManager createDirectoryAtPath:[path stringByAppendingPathComponent:@"Contents"]
        withIntermediateDirectories:YES attributes:nil error:NULL], "create bundle");
    return [NSURL fileURLWithPath:path];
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
        NSString *input = @(argv[1]);
        char parent[PATH_MAX];
        Check(realpath(input.stringByDeletingLastPathComponent.fileSystemRepresentation, parent) != NULL, "canonical fixture parent");
        NSString *root = [@(parent) stringByAppendingPathComponent:input.lastPathComponent];
        NSURL *source = Bundle(root, @"update/source.app"), *target = Bundle(root, @"target.app");
        NSString *store = [root stringByAppendingPathComponent:@"store"];
        Check([NSFileManager.defaultManager createDirectoryAtPath:store withIntermediateDirectories:YES
            attributes:@{NSFilePosixPermissions:@0700} error:NULL], "create private store");
        NSURL *candidate = Prepare(store, source, target);
        if (argc == 3) {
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
        Check([child launchAndReturnError:NULL] && [ready.fileHandleForReading readDataOfLength:1].length == 1, "child is listening");
        NSDictionary *original = Acknowledgement(source);
        NSDictionary *receipt = [NSPropertyListSerialization propertyListWithData:original[@"data"] options:0 format:NULL error:NULL];
        NSDictionary *scope = [receipt dictionaryWithValuesForKeys:@[@"binding", @"source", @"target", @"preparation"]];
        Check(SSBindingHex(scope[@"preparation"], 64) && SSReadinessReadBound(source, target, Binding(), NULL) == SSReadinessReady,
            "framework accepts the helper's bound receipt");
        Check(SSWitnessQuery(directory, scope, geteuid()), "peer proves live scope");
        Check(!SSWitnessQuery(directory, scope, geteuid() == 0 ? 1 : 0), "wrong peer uid refused");
        Check(!SSWitnessServe(directory, scope, geteuid(), ^{return YES;}, NULL), "active endpoint cannot be reclaimed");
        for (NSString *key in @[@"source", @"target", @"binding"]) {
            NSMutableDictionary *different = [scope mutableCopy], *value = [scope[key] mutableCopy];
            if ([key isEqual:@"binding"]) value[@"candidate"] = @"other";
            else value[@"path"] = @"/other";
            different[key] = value;
            Check(!SSWitnessQuery(directory, different, geteuid()), "response belongs to original source, target and binding");
        }
        NSMutableDictionary *other = [scope mutableCopy];
        other[@"preparation"] = [@"f" stringByPaddingToLength:64 withString:@"f" startingAtIndex:0];
        Check(!SSWitnessQuery(directory, other, geteuid()), "another private preparation cannot answer the pinned receipt");
        NSString *private = candidate.path.stringByDeletingLastPathComponent;
        Check(chmod(private.fileSystemRepresentation, 0755) == 0 && !SSWitnessQuery(directory, scope, geteuid()),
            "new private-directory permissions invalidate proof");
        Check(chmod(private.fileSystemRepresentation, 0700) == 0, "restore fixture mode");
        NSString *saved = [candidate.path stringByAppendingString:@".saved"];
        Check(rename(candidate.path.fileSystemRepresentation, saved.fileSystemRepresentation) == 0, "move fixture candidate");
        Bundle(private, candidate.lastPathComponent);
        Check(!SSWitnessQuery(directory, scope, geteuid()), "replacement at same path invalidates proof");
        Check([NSFileManager.defaultManager removeItemAtURL:candidate error:NULL] &&
            rename(saved.fileSystemRepresentation, candidate.path.fileSystemRepresentation) == 0 &&
            SSWitnessQuery(directory, scope, geteuid()), "restore original candidate identity");
        Check(kill(child.processIdentifier, SIGKILL) == 0, "interrupt waiting helper");
        [child waitUntilExit];
        NSString *socketPath = [directory stringByAppendingPathComponent:Binding()[@"requestId"]];
        struct stat info;
        Check(lstat(socketPath.fileSystemRepresentation, &info) == 0 && S_ISSOCK(info.st_mode) &&
            !SSWitnessQuery(directory, scope, geteuid()), "orphan socket has no proof");
        candidate = Prepare(store, source, target);
        dispatch_block_t stop = SSPreparationWatch(source, target, Binding(), candidate, directory, NULL);
        Check(stop != nil && SSWitnessQuery(directory, scope, geteuid()) && [original isEqual:Acknowledgement(source)],
            "restarted helper reclaims stale socket and preserves all pinned public receipt bytes and inode metadata");
        stop();
        Check(!SSWitnessQuery(directory, scope, geteuid()), "stopping withdraws proof");
        Check([@"keep" writeToFile:socketPath atomically:NO encoding:NSUTF8StringEncoding error:NULL] &&
            !SSWitnessServe(directory, scope, geteuid(), ^{return YES;}, NULL) &&
            [@"keep" isEqual:[NSString stringWithContentsOfFile:socketPath encoding:NSUTF8StringEncoding error:NULL]], "unrelated entry preserved");
        Check(unlink(socketPath.fileSystemRepresentation) == 0, "remove fixture file");
        Check(rename(private.fileSystemRepresentation, [root stringByAppendingPathComponent:@"old-copy"].fileSystemRepresentation) == 0,
            "preserve original private directory outside the preparation store");
        candidate = SSPreparationCopy(source, target, Binding(), NULL);
        NSError *failure = nil;
        Check(candidate != nil && !SSPreparationWatch(source, target, Binding(), candidate, directory, &failure) && failure.code == ESTALE &&
            !SSWitnessQuery(directory, scope, geteuid()), "a rebuilt copy cannot resume the old preparation");
        SSPreparationClose();
        NSURL *next = Bundle(root, @"next/source.app");
        NSString *nextStore = [root stringByAppendingPathComponent:@"next-store"];
        Check([NSFileManager.defaultManager createDirectoryAtPath:nextStore withIntermediateDirectories:NO
            attributes:@{NSFilePosixPermissions:@0700} error:NULL], "create independent preparation store");
        candidate = Prepare(nextStore, next, target);
        Check(chmod(directory.fileSystemRepresentation, 0700) == 0 &&
            !SSPreparationWatch(next, target, Binding(), candidate, directory, &failure) && failure.code == EPERM &&
            stat(directory.fileSystemRepresentation, &info) == 0 && (info.st_mode & ALLPERMS) == 0700,
            "existing private namespace permissions preserved");
        failure = nil;
        Check(SSReadinessReadBound(next, target, Binding(), &failure) == SSReadinessFailed && failure.code == EPERM,
            "framework observes the endpoint error without polling for a timeout");
        NSInteger code = 0;
        Check(SSPreparationRecoverFailure(next, target, Binding(), &code, NULL) == SSPreparationFailureRestored && code == EPERM,
            "endpoint failure is durable in the original bound journal");
        SSPreparationClose();
        NSURL *legacy = Bundle(root, @"legacy/source.app");
        NSString *legacyStore = [root stringByAppendingPathComponent:@"legacy-store"];
        Check([NSFileManager.defaultManager createDirectoryAtPath:legacyStore withIntermediateDirectories:NO
            attributes:@{NSFilePosixPermissions:@0700} error:NULL] && chmod(directory.fileSystemRepresentation, 0711) == 0,
            "create legacy preparation fixture");
        candidate = Prepare(legacyStore, legacy, target);
        Check(SSReadinessPublishBound(legacy, target, Binding(), YES, 0, NULL) &&
            SSReadinessReadBound(legacy, target, Binding(), NULL) == SSReadinessReady, "legacy scheduling receipt remains readable");
        failure = nil;
        Check(!SSPreparationWatch(legacy, target, Binding(), candidate, directory, &failure) && failure.code == ESTALE,
            "a legacy success cannot attest an earlier private copy");
        SSPreparationClose();
        Check([NSFileManager.defaultManager removeItemAtPath:@(temporary) error:NULL], "remove isolated namespace");
        puts("live preparation, peer UID, request binding, private candidate, disconnect and crash recovery passed");
    }
    return 0;
}
