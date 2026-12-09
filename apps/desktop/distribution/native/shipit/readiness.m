#import "readiness.h"
#import "binding.h"
#import "observation.h"
#include <sys/stat.h>
#include <sys/file.h>
#include <sys/acl.h>
#include <fcntl.h>
#include <unistd.h>
#include <errno.h>
#include <limits.h>
#include <stdlib.h>

static const char *SSAckName = ".scholarseed-prepare.plist";
static const char *SSNextAckName = ".scholarseed-prepare.next";
static const NSUInteger SSMaximumAckBytes = 4096;
static NSString * const SSReadinessPreparationDomain = @"SSReadinessPreparation";

static BOOL SSFail(NSError **error, int code) {
    if (error) *error = [NSError errorWithDomain:NSPOSIXErrorDomain code:code userInfo:nil];
    return NO;
}
static NSDictionary *SSIdentity(struct stat st) {
    return @{@"dev":@(st.st_dev), @"ino":@(st.st_ino), @"uid":@(st.st_uid)};
}
static BOOL SSValidCapture(id capture, BOOL contents) {
    if (![capture isKindOfClass:NSDictionary.class] || [capture count] != (contents ? 4u : 3u) ||
        ![capture[@"path"] isKindOfClass:NSString.class] || ![capture[@"path"] hasPrefix:@"/"]) return NO;
    for (NSString *part in contents ? @[@"parent", @"item", @"contents"] : @[@"parent", @"item"]) {
        id identity = capture[part];
        if (![identity isKindOfClass:NSDictionary.class] || [identity count] != 3) return NO;
        for (NSString *key in @[@"dev", @"ino", @"uid"])
            if (!SSObservationInteger(identity[key]) || [identity[key] longLongValue] < 0) return NO;
    }
    return YES;
}
// Schema 1 bound ECANCELED acknowledgements predate the Contents-qualified schema.
static BOOL SSCancellation(id record) {
    if (![record isKindOfClass:NSDictionary.class] || [record count] != 6 ||
        !SSObservationInteger(record[@"schema"]) || !SSBindingValid(record[@"binding"]) ||
        !SSObservationBoolean(record[@"ready"]) || [record[@"ready"] boolValue] ||
        !SSObservationInteger(record[@"code"]) || ![record[@"code"] isEqual:@(ECANCELED)]) return NO;
    BOOL scoped = [record[@"schema"] isEqual:@2];
    return (scoped || [record[@"schema"] isEqual:@1]) &&
        SSValidCapture(record[@"source"], scoped) && SSValidCapture(record[@"target"], scoped);
}
static BOOL SSBaseMatches(NSDictionary *capture, NSDictionary *base) {
    return [capture[@"path"] isEqual:base[@"path"]] && [capture[@"parent"] isEqual:base[@"parent"]] &&
        [capture[@"item"] isEqual:base[@"item"]];
}
static BOOL SSSameAcrossMounts(NSDictionary *previous, NSDictionary *current) {
    if (![previous[@"path"] isEqual:current[@"path"]]) return NO;
    for (NSString *part in @[@"parent", @"item", @"contents"]) {
        if (![previous[part][@"ino"] isEqual:current[part][@"ino"]] ||
            ![previous[part][@"uid"] isEqual:current[part][@"uid"]]) return NO;
    }
    return YES;
}
static int SSOpenDirectory(NSString *path) {
    int fd = open("/", O_RDONLY | O_DIRECTORY | O_CLOEXEC);
    if (fd < 0) return -1;
    for (NSString *component in path.pathComponents) {
        if ([component isEqual:@"/"]) continue;
        int next = openat(fd, component.fileSystemRepresentation, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
        int code = errno; close(fd); fd = next; errno = code;
        if (fd < 0) break;
    }
    return fd;
}
static NSDictionary *SSCapture(NSURL *url, int *parentFD, NSDictionary *expected) {
    if (!url.isFileURL || ![url.path hasPrefix:@"/"]) { errno = EINVAL; return nil; }
    NSString *path = url.path.stringByStandardizingPath;
    if ([path isEqual:@"/"]) { errno = EINVAL; return nil; }
    // Resolve only the parent once (including macOS /var aliases), then walk its
    // canonical components with no-follow descriptors and reject a symlink leaf.
    char canonical[PATH_MAX];
    if (!realpath(path.stringByDeletingLastPathComponent.fileSystemRepresentation, canonical)) return nil;
    NSString *parent = @(canonical);
    int fd = SSOpenDirectory(parent);
    if (fd < 0) return nil;
    struct stat p, s;
    BOOL ok = fstat(fd, &p) == 0 && fstatat(fd, path.lastPathComponent.fileSystemRepresentation, &s, AT_SYMLINK_NOFOLLOW) == 0;
    if (ok && !S_ISDIR(s.st_mode)) { errno = EINVAL; ok = NO; }
    if (!ok) { int code = errno; close(fd); errno = code; return nil; }
    NSDictionary *capture = @{@"path":[parent stringByAppendingPathComponent:path.lastPathComponent], @"parent":SSIdentity(p), @"item":SSIdentity(s)};
    if (expected) {
        // Open the bundle relative to its pinned parent before observing Contents.
        int bundle = openat(fd, path.lastPathComponent.fileSystemRepresentation, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
        struct stat opened, inner;
        int failure = 0;
        if (bundle < 0 || fstat(bundle, &opened) != 0 || fstatat(bundle, "Contents", &inner, AT_SYMLINK_NOFOLLOW) != 0)
            failure = errno;
        else {
            NSMutableDictionary *scope = [capture mutableCopy];
            scope[@"contents"] = SSIdentity(inner);
            if (!S_ISDIR(inner.st_mode) || ![SSIdentity(opened) isEqual:capture[@"item"]] || ![scope isEqual:expected]) failure = ESTALE;
        }
        if (bundle >= 0 && close(bundle) != 0 && failure == 0) failure = errno;
        if (failure) { close(fd); errno = failure; return nil; }
    }
    if (parentFD) *parentFD = fd;
    else if (close(fd) != 0) return nil;
    return capture;
}
static BOOL SSRecaptureMatches(NSURL *url, NSDictionary *initial, NSDictionary *expected, NSError **error) {
    NSDictionary *current = SSCapture(url, NULL, expected);
    if (!current) return SSFail(error, errno);
    return [initial isEqual:current] || SSFail(error, ESTALE);
}
BOOL SSReadinessFileHasNoACL(int fd) {
    errno = 0;
    acl_t acl = acl_get_fd_np(fd, ACL_TYPE_EXTENDED);
    if (!acl) return errno == ENOENT;
    acl_free(acl);
    return NO;
}
// A failed writer may clean up only the inode it still holds.
static void SSDiscardHeldDraft(int directory, int fd, const char *name) {
    struct stat held, named;
    if (fstat(fd, &held) == 0 && S_ISREG(held.st_mode) && held.st_uid == geteuid() &&
        fstatat(directory, name, &named, AT_SYMLINK_NOFOLLOW) == 0 &&
        S_ISREG(named.st_mode) && [SSIdentity(held) isEqual:SSIdentity(named)]) unlinkat(directory, name, 0);
}
static int SSConfigureReceiptACL(acl_t acl, filesec_t security) {
    acl_flagset_t flags;
    mode_t mode = 0600;
    errno = 0;
    if (acl_get_flagset_np(acl, &flags) != 0) return errno ?: EIO;
    errno = 0;
    if (acl_add_flag_np(flags, ACL_FLAG_NO_INHERIT) != 0) return errno ?: EIO;
    errno = 0;
    if (filesec_set_property(security, FILESEC_MODE, &mode) != 0) return errno ?: EIO;
    errno = 0;
    if (filesec_set_property(security, FILESEC_ACL, &acl) != 0) return errno ?: EIO;
    return 0;
}
// Suppress ACL inheritance at inode creation. Clearing an ACL after open would
// leave a window for a writer to acquire a descriptor that survives chmod.
int SSReadinessOpenPrivateDraft(int directory, const char *name) {
    int flags = O_WRONLY | O_CREAT | O_EXCL | O_EXLOCK | O_NONBLOCK | O_CLOEXEC;
    // openx_np takes a path. Address the locked directory by its volume and
    // object ID so a rename of the source parent cannot redirect creation.
    struct stat parent;
    if (fstat(directory, &parent) != 0) return -1;
    NSString *path = [NSString stringWithFormat:@"/.vol/%u/%llu/%s",
        (unsigned)parent.st_dev, (unsigned long long)parent.st_ino, name];
    errno = 0;
    acl_t acl = acl_init(0);
    if (!acl) { if (!errno) errno = ENOMEM; return -1; }
    errno = 0;
    filesec_t security = filesec_init();
    int saved = security ? SSConfigureReceiptACL(acl, security) : (errno ?: ENOMEM);
    int fd = -1;
    if (!saved) {
        fd = openx_np(path.fileSystemRepresentation, flags | O_NOFOLLOW_ANY, security);
        if (fd < 0) saved = errno ?: EIO;
    }
    if (security) filesec_free(security);
    acl_free(acl);
    if (fd < 0) { errno = saved; return -1; }
    struct stat held, named;
    if (fstat(fd, &held) == 0 && held.st_uid == geteuid() && S_ISREG(held.st_mode) && held.st_nlink == 1 &&
        fstatat(directory, name, &named, AT_SYMLINK_NOFOLLOW) == 0 &&
        [SSIdentity(held) isEqual:SSIdentity(named)] && SSReadinessFileHasNoACL(fd)) return fd;
    SSDiscardHeldDraft(directory, fd, name);
    close(fd); errno = ESTALE; return -1;
}
static int SSOpenNext(int directory, BOOL protected) {
    if (protected) return SSReadinessOpenPrivateDraft(directory, SSNextAckName);
    return openat(directory, SSNextAckName, O_WRONLY | O_CREAT | O_EXCL | O_EXLOCK | O_NONBLOCK | O_CLOEXEC | O_NOFOLLOW, 0600);
}
static BOOL SSReceiptACLMatches(int directory, NSDictionary *identity) {
    int fd = openat(directory, SSAckName, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC);
    if (fd < 0) return NO;
    struct stat held;
    BOOL safe = fstat(fd, &held) == 0 && S_ISREG(held.st_mode) && held.st_nlink == 1 &&
        [SSIdentity(held) isEqual:identity] && SSReadinessFileHasNoACL(fd);
    return close(fd) == 0 && safe;
}
static BOOL SSSafeAck(struct stat st) {
    return S_ISREG(st.st_mode) && st.st_nlink == 1 && (st.st_uid == 0 || st.st_uid == geteuid()) &&
        !(st.st_mode & (S_IWGRP | S_IWOTH)) && st.st_size > 0 && st.st_size <= (off_t)SSMaximumAckBytes;
}
// A killed writer may leave a partial/empty next file. Reclaim only this
// fixed, bounded, owned leaf; an active publisher holds an exclusive inode lock.
static BOOL SSRemoveNext(int directory) {
    int fd = openat(directory, SSNextAckName, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_EXLOCK | O_CLOEXEC);
    if (fd < 0) return errno == ENOENT;
    struct stat st, current;
    BOOL ok = fstat(fd, &st) == 0 && S_ISREG(st.st_mode) && st.st_nlink == 1 &&
        (st.st_uid == 0 || st.st_uid == geteuid()) && !(st.st_mode & (S_IWGRP | S_IWOTH)) &&
        st.st_size >= 0 && st.st_size <= (off_t)SSMaximumAckBytes &&
        fstatat(directory, SSNextAckName, &current, AT_SYMLINK_NOFOLLOW) == 0 &&
        [SSIdentity(st) isEqual:SSIdentity(current)] && S_ISREG(current.st_mode);
    if (!ok) { close(fd); errno = ESTALE; return NO; }
    ok = unlinkat(directory, SSNextAckName, 0) == 0 && fsync(directory) == 0;
    int saved = errno; close(fd); errno = saved;
    return ok;
}
static BOOL SSRemove(NSURL *source, NSDictionary *nextBinding, NSError **error) {
    int directory = -1;
    NSDictionary *src = SSCapture(source, &directory, nil);
    if (!src) return SSFail(error, errno);
    if (flock(directory, LOCK_EX | LOCK_NB) != 0) { int saved = errno; close(directory); return SSFail(error, saved); }
    int fd = openat(directory, SSAckName, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC);
    if (fd < 0) {
        int saved = errno;
        BOOL ok = saved == ENOENT && [src isEqual:SSCapture(source, NULL, nil)] && SSRemoveNext(directory);
        if (saved == ENOENT && !ok) saved = errno ?: ESTALE;
        close(directory); return ok ? YES : SSFail(error, saved);
    }
    struct stat st, current;
    BOOL ok = fstat(fd, &st) == 0 && SSSafeAck(st);
    uint8_t buffer[4097]; NSUInteger used = 0;
    while (ok && used < sizeof(buffer)) {
        ssize_t count = read(fd, buffer + used, sizeof(buffer) - used);
        if (count < 0 && errno == EINTR) continue;
        if (count < 0) { ok = NO; break; }
        if (!count) break;
        used += (NSUInteger)count;
    }
    close(fd);
    id record = ok && used <= SSMaximumAckBytes ? [NSPropertyListSerialization propertyListWithData:[NSData dataWithBytes:buffer length:used] options:0 format:NULL error:NULL] : nil;
    BOOL scoped = [record isKindOfClass:NSDictionary.class] && [record[@"schema"] isEqual:@2];
    BOOL cancelled = SSCancellation(record);
    ok = [record isKindOfClass:NSDictionary.class] && (scoped ? cancelled : [record[@"schema"] isEqual:@1]) &&
        (scoped ? SSBaseMatches(record[@"source"], src) : [record[@"source"] isEqual:src]) && [src isEqual:SSCapture(source, NULL, scoped ? record[@"source"] : nil)] &&
        fstatat(directory, SSAckName, &current, AT_SYMLINK_NOFOLLOW) == 0 &&
        SSSafeAck(current) && [SSIdentity(st) isEqual:SSIdentity(current)];
    if (!ok) { close(directory); return SSFail(error, ESTALE); }
    if (scoped && !SSCapture([NSURL fileURLWithPath:record[@"target"][@"path"]], NULL, record[@"target"])) {
        close(directory); return SSFail(error, ESTALE);
    }
    if (record[@"ownerFailure"] && (!nextBinding || [nextBinding isEqual:record[@"binding"]])) {
        close(directory); return SSFail(error, ECANCELED);
    }
    // Legacy helpers remove the schema 1 notification after termination; their
    // private journal retains the failure. Schema 2 pins the missing-copy fence here too.
    if (cancelled && ((!nextBinding && scoped) || [nextBinding isEqual:record[@"binding"]])) {
        close(directory); return SSFail(error, ECANCELED);
    }
    // Only this fixed leaf is removed. A substituted symlink is never followed.
    ok = SSRemoveNext(directory) && unlinkat(directory, SSAckName, 0) == 0 && fsync(directory) == 0;
    int saved = errno; close(directory);
    return ok ? YES : SSFail(error, saved);
}
BOOL SSReadinessRemove(NSURL *source, NSError **error) {
    return SSRemove(source, nil, error);
}
BOOL SSReadinessRemoveForRequest(NSURL *source, NSDictionary *binding, NSError **error) {
    if (!SSBindingValid(binding)) return SSFail(error, EINVAL);
    return SSRemove(source, binding, error);
}

BOOL SSReadinessCapturePredecessor(NSURL *source, NSDictionary *publication, NSString *previousDigest, NSString **digest, NSError **error) {
    if (!digest) return SSFail(error, EINVAL);
    *digest = nil;
    int directory = -1;
    if (!SSCapture(source, &directory, nil)) return SSFail(error, errno);
    NSError *failure = nil;
    NSDictionary *observation = SSObservationReadAt(directory, @(SSAckName), SSMaximumAckBytes, NO, YES, &failure);
    if (close(directory) != 0) return SSFail(error, errno);
    if (!observation) return failure.code == ENOENT ? YES : SSFail(error, (int)failure.code ?: EIO);
    id prior = [NSPropertyListSerialization propertyListWithData:observation[@"data"] options:0 format:NULL error:NULL];
    if (![prior isKindOfClass:NSDictionary.class]) return SSFail(error, EINVAL);
    if (![prior[@"schema"] isEqual:@2])
        return previousDigest ? SSFail(error, ESTALE) : YES;
    NSString *hash = observation[@"snapshot"][@"sha256"];
    if (!SSCancellation(prior) || ![prior[@"binding"] isEqual:publication[@"binding"]] ||
        (!([prior[@"source"] isEqual:publication[@"source"]] && [prior[@"target"] isEqual:publication[@"target"]]) &&
         ![hash isEqual:previousDigest])) return SSFail(error, ESTALE);
    *digest = hash;
    return YES;
}

// Called under the source parent's exclusive lock, shared by removal and all publishers.
static BOOL SSCanPublish(int directory, NSDictionary *next, NSString *previousDigest, NSError **error) {
    struct stat named;
    if (fstatat(directory, SSAckName, &named, AT_SYMLINK_NOFOLLOW) != 0)
        return errno == ENOENT ? YES : SSFail(error, errno);
    if (S_ISLNK(named.st_mode)) return previousDigest ? SSFail(error, ESTALE) : YES; // renameat never follows this leaf.
    NSDictionary *observation = SSObservationReadAt(directory, @(SSAckName), SSMaximumAckBytes, NO, YES, error);
    if (!observation) return NO;
    id prior = [NSPropertyListSerialization propertyListWithData:observation[@"data"] options:0 format:NULL error:NULL];
    if (![prior isKindOfClass:NSDictionary.class]) return SSFail(error, EINVAL);
    if (geteuid() != 0 && [observation[@"snapshot"][@"identity"][@"uid"] isEqual:@0])
        return SSFail(error, EPERM);
    if (previousDigest && ![observation[@"snapshot"][@"sha256"] isEqual:previousDigest] && ![prior isEqual:next])
        return SSFail(error, ESTALE);
    if (prior[@"ownerFailure"] &&
        (!next[@"binding"] || [prior[@"binding"] isEqual:next[@"binding"]]) && ![prior isEqual:next]) return SSFail(error, ECANCELED);
    if (!SSCancellation(prior)) {
        if ([prior[@"schema"] isEqual:@2]) return SSFail(error, EINVAL);
        return YES;
    }
    BOOL scoped = [prior[@"schema"] isEqual:@2];
    if (scoped && SSCancellation(next) && [next[@"schema"] isEqual:@2] && [prior[@"binding"] isEqual:next[@"binding"]] &&
        [observation[@"snapshot"][@"sha256"] isEqual:previousDigest] &&
        SSSameAcrossMounts(prior[@"source"], next[@"source"]) && SSSameAcrossMounts(prior[@"target"], next[@"target"])) return YES;
    if (!SSBaseMatches(prior[@"source"], next[@"source"]) || !SSBaseMatches(prior[@"target"], next[@"target"]) ||
        (next[@"binding"] && ![prior[@"binding"] isEqual:next[@"binding"]])) {
        // A new request clears its own source's predecessor before publishing.
        return scoped ? SSFail(error, ESTALE) : YES;
    }
    if (SSCancellation(next) && ([prior[@"schema"] isEqual:@1] || [prior isEqual:next])) return YES;
    return SSFail(error, ECANCELED);
}
static BOOL SSPublishBound(NSURL *source, NSURL *target, NSDictionary *binding, BOOL success, NSInteger code,
    NSDictionary *expectedSource, NSDictionary *expectedTarget, NSString *previousDigest, NSString *preparation, NSDictionary *ownerFailure, NSError **error) {
    if (binding && !SSBindingValid(binding)) return SSFail(error, EINVAL);
    int directory = -1;
    NSDictionary *src = SSCapture(source, &directory, expectedSource);
    if (!src) return SSFail(error, errno);
    NSDictionary *dst = SSCapture(target, NULL, expectedTarget);
    if (!dst) { int saved = errno; close(directory); return SSFail(error, saved); }
    struct stat parent;
    BOOL safe = fstat(directory, &parent) == 0 && !(parent.st_mode & (S_IWGRP | S_IWOTH)) &&
        (geteuid() == 0 || parent.st_uid == geteuid());
    if (!safe) { close(directory); return SSFail(error, EPERM); }
    if (flock(directory, LOCK_EX | LOCK_NB) != 0) { int saved = errno; close(directory); return SSFail(error, saved); }
    BOOL scopedCancellation = expectedSource && !ownerFailure;
    NSMutableDictionary *record = [@{@"schema":scopedCancellation ? @2 : @1, @"source":scopedCancellation ? expectedSource : src,
        @"target":scopedCancellation ? expectedTarget : dst, @"ready":@(success), @"code":@(code)} mutableCopy];
    if (binding) record[@"binding"] = binding;
    if (ownerFailure) {
        record[@"ownerFailure"] = ownerFailure;
        NSDictionary *prior = SSObservationReadAt(directory, @(SSAckName), SSMaximumAckBytes, NO, YES, NULL);
        if ([prior[@"snapshot"][@"mode"] isEqual:@0644] && SSReceiptACLMatches(directory, prior[@"snapshot"][@"identity"]) &&
            [[NSPropertyListSerialization propertyListWithData:prior[@"data"] options:0 format:NULL error:NULL] isEqual:record] &&
            [src isEqual:SSCapture(source, NULL, expectedSource)] && [dst isEqual:SSCapture(target, NULL, expectedTarget)]) {
            int result = fsync(directory), saved = errno;
            close(directory);
            return result == 0 ? YES : SSFail(error, saved);
        }
    }
    if (preparation) {
        record[@"preparation"] = preparation;
        NSError *readError = nil;
        NSDictionary *prior = SSObservationReadAt(directory, @(SSAckName), SSMaximumAckBytes, NO, YES, &readError);
        if (prior) {
            // The source lock covers both observation and publication. Preserve the inode pinned by Desktop.
            // A legacy acknowledgement cannot identify a private copy. A rebuilt copy requires a new request.
            id value = [NSPropertyListSerialization propertyListWithData:prior[@"data"] options:0 format:NULL error:NULL];
            NSDictionary *identity = prior[@"snapshot"][@"identity"];
            BOOL exact = [value isEqual:record] && SSObservationBoolean(value[@"ready"]) &&
                SSObservationInteger(value[@"code"]) && SSObservationInteger(value[@"schema"]) &&
                SSBindingValid(value[@"binding"]) && SSValidCapture(value[@"source"], NO) && SSValidCapture(value[@"target"], NO) &&
                [prior[@"snapshot"][@"mode"] isEqual:@0644] && [src isEqual:SSCapture(source, NULL, nil)] &&
                [dst isEqual:SSCapture(target, NULL, nil)] &&
                (![identity[@"uid"] isEqual:@0] || SSReceiptACLMatches(directory, identity));
            int code = !exact ? ESTALE : fsync(directory) != 0 ? errno : 0;
            close(directory);
            return code ? SSFail(error, code) : YES;
        }
        if (readError.code != ENOENT) { close(directory); return SSFail(error, (int)readError.code ?: EIO); }
    }
    NSData *data = [NSPropertyListSerialization dataWithPropertyList:record format:NSPropertyListBinaryFormat_v1_0 options:0 error:error];
    if (!data || data.length > SSMaximumAckBytes) { close(directory); return SSFail(error, EFBIG); }
    if (!SSRemoveNext(directory)) { int saved = errno; close(directory); return SSFail(error, saved); }
    int fd = SSOpenNext(directory, geteuid() == 0 || ownerFailure);
    if (fd < 0) { int saved = errno; close(directory); return SSFail(error, saved); }
    const uint8_t *bytes = data.bytes; NSUInteger left = data.length;
    while (left) {
        ssize_t count = write(fd, bytes, left);
        if (count < 0 && errno == EINTR) continue;
        if (count <= 0) break;
        bytes += count; left -= (NSUInteger)count;
    }
    BOOL ok = left == 0 && fchmod(fd, 0644) == 0 && fsync(fd) == 0;
    int saved = errno;
    // Refuse a changed request even if copying finished successfully.
    if (ok && (![src isEqual:SSCapture(source, NULL, expectedSource)] || ![dst isEqual:SSCapture(target, NULL, expectedTarget)])) { ok = NO; saved = ESTALE; }
    // The named next inode is still exclusively held here, including against legacy writers.
    NSError *fenceError = nil;
    if (ok && !SSCanPublish(directory, record, previousDigest, &fenceError)) { ok = NO; saved = (int)fenceError.code ?: EIO; }
    BOOL published = NO;
    if (ok) {
        struct stat held, named;
        saved = 0;
        if (fstat(fd, &held) != 0 || fstatat(directory, SSNextAckName, &named, AT_SYMLINK_NOFOLLOW) != 0) saved = errno;
        else if (![SSIdentity(held) isEqual:SSIdentity(named)]) saved = ESTALE;
        else if (renameat(directory, SSNextAckName, directory, SSAckName) != 0) saved = errno;
        else {
            published = YES;
            if (fstatat(directory, SSAckName, &named, AT_SYMLINK_NOFOLLOW) != 0) saved = errno;
            else if (![SSIdentity(held) isEqual:SSIdentity(named)]) saved = ESTALE;
            else if (fsync(directory) != 0) saved = errno;
            if (saved) NSLog(@"[shipit-readiness] event=published-receipt-unconfirmed errno=%d", saved);
        }
        ok = !saved;
    }
    if (!ok && !published) SSDiscardHeldDraft(directory, fd, SSNextAckName);
    close(fd); close(directory);
    if (!ok && published) {
        if (error) *error = [NSError errorWithDomain:NSPOSIXErrorDomain code:saved ?: EIO
            userInfo:@{NSLocalizedFailureReasonErrorKey:@"The renamed readiness receipt could not be confirmed."}];
        return NO;
    }
    return ok ? YES : SSFail(error, saved ?: EIO);
}
BOOL SSReadinessPublishBound(NSURL *source, NSURL *target, NSDictionary *binding, BOOL success, NSInteger code, NSError **error) {
    NSString *step = success ? @"publish-ready-receipt" : @"publish-failure-receipt";
    SSPreparationEvent(binding, step, nil, nil);
    BOOL written = SSPublishBound(source, target, binding, success, code, nil, nil, nil, nil, nil, error);
    SSPreparationEvent(binding, step, written ? @"ok" : @"failed", !written && error ? *error : nil);
    return written;
}
BOOL SSReadinessPublishOwnerFailure(NSURL *source, NSURL *target, NSDictionary *binding, NSInteger code,
    NSDictionary *sourceCapture, NSDictionary *targetCapture, NSString *candidate, NSDictionary *state, NSError **error) {
    if (!SSBindingValid(binding) || !code || code == ECANCELED || !SSValidCapture(sourceCapture, YES) ||
        !SSValidCapture(targetCapture, YES) || !candidate.isAbsolutePath || !SSBindingHex(state[@"sha256"], 64)) return SSFail(error, EINVAL);
    NSDictionary *receipt = @{@"state":state, @"candidate":candidate, @"sourceContents":sourceCapture[@"contents"], @"targetContents":targetCapture[@"contents"]};
    return SSPublishBound(source, target, binding, NO, code, sourceCapture, targetCapture, nil, nil, receipt, error);
}
BOOL SSReadinessPublishWitness(NSURL *source, NSURL *target, NSDictionary *binding, NSString *preparation, NSError **error) {
    if (!SSBindingValid(binding) || !SSBindingHex(preparation, 64)) return SSFail(error, EINVAL);
    SSPreparationEvent(binding, @"publish-witness-receipt", nil, nil);
    BOOL written = SSPublishBound(source, target, binding, YES, 0, nil, nil, nil, preparation, nil, error);
    SSPreparationEvent(binding, @"publish-witness-receipt", written ? @"ok" : @"failed", !written && error ? *error : nil);
    return written;
}
BOOL SSReadinessPublishCancellation(NSURL *source, NSURL *target, NSDictionary *binding,
    NSDictionary *expectedSource, NSDictionary *expectedTarget, NSError **error) {
    return SSReadinessRepublishCancellation(source, target, binding, expectedSource, expectedTarget, nil, error);
}
BOOL SSReadinessRepublishCancellation(NSURL *source, NSURL *target, NSDictionary *binding,
    NSDictionary *expectedSource, NSDictionary *expectedTarget, NSString *previousDigest, NSError **error) {
    if (!SSBindingValid(binding) || !SSValidCapture(expectedSource, YES) || !SSValidCapture(expectedTarget, YES)) return SSFail(error, EINVAL);
    return SSPublishBound(source, target, binding, NO, ECANCELED, expectedSource, expectedTarget, previousDigest, nil, nil, error);
}
BOOL SSReadinessPublish(NSURL *source, NSURL *target, BOOL success, NSInteger code, NSError **error) {
    return SSReadinessPublishBound(source, target, nil, success, code, error);
}
static NSDictionary *SSReadinessObserveBound(NSURL *source, NSURL *target, NSDictionary *binding, BOOL strict, BOOL *pending, NSError **error) {
    if (pending) *pending = NO;
    int directory = -1;
    NSDictionary *src = SSCapture(source, &directory, nil);
    NSDictionary *dst = src ? SSCapture(target, NULL, nil) : nil;
    if (!src || !dst) { int saved = errno; if (directory >= 0) close(directory); SSFail(error, saved); return nil; }
    NSDictionary *observation = SSObservationReadAt(directory, @(SSAckName), SSMaximumAckBytes, NO, YES, error);
    int saved = errno;
    if (close(directory) != 0) { SSFail(error, errno); return nil; }
    if (!observation) { if (pending && saved == ENOENT) *pending = YES; return nil; }
    id record = [NSPropertyListSerialization propertyListWithData:observation[@"data"] options:0 format:NULL error:NULL];
    BOOL scoped = [record isKindOfClass:NSDictionary.class] && [record[@"schema"] isEqual:@2];
    BOOL ok = [record isKindOfClass:NSDictionary.class] && (scoped ? SSCancellation(record) : [record[@"schema"] isEqual:@1]) &&
        (!binding || (SSBindingValid(binding) && [binding isEqual:record[@"binding"]])) &&
        [record[@"ready"] isKindOfClass:NSNumber.class] && [record[@"code"] isKindOfClass:NSNumber.class];
    if (ok && record[@"preparation"]) ok = !scoped && [record count] == 7 && SSBindingValid(record[@"binding"]) &&
        SSObservationInteger(record[@"schema"]) && SSObservationBoolean(record[@"ready"]) && [record[@"ready"] boolValue] &&
        SSObservationInteger(record[@"code"]) && [record[@"code"] isEqual:@0] && SSBindingHex(record[@"preparation"], 64);
    if (ok && record[@"ownerFailure"]) ok = !scoped && [record count] == 7 &&
        SSBindingValid(record[@"binding"]) && SSObservationInteger(record[@"schema"]) &&
        SSObservationBoolean(record[@"ready"]) && ![record[@"ready"] boolValue] && SSObservationInteger(record[@"code"]) &&
        ![record[@"code"] isEqual:@0] && ![record[@"code"] isEqual:@(ECANCELED)] &&
        [record[@"ownerFailure"] isKindOfClass:NSDictionary.class] && [record[@"ownerFailure"] count] == 4;
    if (strict) ok = ok && [record count] == 6 && SSBindingValid(binding) &&
        SSObservationInteger(record[@"schema"]) && SSObservationBoolean(record[@"ready"]) && SSObservationInteger(record[@"code"]);
    if (!ok) { SSFail(error, EINVAL); return nil; }
    if (!(scoped ? SSBaseMatches(record[@"source"], src) && SSBaseMatches(record[@"target"], dst) :
          [record[@"source"] isEqual:src] && [record[@"target"] isEqual:dst])) {
        SSFail(error, ESTALE); return nil;
    }
    if (!SSRecaptureMatches(source, src, scoped ? record[@"source"] : nil, error) ||
        !SSRecaptureMatches(target, dst, scoped ? record[@"target"] : nil, error)) return nil;
    return @{@"record":record, @"snapshot":observation[@"snapshot"]};
}
NSDictionary *SSReadinessFailureSnapshot(NSURL *source, NSURL *target, NSDictionary *binding, NSInteger code, BOOL *missing, NSError **error) {
    NSDictionary *observation = SSReadinessObserveBound(source, target, binding, YES, missing, error);
    if (!observation) return nil;
    NSDictionary *record = observation[@"record"];
    if (!record || [record[@"ready"] boolValue] || [record[@"code"] longLongValue] != code) { SSFail(error, EINVAL); return nil; }
    return observation[@"snapshot"];
}
NSInteger SSReadinessReadBound(NSURL *source, NSURL *target, NSDictionary *binding, NSError **error) {
    BOOL pending = NO;
    NSDictionary *observation = SSReadinessObserveBound(source, target, binding, NO, &pending, error);
    if (!observation) { if (pending && error) *error = nil; return pending ? SSReadinessPending : SSReadinessFailed; }
    NSDictionary *record = observation[@"record"];
    if ([record[@"ready"] boolValue]) return SSReadinessReady;
    if (error) *error = [NSError errorWithDomain:SSReadinessPreparationDomain code:[record[@"code"] integerValue] userInfo:nil];
    return SSReadinessFailed;
}
BOOL SSReadinessFailedRequest(NSURL *source, NSURL *target) {
    return SSReadinessFailedRequestBound(source, target, nil);
}
NSInteger SSReadinessRead(NSURL *source, NSURL *target, NSError **error) {
    return SSReadinessReadBound(source, target, nil, error);
}
BOOL SSReadinessFailedRequestBound(NSURL *source, NSURL *target, NSDictionary *binding) {
    NSError *error = nil;
    return SSReadinessReadBound(source, target, binding, &error) == SSReadinessFailed && [error.domain isEqual:SSReadinessPreparationDomain];
}
