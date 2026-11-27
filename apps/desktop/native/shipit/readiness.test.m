#import "readiness.h"
#include <assert.h>
#include <sys/stat.h>
#include <sys/file.h>
#include <sys/acl.h>
#include <unistd.h>
#include <fcntl.h>
#include <limits.h>
#include <stdlib.h>
#include <sys/wait.h>

static BOOL FailACLSetup, FailACLRead;
static int SetupError;
static int FixtureSetProperty(filesec_t security, filesec_property_t property, const void *value) {
    if (FailACLSetup && property == FILESEC_ACL) {
        if (SetupError) errno = SetupError;
        return -1;
    }
    int result = filesec_set_property(security, property, value);
    if (FailACLSetup && result == 0) errno = EEXIST;
    return result;
}
static acl_t FixtureGetACL(int fd, acl_type_t type) {
    if (FailACLRead) { errno = EIO; return NULL; }
    return acl_get_fd_np(fd, type);
}
#define filesec_set_property FixtureSetProperty
#define acl_get_fd_np FixtureGetACL
#import "readiness.m"
#undef filesec_set_property
#undef acl_get_fd_np

static void CheckProtectedDraft(NSString *parent) {
    char canonical[PATH_MAX];
    assert(realpath(parent.fileSystemRepresentation, canonical));
    parent = @(canonical);
    int directory = open(parent.fileSystemRepresentation, O_RDONLY | O_DIRECTORY | O_CLOEXEC);
    assert(directory >= 0);
    struct stat info;
    FailACLSetup = YES;
    for (NSNumber *code in @[@0, @(ENOTSUP)]) {
        SetupError = code.intValue;
        assert(SSOpenNext(directory, parent, YES) < 0 && errno == (SetupError ?: EIO));
        assert(fstatat(directory, SSNextAckName, &info, AT_SYMLINK_NOFOLLOW) < 0 && errno == ENOENT);
    }
    FailACLSetup = NO;
    FailACLRead = YES;
    assert(SSOpenNext(directory, parent, YES) < 0 && errno == ESTALE);
    assert(fstatat(directory, SSNextAckName, &info, AT_SYMLINK_NOFOLLOW) < 0 && errno == ENOENT);
    FailACLRead = NO;
    int draft = SSOpenNext(directory, parent, YES);
    int other = openat(directory, "other-draft", O_CREAT | O_EXCL | O_RDWR, 0600);
    assert(draft >= 0 && other >= 0);
    SSDiscardHeldNext(directory, other);
    assert(fstatat(directory, SSNextAckName, &info, AT_SYMLINK_NOFOLLOW) == 0);
    SSDiscardHeldNext(directory, draft);
    assert(close(other) == 0 && close(draft) == 0 && close(directory) == 0);
    NSLog(@"[readiness-test] protected draft ACL errors and inode-bound cleanup PASS");
}

static NSURL *Make(NSString *root, NSString *name) {
    NSURL *url = [NSURL fileURLWithPath:[root stringByAppendingPathComponent:name]];
    assert([NSFileManager.defaultManager createDirectoryAtURL:url withIntermediateDirectories:YES attributes:@{NSFilePosixPermissions:@0700} error:NULL]);
    return url;
}
static NSDictionary *DirectoryIdentity(NSString *path) {
    struct stat st;
    assert(lstat(path.fileSystemRepresentation, &st) == 0 && S_ISDIR(st.st_mode));
    return @{@"dev":@(st.st_dev), @"ino":@(st.st_ino), @"uid":@(st.st_uid)};
}
static NSDictionary *PreparationCapture(NSURL *bundle) {
    char canonical[PATH_MAX];
    assert(realpath(bundle.path.fileSystemRepresentation, canonical));
    NSString *path = @(canonical);
    return @{@"path":path, @"parent":DirectoryIdentity(path.stringByDeletingLastPathComponent),
        @"item":DirectoryIdentity(path), @"contents":DirectoryIdentity([path stringByAppendingPathComponent:@"Contents"])};
}
// Another publisher/remover must not pass a terminal check until the current
// writer has finished renaming, syncing, and releasing the source parent.
static void CheckBusyParent(NSURL *source, NSURL *target, NSDictionary *binding, NSDictionary *src, NSDictionary *dst) {
    const char *parent = source.path.stringByDeletingLastPathComponent.fileSystemRepresentation;
    int acquired[2], release[2];
    assert(pipe(acquired) == 0 && pipe(release) == 0);
    pid_t child = fork();
    assert(child >= 0);
    if (child == 0) {
        close(acquired[0]); close(release[1]);
        int held = open(parent, O_RDONLY | O_DIRECTORY | O_CLOEXEC);
        char byte = 1;
        if (held < 0 || flock(held, LOCK_EX) != 0 || write(acquired[1], &byte, 1) != 1 ||
            read(release[0], &byte, 1) != 1) _exit(1);
        _exit(0);
    }
    close(acquired[1]); close(release[0]);
    char byte;
    assert(read(acquired[0], &byte, 1) == 1);
    NSError *error = nil;
    assert(!SSReadinessPublishBound(source, target, binding, YES, 0, &error) && error.code == EWOULDBLOCK);
    error = nil;
    assert(!SSReadinessPublishCancellation(source, target, binding, src, dst, &error) && error.code == EWOULDBLOCK);
    error = nil;
    assert(!SSReadinessRemoveForRequest(source, binding, &error) && error.code == EWOULDBLOCK);
    assert(write(release[1], &byte, 1) == 1);
    close(acquired[0]); close(release[1]);
    int status;
    assert(waitpid(child, &status, 0) == child && WIFEXITED(status) && WEXITSTATUS(status) == 0);
}
static void CheckCancellation(NSString *root, NSURL *source, NSURL *target, NSString *ack) {
    Make(root, @"source/App.app/Contents");
    Make(root, @"live/App.app/Contents");
    NSDictionary *src = PreparationCapture(source), *dst = PreparationCapture(target);
    NSDictionary *binding = @{@"schema":@1, @"requestId":[@"a" stringByPaddingToLength:64 withString:@"a" startingAtIndex:0],
        @"sha512":[@"b" stringByPaddingToLength:128 withString:@"b" startingAtIndex:0], @"candidate":@"fixture", @"size":@1};
    assert(SSReadinessPublishBound(source, target, binding, YES, 0, NULL));
    NSData *prior = [NSData dataWithContentsOfFile:ack];
    NSError *error = nil;
    NSMutableDictionary *partial = [src mutableCopy];
    [partial removeObjectForKey:@"contents"];
    NSMutableDictionary *invalidIdentity = [src mutableCopy];
    invalidIdentity[@"contents"] = @{@"dev":@YES, @"ino":@1, @"uid":@1};
    for (id malformed in @[partial, invalidIdentity, NSNull.null]) {
        assert(!SSReadinessPublishCancellation(source, target, binding, malformed, dst, &error) && error.code == EINVAL);
        assert(!SSReadinessPublishCancellation(source, target, binding, src, malformed, &error) && error.code == EINVAL);
    }
    assert(!SSReadinessPublishCancellation(source, target, nil, src, dst, &error) && error.code == EINVAL);
    assert(!SSReadinessPublishCancellation(source, target, @{}, src, dst, &error) && error.code == EINVAL);
    assert(!SSReadinessPublishCancellation(source, target, binding, nil, dst, &error) && error.code == EINVAL);
    assert(!SSReadinessPublishCancellation(source, target, binding, src, nil, &error) && error.code == EINVAL);
    CheckBusyParent(source, target, binding, src, dst);
    assert([[NSData dataWithContentsOfFile:ack] isEqual:prior]);
    for (NSURL *bundle in @[source, target]) {
        NSString *contents = [bundle.path stringByAppendingPathComponent:@"Contents"];
        NSString *saved = [contents stringByAppendingString:@".saved"];
        assert(rename(contents.fileSystemRepresentation, saved.fileSystemRepresentation) == 0);
        assert(mkdir(contents.fileSystemRepresentation, 0700) == 0);
        error = nil;
        assert(!SSReadinessPublishCancellation(source, target, binding, src, dst, &error) && error.code == ESTALE);
        assert([[NSData dataWithContentsOfFile:ack] isEqual:prior]);
        assert(rmdir(contents.fileSystemRepresentation) == 0);
        assert(symlink(saved.fileSystemRepresentation, contents.fileSystemRepresentation) == 0);
        error = nil;
        assert(!SSReadinessPublishCancellation(source, target, binding, src, dst, &error) && error.code == ESTALE);
        assert([[NSData dataWithContentsOfFile:ack] isEqual:prior]);
        assert(unlink(contents.fileSystemRepresentation) == 0);
        assert(rename(saved.fileSystemRepresentation, contents.fileSystemRepresentation) == 0);
    }
    assert(SSReadinessRemove(source, NULL));
    assert(SSReadinessPublishCancellation(source, target, binding, src, dst, NULL)); // No predecessor acknowledgement.
    assert(!SSReadinessCapturePredecessor(source, nil, nil, NULL, &error) && error.code == EINVAL);
    assert(SSReadinessReadBound(source, target, binding, &error) == SSReadinessFailed && error.code == ECANCELED);
    BOOL missing = NO;
    assert(SSReadinessFailureSnapshot(source, target, binding, ECANCELED, &missing, NULL) && !missing);
    assert(SSReadinessPublishCancellation(source, target, binding, src, dst, NULL));
    NSData *cancelled = [NSData dataWithContentsOfFile:ack];
    NSMutableDictionary *next = [binding mutableCopy];
    next[@"requestId"] = [@"c" stringByPaddingToLength:64 withString:@"c" startingAtIndex:0];
    for (NSDictionary *invalid in @[@{@"ready":@YES}, @{@"code":@0}, @{@"binding":@{}}, @{@"source":partial}]) {
        NSMutableDictionary *malformed = [NSPropertyListSerialization propertyListWithData:cancelled options:NSPropertyListMutableContainers format:NULL error:NULL];
        [malformed addEntriesFromDictionary:invalid];
        NSData *wire = [NSPropertyListSerialization dataWithPropertyList:malformed format:NSPropertyListBinaryFormat_v1_0 options:0 error:NULL];
        assert([wire writeToFile:ack atomically:NO]);
        assert(SSReadinessReadBound(source, target, binding, &error) == SSReadinessFailed && error.code == EINVAL);
        assert(!SSReadinessFailedRequestBound(source, target, binding));
        assert(!SSReadinessPublishBound(source, target, binding, YES, 0, &error) && error.code == EINVAL);
        assert(!SSReadinessRemoveForRequest(source, next, &error));
    }
    assert([cancelled writeToFile:ack atomically:NO]);

    assert(!SSReadinessPublishBound(source, target, binding, YES, 0, &error) && error.code == ECANCELED);
    assert(!SSReadinessPublishBound(source, target, binding, NO, EIO, &error) && error.code == ECANCELED);
    assert(!SSReadinessPublish(source, target, YES, 0, &error) && error.code == ECANCELED);
    assert(!SSReadinessRemove(source, &error) && error.code == ECANCELED);
    assert(!SSReadinessRemoveForRequest(source, binding, &error) && error.code == ECANCELED);
    for (NSURL *bundle in @[source, target]) {
        NSString *contents = [bundle.path stringByAppendingPathComponent:@"Contents"];
        NSString *saved = [contents stringByAppendingString:@".replaced"];
        assert(rename(contents.fileSystemRepresentation, saved.fileSystemRepresentation) == 0);
        assert(mkdir(contents.fileSystemRepresentation, 0700) == 0);
        assert(SSReadinessReadBound(source, target, binding, &error) == SSReadinessFailed && error.code == ESTALE);
        assert(!SSReadinessFailedRequestBound(source, target, binding));
        assert(!SSReadinessRemoveForRequest(source, next, &error) && error.code == ESTALE);
        assert(!SSReadinessFailureSnapshot(source, target, binding, ECANCELED, &missing, &error) && !missing && error.code == ESTALE);
        assert(!SSReadinessPublishBound(source, target, binding, YES, 0, &error) && error.code == ECANCELED);
        assert(rmdir(contents.fileSystemRepresentation) == 0 && rename(saved.fileSystemRepresentation, contents.fileSystemRepresentation) == 0);
    }
    assert([[NSData dataWithContentsOfFile:ack] isEqual:cancelled]);
    NSURL *sibling = Make(root, @"source/Sibling.app");
    assert(!SSReadinessRemoveForRequest(sibling, next, &error) && error.code == ESTALE);
    assert(!SSReadinessPublishBound(sibling, target, next, YES, 0, &error) && error.code == ESTALE);
    assert(!SSReadinessPublishBound(source, sibling, binding, YES, 0, &error) && error.code == ESTALE);
    assert(!SSReadinessPublishBound(source, target, next, YES, 0, &error) && error.code == ESTALE);
    assert([[NSData dataWithContentsOfFile:ack] isEqual:cancelled]);
    assert(SSReadinessRemoveForRequest(source, next, NULL));
    assert(SSReadinessPublishBound(source, target, binding, NO, ECANCELED, NULL)); // Existing schema 1.
    assert(SSReadinessFailureSnapshot(source, target, binding, ECANCELED, &missing, NULL));
    assert(!SSReadinessPublishBound(source, target, binding, YES, 0, &error) && error.code == ECANCELED);
    assert(SSReadinessRemoveForRequest(source, next, NULL));
    assert(SSReadinessPublishBound(source, target, next, YES, 0, NULL));
    assert(SSReadinessReadBound(source, target, next, NULL) == SSReadinessReady);
    assert(SSReadinessRemove(source, NULL));
}
int main(int argc, const char **argv) {
    @autoreleasepool {
        assert(argc == 2);
        NSString *root = @(argv[1]);
        NSURL *source = Make(root, @"source/App.app"), *target = Make(root, @"live/App.app");
        CheckProtectedDraft(source.path.stringByDeletingLastPathComponent);
        NSString *ack = [source.path.stringByDeletingLastPathComponent stringByAppendingPathComponent:@".scholarseed-prepare.plist"];
        NSError *error = nil;
        assert(SSReadinessRead(source, target, &error) == SSReadinessPending);
        assert(SSReadinessPublish(source, target, YES, 0, &error));
        assert(SSReadinessRead(source, target, &error) == SSReadinessReady);
        assert(SSReadinessPublish(source, target, NO, 42, &error));
        assert(SSReadinessRead(source, target, &error) == SSReadinessFailed && error.code == 42);
        assert(SSReadinessPublish(source, target, YES, 0, &error));
        NSString *saved = [target.path stringByAppendingString:@".saved"];
        assert(rename(target.path.UTF8String, saved.UTF8String) == 0);
        Make(root, @"live/App.app");
        assert(SSReadinessRead(source, target, &error) == SSReadinessFailed);
        assert(rmdir(target.path.UTF8String) == 0 && rename(saved.UTF8String, target.path.UTF8String) == 0);
        assert(SSReadinessRead(source, target, &error) == SSReadinessReady);
        saved = [source.path stringByAppendingString:@".saved"];
        assert(rename(source.path.UTF8String, saved.UTF8String) == 0);
        Make(root, @"source/App.app");
        assert(SSReadinessRead(source, target, &error) == SSReadinessFailed);
        assert(!SSReadinessRemove(source, &error));
        assert(rmdir(source.path.UTF8String) == 0 && rename(saved.UTF8String, source.path.UTF8String) == 0);
        assert(SSReadinessRemove(source, &error));
        assert(SSReadinessRead(source, target, &error) == SSReadinessPending);
        assert(SSReadinessRemove(source, &error));
        NSLog(@"[readiness-test] pending ready failure identity replacement removal PASS");

        assert([@"malformed" writeToFile:ack atomically:NO encoding:NSUTF8StringEncoding error:NULL]);
        assert(SSReadinessRead(source, target, &error) == SSReadinessFailed);
        assert(!SSReadinessRemove(source, &error));
        assert(unlink(ack.UTF8String) == 0);
        NSString *external = [root stringByAppendingPathComponent:@"external"];
        assert([@"untouched" writeToFile:external atomically:NO encoding:NSUTF8StringEncoding error:NULL]);
        assert(symlink(external.UTF8String, ack.UTF8String) == 0);
        assert(SSReadinessRead(source, target, &error) == SSReadinessFailed);
        assert(!SSReadinessRemove(source, &error));
        assert(SSReadinessPublish(source, target, YES, 0, &error));
        assert([[NSString stringWithContentsOfFile:external encoding:NSUTF8StringEncoding error:NULL] isEqual:@"untouched"]);
        assert(SSReadinessRead(source, target, &error) == SSReadinessReady);
        assert(chmod(ack.UTF8String, 0666) == 0);
        assert(SSReadinessRead(source, target, &error) == SSReadinessFailed);
        assert(chmod(ack.UTF8String, 0644) == 0);
        NSString *alias = [root stringByAppendingPathComponent:@"ack-hardlink"];
        assert(link(ack.UTF8String, alias.UTF8String) == 0);
        assert(SSReadinessRead(source, target, &error) == SSReadinessFailed);
        assert(unlink(alias.UTF8String) == 0);
        assert(SSReadinessRemove(source, &error));
        assert([[NSMutableData dataWithLength:4097] writeToFile:ack atomically:NO]);
        assert(SSReadinessRead(source, target, &error) == SSReadinessFailed);
        assert(unlink(ack.UTF8String) == 0);
        assert(mkfifo(ack.UTF8String, 0600) == 0);
        assert(SSReadinessRead(source, target, &error) == SSReadinessFailed);
        assert(unlink(ack.UTF8String) == 0);
        NSLog(@"[readiness-test] malformed symlink hardlink writable oversized FIFO PASS");
        NSString *next = [source.path.stringByDeletingLastPathComponent stringByAppendingPathComponent:@".scholarseed-prepare.next"];
        pid_t child = fork(); assert(child >= 0);
        if (child == 0) {
            int partial = open(next.UTF8String, O_WRONLY | O_CREAT | O_EXCL | O_EXLOCK, 0600);
            assert(partial >= 0 && write(partial, "partial", 7) == 7 && fsync(partial) == 0);
            _exit(0); // Crash before rename: lock released, partial leaf remains.
        }
        int status; assert(waitpid(child, &status, 0) == child && WEXITSTATUS(status) == 0);
        assert(SSReadinessPublish(source, target, YES, 0, &error));
        assert(access(next.UTF8String, F_OK) != 0);
        assert(SSReadinessRead(source, target, &error) == SSReadinessReady);
        int empty = open(next.UTF8String, O_WRONLY | O_CREAT | O_EXCL, 0600); assert(empty >= 0); close(empty);
        assert(SSReadinessRemove(source, &error));
        assert(access(next.UTF8String, F_OK) != 0 && access(ack.UTF8String, F_OK) != 0);
        empty = open(next.UTF8String, O_WRONLY | O_CREAT | O_EXCL, 0600); assert(empty >= 0); close(empty);
        assert(SSReadinessRemove(source, &error)); // Missing ack still reclaims partial next.
        assert(access(next.UTF8String, F_OK) != 0);
        assert(symlink(external.UTF8String, next.UTF8String) == 0);
        assert(!SSReadinessPublish(source, target, YES, 0, &error));
        assert(!SSReadinessRemove(source, &error));
        assert([[NSString stringWithContentsOfFile:external encoding:NSUTF8StringEncoding error:NULL] isEqual:@"untouched"]);
        assert(unlink(next.UTF8String) == 0);
        int active = open(next.UTF8String, O_WRONLY | O_CREAT | O_EXCL | O_EXLOCK, 0600); assert(active >= 0);
        assert(!SSReadinessPublish(source, target, YES, 0, &error));
        assert(!SSReadinessRemove(source, &error));
        close(active);
        assert(SSReadinessRemove(source, &error));
        CheckCancellation(root, source, target, ack);
        NSLog(@"[readiness-test] checked source and target Contents for cancellation");
        NSLog(@"[readiness-test] partial-crash-republish empty-remove absent-ack symlink-next active-writer PASS");
    }
    return 0;
}
