#import "preparation.h"
#import "readiness.h"
#import "binding.h"
#import "cleanup.h"
#import "observation.h"
#import "persistent.h"
#import "witness.h"
#import "retirement.h"
#import "succession.h"
#include <sys/stat.h>
#include <sys/file.h>
#include <sys/mount.h>
#include <fcntl.h>
#include <unistd.h>
#include <dirent.h>
#include <errno.h>
#include <limits.h>
#include <stdlib.h>
#include <string.h>
#include <stdio.h>
#include <mach/mach_time.h>

static NSString * const SSPreparationDirectory = @"CandidatePreparation";
static NSString * const SSPreparationJournal = @"journal.plist";
static NSString * const SSPreparationNext = @"journal.next";
static NSString * const SSPreparationLock = @"lock";
static NSString * const SSPreparationSchema = @"1";
static NSString * const SSPreparationCopying = @"copying";
static NSString * const SSPreparationReady = @"ready";
static NSString * const SSPreparationTerminalVersion = @"1";
static NSString * const SSPreparationPrefix = @"shipit-candidate.";
static NSString * const SSPreparationSupersededPrefix = @"superseded-";
static NSString * const SSPreparationArchiveSuffix = @".plist";
static NSString * const SSPreparationArchiveNext = @".next";
static NSString * const SSPreparationStatePrefix = @"superseded-state-";
static NSString * const SSPreparationOrphanKind = @"orphan-preparation-observation";
static const NSUInteger SSPreparationLegacyFields = 8;
static const NSUInteger SSPreparationAttempts = 3;
static const off_t SSPreparationMaximumBytes = 64 * 1024;
static const double SSPreparationMilliseconds = 1000;
static const NSUInteger SSPreparationPublicationFields = 8;
static int SSPreparationFD = -1, SSPreparationLockFD = -1;
static NSMutableDictionary *SSPreparationRecord;
static NSMutableDictionary *SSPreparationOwnershipRecord;
static NSDictionary *SSPreparationWitnessState;
static BOOL SSPreparationReadOnly;
static NSDictionary *SSPreparationObservation;
static NSString *SSPreparationObservedDirectory;
static BOOL SSPreparationCloseUncertain;
static int SSPreparationUncertainCode;

static BOOL Fail(NSError **error, int code) {
    errno = code;
    if (error) *error = [NSError errorWithDomain:NSPOSIXErrorDomain code:code userInfo:nil];
    return NO;
}
int SSPreparationUncertaintyCode(void) {
    return SSPreparationCloseUncertain ? SSPreparationUncertainCode ?: EIO : 0;
}
static BOOL UncertainIO(NSError **error, int code) {
    if (!SSPreparationCloseUncertain) SSPreparationUncertainCode = code ?: EIO;
    SSPreparationCloseUncertain = YES;
    return Fail(error, SSPreparationUncertaintyCode());
}
static NSDictionary *Identity(struct stat value) {
    return @{@"dev":@(value.st_dev), @"ino":@(value.st_ino), @"uid":@(value.st_uid)};
}
static BOOL ValidIdentity(id value) {
    if (![value isKindOfClass:NSDictionary.class] || [value count] != 3) return NO;
    for (NSString *key in @[@"dev", @"ino", @"uid"]) if (![value[key] isKindOfClass:NSNumber.class]) return NO;
    return YES;
}
// Identity capture reports each failure at its caller and requires certain closes throughout the walk.
static int OpenDirectoryPath(NSString *path, const char **identityOperation) {
    if (identityOperation) *identityOperation = "open";
    if (![path hasPrefix:@"/"] || [path.pathComponents containsObject:@".."] || [path.pathComponents containsObject:@"."]) { errno = EINVAL; return -1; }
    int fd = open("/", O_RDONLY | O_DIRECTORY | O_CLOEXEC);
    if (fd < 0) {
        int code = errno;
        if (!identityOperation) NSLog(@"[shipit-directory] event=open-failed operation=open path=/ component=/ uid=%u euid=%u errno=%d", getuid(), geteuid(), code);
        errno = code;
        return -1;
    }
    for (NSString *component in path.pathComponents) {
        if ([component isEqual:@"/"]) continue;
        int next = openat(fd, component.fileSystemRepresentation, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
        int code = errno;
        if (close(fd) != 0 && identityOperation) {
            int closeCode = errno;
            if (next >= 0 && close(next) != 0) {
                int cleanupCode = errno;
                NSLog(@"[shipit-directory] event=cleanup-close-failed close-errno=%d cleanup-errno=%d", closeCode, cleanupCode);
            }
            *identityOperation = "close";
            UncertainIO(NULL, closeCode); // Preserve the first close failure even if cleanup also failed.
            return -1;
        }
        fd = next;
        errno = code;
        if (fd < 0) {
            if (identityOperation) *identityOperation = "openat";
            else NSLog(@"[shipit-directory] event=open-failed operation=openat path=%@ component=%@ uid=%u euid=%u errno=%d", path, component, getuid(), geteuid(), code);
            errno = code;
            return -1;
        }
    }
    return fd;
}
static int OpenDirectory(NSString *path) {
    return OpenDirectoryPath(path, NULL);
}
static NSDictionary *Capture(NSString *path, BOOL contents) {
    char canonical[PATH_MAX];
    if (!realpath(path.stringByDeletingLastPathComponent.fileSystemRepresentation, canonical)) return nil;
    NSString *parent = @(canonical);
    int fd = OpenDirectory(parent); if (fd < 0) return nil;
    struct stat p, item, inner;
    BOOL ok = fstat(fd, &p) == 0 && fstatat(fd, path.lastPathComponent.fileSystemRepresentation, &item, AT_SYMLINK_NOFOLLOW) == 0;
    int code = errno;
    if (ok && !S_ISDIR(item.st_mode)) { ok = NO; code = EINVAL; }
    if (ok && contents) {
        int child = openat(fd, path.lastPathComponent.fileSystemRepresentation, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
        struct stat opened;
        ok = child >= 0 && fstat(child, &opened) == 0;
        if (ok && ![Identity(opened) isEqual:Identity(item)]) { ok = NO; errno = ESTALE; }
        if (ok) ok = fstatat(child, "Contents", &inner, AT_SYMLINK_NOFOLLOW) == 0;
        code = errno;
        if (ok && !S_ISDIR(inner.st_mode)) { ok = NO; code = EINVAL; }
        if (child >= 0) close(child);
    }
    close(fd); errno = code;
    if (!ok) return nil;
    NSMutableDictionary *result = [@{@"path":[parent stringByAppendingPathComponent:path.lastPathComponent], @"parent":Identity(p), @"item":Identity(item)} mutableCopy];
    if (contents) result[@"contents"] = Identity(inner);
    return result;
}
static BOOL ValidCapture(id value, BOOL contents) {
    return [value isKindOfClass:NSDictionary.class] && [value[@"path"] isKindOfClass:NSString.class] &&
        [value[@"path"] hasPrefix:@"/"] && ValidIdentity(value[@"parent"]) && ValidIdentity(value[@"item"]) &&
        (!contents || ValidIdentity(value[@"contents"]));
}
static BOOL StrictCapture(NSDictionary *capture, BOOL contents) {
    if (!ValidCapture(capture, contents) || capture.count != (contents ? 4u : 3u)) return NO;
    for (NSString *part in contents ? @[@"parent", @"item", @"contents"] : @[@"parent", @"item"]) {
        NSDictionary *identity = capture[part];
        for (NSString *field in @[@"dev", @"ino", @"uid"])
            if (!SSObservationInteger(identity[field]) || [identity[field] longLongValue] < 0) return NO;
    }
    return YES;
}
static NSString *PersistentDirectory(NSString *path, NSDictionary *expected, NSString *subject, NSString *part, NSError **error) {
    const char *operation;
    int fd = OpenDirectoryPath(path, &operation);
    int code = fd < 0 ? errno : 0;
    BOOL unsupported = NO;
    char identity[SSPersistentIdentityBytes];
    if (fd >= 0) {
        struct stat info;
        struct statfs volume;
        if (fstat(fd, &info) != 0) { operation = "fstat"; code = errno; }
        else if (![Identity(info) isEqual:expected]) { operation = "identity-check"; code = ESTALE; }
        else if (fstatfs(fd, &volume) != 0) { operation = "fstatfs"; code = errno; }
        else if (!(volume.f_flags & MNT_LOCAL)) { operation = "local-volume"; code = ENOTSUP; unsupported = YES; }
        else {
            code = SSPersistentIdentity(fd, &info, identity, sizeof(identity), &operation);
            unsupported = code == ENOTSUP;
        }
        if (close(fd) != 0) {
            UncertainIO(NULL, errno);
            operation = "close";
            code = SSPreparationUncertaintyCode();
            unsupported = NO;
        }
    }
    if (!code) return @(identity);
    NSLog(@"[shipit-preparation] event=persistent-identity-unavailable subject=%@ part=%@ operation=%s errno=%d",
          subject, part, operation, code);
    // Only a volume without persistent identity support may publish ready without this proof.
    if (!unsupported) Fail(error, code);
    return nil;
}
static NSDictionary *PersistentPreparation(NSDictionary *record, NSError **error) {
    // Persisted journals store the preparation directory's parent at the top level.
    // Each source and target entry holds its own parent, item and Contents identities.
    NSMutableDictionary *result = [NSMutableDictionary dictionary];
    BOOL complete = YES;
    for (NSString *key in @[@"directory", @"source", @"target"]) {
        NSDictionary *capture = record[key];
        NSString *path = capture[@"path"];
        BOOL directory = [key isEqual:@"directory"];
        NSMutableDictionary *identities = directory ? result : [NSMutableDictionary dictionary];
        for (NSString *part in directory ? @[@"parent"] : @[@"parent", @"item", @"contents"]) {
            NSString *location = path;
            if ([part isEqual:@"parent"]) location = path.stringByDeletingLastPathComponent;
            if ([part isEqual:@"contents"]) location = [path stringByAppendingPathComponent:@"Contents"];
            NSError *failure = nil;
            NSString *identity = PersistentDirectory(location, capture[part], key, part, &failure);
            if (failure) { if (error) *error = failure; return nil; }
            if (identity) identities[part] = identity;
            else complete = NO;
        }
        if (!directory) result[key] = identities;
    }
    return complete ? result : nil;
}
// A rebuild keeps its other private directory reachable across a crash. An
// empty dictionary means the single rebuild was charged and cleanup finished.
static BOOL ValidRebuild(NSDictionary *record) {
  NSDictionary *rebuild = record[@"rebuild"];
  if (!rebuild) return YES;
  if (![rebuild isKindOfClass:NSDictionary.class] || ![record[@"state"] isEqual:SSPreparationReady] ||
      !SSBindingValid(record[@"binding"])) return NO;
  if (!rebuild.count) return YES;
  NSDictionary *directory = rebuild[@"directory"], *candidate = rebuild[@"candidate"], *active = record[@"directory"];
  return rebuild.count == (candidate ? 2u : 1u) && StrictCapture(directory, NO) &&
    [[directory[@"path"] lastPathComponent] hasPrefix:SSPreparationPrefix] &&
    ![directory[@"path"] isEqual:active[@"path"]] && ![directory[@"item"] isEqual:active[@"item"]] &&
    [[directory[@"path"] stringByDeletingLastPathComponent] isEqual:[active[@"path"] stringByDeletingLastPathComponent]] &&
    [directory[@"parent"] isEqual:active[@"parent"]] &&
    (candidate ? (StrictCapture(candidate, YES) && [candidate[@"parent"] isEqual:directory[@"item"]] &&
      [candidate[@"path"] isEqual:[directory[@"path"] stringByAppendingPathComponent:[record[@"source"][@"path"] lastPathComponent]]]) :
      (record[@"ownership"] || record[@"failure"]));
}
static BOOL ValidWatchFailureState(id state) {
    if (![state isKindOfClass:NSDictionary.class] || [state count] != 6 || !SSBindingHex(state[@"sha256"], 64) ||
        !SSObservationInteger(state[@"uid"]) || !ValidIdentity(state[@"parent"]) ||
        ![state[@"parent"][@"uid"] isEqual:state[@"uid"]]) return NO;
    for (NSString *field in @[@"device", @"inode", @"changed"]) {
        id value = state[field];
        if (![value isKindOfClass:NSString.class] || ![value length] || [value length] > 20 ||
            [value rangeOfCharacterFromSet:[[NSCharacterSet characterSetWithCharactersInString:@"0123456789"] invertedSet]].location != NSNotFound) return NO;
    }
    return YES;
}
static NSDictionary *TerminalPublication(NSDictionary *record) {
    NSDictionary *failure = record[@"failure"];
    if (![record[@"terminalVersion"] isEqual:SSPreparationTerminalVersion] || ![record[@"state"] isEqual:SSPreparationReady] || record[@"ownership"] ||
        ![failure isKindOfClass:NSDictionary.class] || !SSObservationInteger(failure[@"code"]) || !SSBindingValid(record[@"binding"]) ||
        !StrictCapture(record[@"source"], YES) || !StrictCapture(record[@"target"], YES) || !StrictCapture(failure[@"target"], YES) ||
        !StrictCapture(record[@"candidate"], YES) || !StrictCapture(record[@"directory"], NO)) return nil;
    NSMutableDictionary *publication = [@{@"schema":SSPreparationTerminalVersion, @"source":record[@"source"], @"target":record[@"target"],
        @"failureTarget":failure[@"target"], @"binding":record[@"binding"], @"code":failure[@"code"], @"candidate":record[@"candidate"],
        @"directory":record[@"directory"]} mutableCopy];
    if (failure[@"ownerState"]) publication[@"ownerState"] = failure[@"ownerState"];
    return publication;
}
static BOOL ValidTerminalRecord(NSDictionary *record) {
    id version = record[@"terminalVersion"], failure = record[@"failure"];
    id publication = [failure isKindOfClass:NSDictionary.class] ? failure[@"publication"] : nil;
    id predecessor = [failure isKindOfClass:NSDictionary.class] ? failure[@"previousReceipt"] : nil;
    if ([failure isKindOfClass:NSDictionary.class] && failure[@"ownerState"] &&
        (!version || !ValidWatchFailureState(failure[@"ownerState"]) || failure[@"launched"] ||
         ![failure[@"target"] isEqual:record[@"target"]] || [failure[@"code"] isEqual:@0] || [failure[@"code"] isEqual:@(ECANCELED)])) return NO;
    if (predecessor && (!SSRetirementHash(predecessor) || !publication || !record[@"persistent"] ||
        ![failure[@"code"] isEqual:@(ECANCELED)])) return NO;
    if (!version) return publication == nil;
    if (![version isKindOfClass:NSString.class] || ![version isEqual:SSPreparationTerminalVersion]) return NO;
    if (!publication) return YES;
    NSDictionary *expected = TerminalPublication(record);
    return [publication isKindOfClass:NSDictionary.class] && [publication count] == SSPreparationPublicationFields + (failure[@"ownerState"] ? 1 : 0) &&
        SSObservationInteger(publication[@"code"]) && SSBindingValid(publication[@"binding"]) &&
        StrictCapture(publication[@"source"], YES) && StrictCapture(publication[@"target"], YES) && StrictCapture(publication[@"failureTarget"], YES) &&
        StrictCapture(publication[@"candidate"], YES) && StrictCapture(publication[@"directory"], NO) && [publication isEqual:expected];
}
static BOOL CandidateOwnershipMatches(NSDictionary *expected, NSDictionary *current) {
    if (!current || ![current[@"path"] isEqual:expected[@"path"]] ||
        ![current[@"parent"] isEqual:expected[@"parent"]]) return NO;
    for (NSString *key in @[@"item", @"contents"]) {
        NSDictionary *before = expected[key], *after = current[key];
        if (![before[@"dev"] isEqual:after[@"dev"]] || ![before[@"ino"] isEqual:after[@"ino"]] ||
            (![before[@"uid"] isEqual:after[@"uid"]] && ![after[@"uid"] isEqual:@(getuid())])) return NO;
    }
    return YES;
}
static BOOL SaveRecord(NSDictionary *record, BOOL *published, NSError **error) {
    if (published) *published = NO;
    if (SSPreparationCloseUncertain) return Fail(error, SSPreparationUncertaintyCode());
    if (SSPreparationReadOnly) return Fail(error, EROFS);
    NSData *data = [NSPropertyListSerialization dataWithPropertyList:@{@"schema":SSPreparationSchema, @"record":record ?: @{}} format:NSPropertyListBinaryFormat_v1_0 options:0 error:error];
    if (!data) return NO;
    if (data.length > SSPreparationMaximumBytes) return Fail(error, EFBIG);
    if (unlinkat(SSPreparationFD, SSPreparationNext.UTF8String, 0) != 0 && errno != ENOENT) return Fail(error, errno);
    int fd = openat(SSPreparationFD, SSPreparationNext.UTF8String, O_CREAT | O_EXCL | O_NOFOLLOW | O_WRONLY | O_CLOEXEC, S_IRUSR | S_IWUSR);
    if (fd < 0) return Fail(error, errno);
    const uint8_t *bytes = data.bytes; NSUInteger left = data.length;
    while (left) {
        ssize_t n = write(fd, bytes, left);
        if (n < 0 && errno == EINTR) continue;
        if (n <= 0) { int code = n < 0 ? errno : EIO; if (close(fd) != 0) UncertainIO(NULL, errno); return Fail(error, code); }
        bytes += n; left -= (NSUInteger)n;
    }
    BOOL ok = fsync(fd) == 0; int code = errno;
    if (close(fd) != 0) { if (ok) code = errno; ok = NO; }
    if (!ok) return UncertainIO(error, code);
    if (renameat(SSPreparationFD, SSPreparationNext.UTF8String, SSPreparationFD, SSPreparationJournal.UTF8String) != 0) return Fail(error, errno);
    if (published) *published = YES;
    if (fsync(SSPreparationFD) != 0) return UncertainIO(error, errno);
    return YES;
}
static BOOL Save(NSError **error) {
  return SaveRecord(SSPreparationRecord, NULL, error);
}
BOOL SSPreparationCloseChecked(NSError **error) {
    if (SSPreparationCloseUncertain) return Fail(error, SSPreparationUncertaintyCode());
    for (NSUInteger index = 0; index < 2; index++) {
        int *descriptor = index == 0 ? &SSPreparationFD : &SSPreparationLockFD;
        int closing = *descriptor;
        *descriptor = -1;
        if (closing >= 0 && close(closing) != 0) return UncertainIO(error, errno);
    }
    SSPreparationRecord = nil;
    SSPreparationOwnershipRecord = nil;
    SSPreparationWitnessState = nil;
    SSPreparationReadOnly = NO;
    SSPreparationObservation = nil;
    SSPreparationObservedDirectory = nil;
    return YES;
}
void SSPreparationClose(void) {
    SSPreparationCloseChecked(NULL);
}
static BOOL SSPreparationOpenDirectoryMode(NSString *directory, BOOL readOnly, BOOL existing, NSError **error) {
    if (!SSPreparationCloseChecked(error)) return NO;
    SSPreparationReadOnly = readOnly;
    SSPreparationObservedDirectory = directory;
    SSPreparationFD = OpenDirectory(directory);
    if (SSPreparationFD < 0) return Fail(error, errno);
    struct stat st;
    if (fstat(SSPreparationFD, &st) != 0) { int code = errno; SSPreparationClose(); return Fail(error, code); }
    if (st.st_uid != geteuid() || (st.st_mode & (S_IRWXG | S_IRWXO))) { SSPreparationClose(); return Fail(error, EPERM); }
    SSPreparationLockFD = openat(SSPreparationFD, SSPreparationLock.UTF8String, (readOnly ? O_RDONLY | O_NONBLOCK : O_RDWR | (existing ? 0 : O_CREAT)) | O_NOFOLLOW | O_CLOEXEC, S_IRUSR | S_IWUSR);
    if (SSPreparationLockFD < 0) { int code = errno; SSPreparationClose(); return Fail(error, code); }
    if (fstat(SSPreparationLockFD, &st) != 0) { int code = errno; SSPreparationClose(); return Fail(error, code); }
    if (!S_ISREG(st.st_mode) || st.st_uid != geteuid() || st.st_nlink != 1 || (st.st_mode & (S_IRWXG | S_IRWXO))) { SSPreparationClose(); return Fail(error, EPERM); }
    if (flock(SSPreparationLockFD, LOCK_EX | LOCK_NB) != 0) { int code = errno; SSPreparationClose(); return Fail(error, code); }
    NSDictionary *observation = SSObservationReadAt(SSPreparationFD, SSPreparationJournal, (NSUInteger)SSPreparationMaximumBytes, YES, NO, error);
    if (!observation) { if (!readOnly && errno == ENOENT) return YES; int code = errno; SSPreparationClose(); return Fail(error, code); }
    id journal = [NSPropertyListSerialization propertyListWithData:observation[@"data"] options:NSPropertyListMutableContainers format:NULL error:error];
    id record = [journal isKindOfClass:NSDictionary.class] ? journal[@"record"] : nil;
    BOOL valid = [journal isKindOfClass:NSDictionary.class] && [journal[@"schema"] isEqual:SSPreparationSchema] && [record isKindOfClass:NSDictionary.class];
    if (valid && [record count]) {
        valid = ValidCapture(record[@"source"], YES) && ValidCapture(record[@"target"], YES) &&
            [record[@"attempts"] isKindOfClass:NSNumber.class] && [record[@"attempts"] unsignedIntegerValue] > 0 && [record[@"attempts"] unsignedIntegerValue] <= SSPreparationAttempts &&
            [@[SSPreparationCopying, SSPreparationReady] containsObject:record[@"state"]] &&
            ValidCapture(record[@"directory"], NO) && [record[@"directory"][@"path"] isKindOfClass:NSString.class] &&
            [[record[@"directory"][@"path"] lastPathComponent] hasPrefix:SSPreparationPrefix] &&
            (!record[@"candidate"] || ValidCapture(record[@"candidate"], YES)) &&
            (!record[@"binding"] || SSBindingValid(record[@"binding"])) &&
            (!record[@"ownership"] || [record[@"ownership"] isEqual:@YES]) &&
            (!record[@"failure"] || ([record[@"failure"] isKindOfClass:NSDictionary.class] &&
                [record[@"failure"][@"code"] isKindOfClass:NSNumber.class] &&
                (!record[@"failure"][@"launched"] || [record[@"failure"][@"launched"] isEqual:@YES]) &&
                ValidCapture(record[@"failure"][@"target"], YES) &&
                [record[@"failure"][@"target"][@"parent"] isEqual:record[@"target"][@"parent"]] &&
                [record[@"failure"][@"target"][@"item"] isEqual:record[@"target"][@"item"]] &&
                [record[@"failure"][@"target"][@"contents"] isEqual:record[@"target"][@"contents"]] &&
                [[record[@"failure"][@"target"][@"path"] stringByDeletingLastPathComponent] isEqual:[record[@"target"][@"path"] stringByDeletingLastPathComponent]])) &&
            ([record[@"state"] isEqual:SSPreparationCopying] || (ValidCapture(record[@"candidate"], YES) &&
                [record[@"candidate"][@"path"] isEqual:[record[@"directory"][@"path"] stringByAppendingPathComponent:[record[@"source"][@"path"] lastPathComponent]] ]));
    }
    if (valid) valid = ValidTerminalRecord(record) && ValidRebuild(record);
    if (!valid) { SSPreparationClose(); return Fail(error, EINVAL); }
    SSPreparationRecord = [record count] ? record : nil;
    if (readOnly) SSPreparationObservation = observation[@"snapshot"];
    return YES;
}
BOOL SSPreparationOpenDirectory(NSString *directory, NSError **error) {
    return SSPreparationOpenDirectoryMode(directory, NO, NO, error);
}
BOOL SSPreparationOpenExistingDirectory(NSString *directory, NSError **error) {
    if (!SSCleanupReadOnlySnapshot(error)) return NO;
    return SSPreparationOpenDirectoryMode(directory, YES, YES, error);
}
BOOL SSPreparationOpenMaintenanceDirectory(NSString *directory, NSError **error) {
  if (!SSCleanupMaintenanceSnapshot(error)) return NO;
  return SSPreparationOpenDirectoryMode(directory, NO, YES, error);
}
BOOL SSPreparationRetireRequest(NSDictionary *entry, NSError **error) {
    if (SSPreparationCloseUncertain) return Fail(error, SSPreparationUncertaintyCode());
    if (SSPreparationFD < 0 || SSPreparationLockFD < 0) return Fail(error, EBADF);
    if (SSPreparationReadOnly) return Fail(error, EROFS);
    if (!SSObservationDirectorySnapshot(SSPreparationFD, SSPreparationLockFD, SSPreparationLock,
        SSPreparationObservedDirectory, error)) return NO;
    NSDictionary *cleanup = SSCleanupReadOnlySnapshot(error);
    if (!cleanup || ![cleanup[@"recordCount"] isEqual:@0]) return Fail(error, EBUSY);
    if (![entry isKindOfClass:NSDictionary.class] || entry.count != 5 ||
        !SSRetirementPath(entry[@"source"]) || !SSRetirementPath(entry[@"target"]) ||
        !SSRetirementHash(entry[@"request"]) || !SSRetirementHash(entry[@"journal"]) || !SSRetirementHash(entry[@"operation"])) return Fail(error, EINVAL);
    NSDictionary *observed = SSObservationReadAt(SSPreparationFD, SSPreparationJournal, SSPreparationMaximumBytes, YES, NO, error);
    if (!observed) return NO;
    NSDictionary *journal = [NSPropertyListSerialization propertyListWithData:observed[@"data"] options:0 format:NULL error:error];
    if (![journal isKindOfClass:NSDictionary.class] || ![journal[@"schema"] isEqual:SSPreparationSchema] ||
        ![journal[@"record"] isEqual:SSPreparationRecord ?: @{}]) return Fail(error, ESTALE);
    NSArray *retired = SSRetirementRead(SSPreparationFD, error);
    if (!retired) return NO;
    if (!SSPreparationRecord) {
        return [retired containsObject:entry] ? YES : Fail(error, ESTALE);
    }
    if (![entry[@"journal"] isEqual:observed[@"snapshot"][@"sha256"]] ||
        ![entry[@"source"] isEqual:SSPreparationRecord[@"source"][@"path"]] ||
        ![entry[@"target"] isEqual:SSPreparationRecord[@"target"][@"path"]]) return Fail(error, ESTALE);
    if (!SSRetirementAppend(SSPreparationFD, entry, error)) return UncertainIO(error, error && *error ? (int)(*error).code : EIO);
    // The deny ledger is durable before the old journal can be advanced. No
    // candidate or old installation path is removed; the archive owns review.
    SSPreparationRecord = nil;
    BOOL saved = Save(error);
    if (!saved) return UncertainIO(error, error && *error ? (int)(*error).code : EIO);
    return YES;
}
static BOOL SSPreparationOpenOwner(NSString *label, NSError **error) {
    if (SSPreparationCloseUncertain) return Fail(error, SSPreparationUncertaintyCode());
    NSCharacterSet *invalid = [[NSCharacterSet characterSetWithCharactersInString:@"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.-"] invertedSet];
    if (!label.length || [label rangeOfCharacterFromSet:invalid].location != NSNotFound || [@[@".", @".."] containsObject:label]) return Fail(error, EINVAL);
    NSURL *support = [NSFileManager.defaultManager URLForDirectory:NSApplicationSupportDirectory inDomain:NSUserDomainMask appropriateForURL:nil create:YES error:error];
    if (!support) return NO;
    // Foundation may collapse /private/var back to the /var system symlink.
    // Resolve only the OS-selected support root, never our private descendants
    // or a journal-supplied path. Keep all subsequent opens no-follow.
    char canonical[PATH_MAX];
    if (!realpath(support.path.fileSystemRepresentation, canonical)) {
        int code = errno;
        NSLog(@"[shipit-directory] event=resolve-failed operation=realpath path=%@ uid=%u euid=%u errno=%d", support.path, getuid(), geteuid(), code);
        return Fail(error, code);
    }
    NSString *supportPath = @(canonical);
    NSLog(@"[shipit-directory] event=resolved label=%@ input=%@ canonical=%@ uid=%u euid=%u", label, support.path, supportPath, getuid(), geteuid());
    NSString *base = supportPath;
    int fd = OpenDirectory(base); if (fd < 0) return Fail(error, errno);
    if ((mkdirat(fd, label.UTF8String, S_IRWXU) != 0 && errno != EEXIST) || fsync(fd) != 0) { int code = errno; close(fd); return Fail(error, code); }
    close(fd);
    base = [base stringByAppendingPathComponent:label];
    fd = OpenDirectory(base); if (fd < 0) return Fail(error, errno);
    struct stat st;
    if (fstat(fd, &st) != 0) { int code = errno; close(fd); return Fail(error, code); }
    if (st.st_uid != geteuid() || (st.st_mode & (S_IWGRP | S_IWOTH))) { close(fd); return Fail(error, EPERM); }
    if ((mkdirat(fd, SSPreparationDirectory.UTF8String, S_IRWXU) != 0 && errno != EEXIST) || fsync(fd) != 0) { int code = errno; close(fd); return Fail(error, code); }
    close(fd);
    return SSPreparationOpenDirectory([base stringByAppendingPathComponent:SSPreparationDirectory], error);
}
BOOL SSPreparationOpen(NSString *label, NSError **error) {
    NSError *failure = nil;
    BOOL opened = SSPreparationOpenOwner(label, &failure);
    if (!opened) {
        NSLog(@"[shipit-directory] event=owner-open-failed owner=SSPreparation label=%@ uid=%u euid=%u error=%@", label, getuid(), geteuid(), failure);
        if (error) *error = failure;
    }
    return opened;
}
BOOL SSPreparationOpenForRequest(NSString *label, NSDictionary *binding, NSError **error) {
    SSPreparationEvent(binding, @"open-preparation-journal", nil, nil);
    BOOL opened = SSPreparationOpen(label, error);
    SSPreparationEvent(binding, @"open-preparation-journal", opened ? @"ok" : @"failed", !opened && error ? *error : nil);
    return opened;
}
static BOOL Overlaps(NSString *a, NSString *b) {
    return [a isEqual:b] || [a hasPrefix:[b stringByAppendingString:@"/"]] || [b hasPrefix:[a stringByAppendingString:@"/"]];
}
static BOOL RemoveChildren(int fd, dev_t device) {
    DIR *stream = fdopendir(dup(fd)); if (!stream) return NO;
    BOOL ok = YES; int code = 0;
    for (;;) {
        errno = 0; struct dirent *entry = readdir(stream);
        if (!entry) { if (errno) { ok = NO; code = errno; } break; }
        if (!strcmp(entry->d_name, ".") || !strcmp(entry->d_name, "..")) continue;
        struct stat before, opened;
        if (fstatat(fd, entry->d_name, &before, AT_SYMLINK_NOFOLLOW) != 0) { ok = NO; code = errno; break; }
        if (before.st_dev != device) { ok = NO; code = EXDEV; break; }
        if (S_ISDIR(before.st_mode)) {
            int child = openat(fd, entry->d_name, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
            ok = child >= 0 && fstat(child, &opened) == 0;
            code = errno;
            if (ok && ![Identity(before) isEqual:Identity(opened)]) { ok = NO; code = ESTALE; }
            if (ok && !RemoveChildren(child, device)) { ok = NO; code = errno; }
            if (child >= 0) close(child);
            if (!ok) break;
            if (fstatat(fd, entry->d_name, &opened, AT_SYMLINK_NOFOLLOW) != 0) { ok = NO; code = errno; break; }
            if (![Identity(before) isEqual:Identity(opened)]) { ok = NO; code = ESTALE; break; }
            if (unlinkat(fd, entry->d_name, AT_REMOVEDIR) != 0) { ok = NO; code = errno; break; }
        } else if (unlinkat(fd, entry->d_name, 0) != 0) { ok = NO; code = errno; break; }
    }
    closedir(stream); errno = code; return ok;
}
static BOOL DiscardDirectory(NSDictionary *source, NSDictionary *target, NSDictionary *copy, NSError **error) {
    if (SSPreparationCloseUncertain) return Fail(error, SSPreparationUncertaintyCode());
    NSDictionary *directory = copy[@"directory"];
    if (!directory) return YES;
    NSString *path = directory[@"path"];
    for (NSString *protectedPath in @[source[@"path"], target[@"path"], SSPreparationRecord[@"source"][@"path"], SSPreparationRecord[@"target"][@"path"]])
        if (Overlaps(path, protectedPath)) return Fail(error, EPERM);
    int parent = OpenDirectory(path.stringByDeletingLastPathComponent);
    if (parent < 0) return errno == ENOENT ? YES : Fail(error, errno);
    struct stat p, item;
    if (fstat(parent, &p) != 0) { int code = errno; close(parent); return Fail(error, code); }
    if (fstatat(parent, path.lastPathComponent.fileSystemRepresentation, &item, AT_SYMLINK_NOFOLLOW) != 0) { int code = errno; close(parent); return code == ENOENT ? YES : Fail(error, code); }
    if (![Identity(p) isEqual:directory[@"parent"]]) { close(parent); return Fail(error, ESTALE); }
    if (!S_ISDIR(item.st_mode) || item.st_uid != geteuid() || (item.st_mode & (S_IRWXG | S_IRWXO)) || ![Identity(item) isEqual:directory[@"item"]]) { close(parent); return Fail(error, ESTALE); }
    int child = openat(parent, path.lastPathComponent.fileSystemRepresentation, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
    struct stat opened; BOOL ok = child >= 0 && fstat(child, &opened) == 0; int code = errno;
    if (ok && ![Identity(opened) isEqual:directory[@"item"]]) { ok = NO; code = ESTALE; }
    // A ready candidate may have moved to the installed target. Never follow that move.
    if (ok && copy[@"candidate"]) {
        if (fstatat(child, [SSPreparationRecord[@"source"][@"path"] lastPathComponent].UTF8String, &item, AT_SYMLINK_NOFOLLOW) == 0) {
            if (![Identity(item) isEqual:copy[@"candidate"][@"item"]]) { ok = NO; code = ESTALE; }
        } else if (errno != ENOENT) { ok = NO; code = errno; }
    }
    if (ok && !RemoveChildren(child, opened.st_dev)) { ok = NO; code = errno; }
    if (child >= 0) close(child);
    if (ok && fstatat(parent, path.lastPathComponent.fileSystemRepresentation, &item, AT_SYMLINK_NOFOLLOW) != 0) { ok = NO; code = errno; }
    if (ok && ![Identity(item) isEqual:directory[@"item"]]) { ok = NO; code = ESTALE; }
    if (ok && (unlinkat(parent, path.lastPathComponent.fileSystemRepresentation, AT_REMOVEDIR) != 0 || fsync(parent) != 0)) { ok = NO; code = errno; }
    close(parent); return ok ? YES : Fail(error, code);
}
static BOOL Discard(NSDictionary *source, NSDictionary *target, NSError **error) {
  return DiscardDirectory(source, target, SSPreparationRecord, error);
}
static BOOL FailureTargetRestored(void) {
    if (SSPreparationCloseUncertain) return NO;
    NSDictionary *expected = SSPreparationRecord[@"target"], *failure = SSPreparationRecord[@"failure"];
    if (![Capture(expected[@"path"], YES) isEqual:expected]) return NO;
    if ([failure[@"target"][@"path"] isEqual:expected[@"path"]]) return YES;
    struct stat remaining;
    return lstat([failure[@"target"][@"path"] fileSystemRepresentation], &remaining) != 0 && errno == ENOENT;
}
typedef NS_ENUM(NSUInteger, SSPreparedCandidateState) {
    SSPreparedCandidateInvalid,
    SSPreparedCandidatePresent,
    SSPreparedCandidateMissingBundle,
    SSPreparedCandidateMissingDirectory,
    SSPreparedCandidateMissingParent,
};
static SSPreparedCandidateState PreparedCandidateState(NSDictionary *record) {
    if (SSPreparationCloseUncertain) return SSPreparedCandidateInvalid;
    NSDictionary *directory = record[@"directory"], *candidate = record[@"candidate"];
    NSString *path = directory[@"path"];
    int parent = OpenDirectory(path.stringByDeletingLastPathComponent);
    if (parent < 0) return errno == ENOENT ? SSPreparedCandidateMissingParent : SSPreparedCandidateInvalid;
    struct stat info;
    BOOL safe = fstat(parent, &info) == 0 && [Identity(info) isEqual:directory[@"parent"]];
    SSPreparedCandidateState state = SSPreparedCandidatePresent;
    if (safe && fstatat(parent, path.lastPathComponent.fileSystemRepresentation, &info, AT_SYMLINK_NOFOLLOW) != 0) {
        safe = errno == ENOENT;
        state = SSPreparedCandidateMissingDirectory;
    }
    if (safe && state == SSPreparedCandidatePresent) {
        safe = S_ISDIR(info.st_mode) && info.st_uid == geteuid() && !(info.st_mode & (S_IRWXG | S_IRWXO)) && [Identity(info) isEqual:directory[@"item"]];
        int child = safe ? openat(parent, path.lastPathComponent.fileSystemRepresentation, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC) : -1;
        safe = safe && child >= 0 && fstat(child, &info) == 0 && [Identity(info) isEqual:directory[@"item"]];
        if (safe && fstatat(child, [candidate[@"path"] lastPathComponent].fileSystemRepresentation, &info, AT_SYMLINK_NOFOLLOW) != 0) {
            safe = errno == ENOENT;
            state = SSPreparedCandidateMissingBundle;
        }
        if (safe && state == SSPreparedCandidatePresent) safe = S_ISDIR(info.st_mode) && [Identity(info) isEqual:candidate[@"item"]] && [Capture(candidate[@"path"], YES) isEqual:candidate];
        if (child >= 0 && close(child) != 0) { UncertainIO(NULL, errno); safe = NO; }
    }
    if (close(parent) != 0) { UncertainIO(NULL, errno); safe = NO; }
    return safe ? state : SSPreparedCandidateInvalid;
}
static BOOL PublishedCandidateMatches(NSDictionary *record) {
    return PreparedCandidateState(record) != SSPreparedCandidateInvalid;
}
static BOOL MissingCandidate(SSPreparedCandidateState state) {
    // Absence is evidence only inside the recorded parent. A missing parent may have moved with its copy.
    return state == SSPreparedCandidateMissingBundle || state == SSPreparedCandidateMissingDirectory;
}
static BOOL PublishedFailure(NSDictionary *record) {
    if (SSPreparationCloseUncertain || !record[@"terminalVersion"] ||
        !ValidTerminalRecord(record) || !record[@"failure"][@"publication"]) return NO;
    // Publication proves historical restoration. A signed later installation
    // may replace that bundle under the same parent.
    NSDictionary *expected = record[@"target"];
    NSDictionary *current = Capture(expected[@"path"], YES);
    NSString *renamed = record[@"failure"][@"target"][@"path"];
    if (![renamed isEqual:expected[@"path"]]) {
        struct stat remaining;
        if (lstat(renamed.fileSystemRepresentation, &remaining) == 0 || errno != ENOENT) return NO;
    }
    return current && [current[@"parent"] isEqual:expected[@"parent"]] && PublishedCandidateMatches(record);
}
static BOOL FailurePublished(void) {
    if (SSPreparationCloseUncertain || !ValidTerminalRecord(SSPreparationRecord)) return NO;
    if (SSPreparationRecord[@"terminalVersion"]) return PublishedFailure(SSPreparationRecord);
    return FailureTargetRestored() && SSReadinessFailedRequestBound([NSURL fileURLWithPath:SSPreparationRecord[@"source"][@"path"]],
        [NSURL fileURLWithPath:SSPreparationRecord[@"target"][@"path"]], SSPreparationRecord[@"binding"]);
}
static BOOL AbsentPath(NSString *path, NSError **error) {
  if (![path hasPrefix:@"/"] || [path rangeOfString:@"\0"].location != NSNotFound || [path.pathComponents containsObject:@".."] || [path.pathComponents containsObject:@"."]) return Fail(error, EINVAL);
  int parent = open("/", O_RDONLY | O_DIRECTORY | O_CLOEXEC);
  if (parent < 0) return Fail(error, errno);
  for (NSString *component in path.pathComponents) {
    if ([component isEqual:@"/"]) continue;
    int child = openat(parent, component.fileSystemRepresentation, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
    int code = errno;
    if (close(parent) != 0) {
      int closing = errno;
      if (child >= 0) close(child);
      return UncertainIO(error, closing);
    }
    if (child < 0) return code == ENOENT ? YES : Fail(error, code);
    parent = child;
  }
  if (close(parent) != 0) return UncertainIO(error, errno);
  return Fail(error, EEXIST);
}
static NSString *ArchiveName(NSData *data, NSString *prefix) {
  return [NSString stringWithFormat:@"%@%@%@", prefix, SSObservationDigest(data), SSPreparationArchiveSuffix];
}
static BOOL ArchiveMatches(NSData *data, NSString *prefix, NSError **error) {
  NSDictionary *record = SSObservationReadAt(SSPreparationFD, ArchiveName(data, prefix), (NSUInteger)SSPreparationMaximumBytes, YES, NO, error);
  return [record[@"data"] isEqual:data];
}
static BOOL ArchiveJournal(NSData *data, NSString *prefix, NSError **error) {
  NSString *name = ArchiveName(data, prefix);
  NSError *existingError = nil;
  NSDictionary *existing = SSObservationReadAt(SSPreparationFD, name, (NSUInteger)SSPreparationMaximumBytes, YES, NO, &existingError);
  if (existing) {
    if (![existing[@"data"] isEqual:data]) return Fail(error, ESTALE);
    return fsync(SSPreparationFD) == 0 ? YES : UncertainIO(error, errno);
  }
  if (errno != ENOENT) { if (error) *error = existingError; return NO; }
  NSString *next = [name stringByAppendingString:SSPreparationArchiveNext];
  struct stat staged;
  if (fstatat(SSPreparationFD, next.fileSystemRepresentation, &staged, AT_SYMLINK_NOFOLLOW) == 0) {
    if (!S_ISREG(staged.st_mode) || staged.st_uid != geteuid() || staged.st_nlink != 1 || (staged.st_mode & (S_IRWXG | S_IRWXO)) ||
        staged.st_size < 0 || staged.st_size > SSPreparationMaximumBytes) return Fail(error, EPERM);
    if (unlinkat(SSPreparationFD, next.fileSystemRepresentation, 0) != 0) return Fail(error, errno);
  } else if (errno != ENOENT) return Fail(error, errno);
  int descriptor = openat(SSPreparationFD, next.fileSystemRepresentation, O_CREAT | O_EXCL | O_NOFOLLOW | O_WRONLY | O_CLOEXEC, S_IRUSR | S_IWUSR);
  if (descriptor < 0) return Fail(error, errno);
  const uint8_t *bytes = data.bytes;
  NSUInteger left = data.length;
  int code = 0;
  while (left) {
    ssize_t count = write(descriptor, bytes, left);
    if (count < 0 && errno == EINTR) continue;
    if (count <= 0) { code = count < 0 ? errno : EIO; break; }
    bytes += count; left -= (NSUInteger)count;
  }
  if (!code && fsync(descriptor) != 0) { code = errno; UncertainIO(NULL, code); }
  if (close(descriptor) != 0) { code = errno; UncertainIO(NULL, code); }
  if (code) return Fail(error, code);
  if (renameatx_np(SSPreparationFD, next.fileSystemRepresentation, SSPreparationFD, name.fileSystemRepresentation, RENAME_EXCL) != 0) return Fail(error, errno);
  if (fsync(SSPreparationFD) != 0) return UncertainIO(error, errno);
  return YES;
}
static BOOL LegacyOrphanRecord(NSDictionary *record) {
  if (![record isKindOfClass:NSDictionary.class]) return NO;
  NSDictionary *failure = record[@"failure"];
  return record.count == SSPreparationLegacyFields && !record[@"terminalVersion"] && !record[@"ownership"] &&
      [record[@"state"] isEqual:SSPreparationReady] && StrictCapture(record[@"source"], YES) && StrictCapture(record[@"target"], YES) &&
      StrictCapture(record[@"candidate"], YES) && StrictCapture(record[@"directory"], NO) && SSBindingValid(record[@"binding"]) &&
      SSObservationInteger(record[@"attempts"]) && [record[@"attempts"] unsignedIntegerValue] > 0 && [record[@"attempts"] unsignedIntegerValue] <= SSPreparationAttempts &&
      [failure isKindOfClass:NSDictionary.class] && SSObservationInteger(failure[@"code"]) && [failure[@"code"] longLongValue] > 0 &&
      [failure[@"target"] isEqual:record[@"target"]] && (failure.count == 2 || (failure.count == 3 && SSObservationBoolean(failure[@"launched"]) && [failure[@"launched"] boolValue])) &&
      [[record[@"directory"][@"path"] lastPathComponent] hasPrefix:SSPreparationPrefix] &&
      [record[@"candidate"][@"path"] isEqual:[record[@"directory"][@"path"] stringByAppendingPathComponent:[record[@"source"][@"path"] lastPathComponent]]];
}
// A preparation may stop between persisting its failure and publishing the
// terminal receipt. Retire only the exact surviving installation when both
// old payloads are gone. The caller rechecks this under both journal locks.
static BOOL InterruptedOrphan(NSDictionary *record, NSError **error) {
  if (![record[@"terminalVersion"] isEqual:SSPreparationTerminalVersion] ||
      record[@"failure"][@"publication"] || ![record[@"persistent"] isKindOfClass:NSDictionary.class]) return NO;
  NSMutableDictionary *shape = [record mutableCopy];
  [shape removeObjectsForKeys:@[@"terminalVersion", @"persistent"]];
  if (!LegacyOrphanRecord(shape) || ![record[@"candidate"][@"parent"] isEqual:record[@"directory"][@"item"]] ||
      ![Capture(record[@"target"][@"path"], YES) isEqual:record[@"target"]] ||
      PreparedCandidateState(record) != SSPreparedCandidateMissingDirectory ||
      !AbsentPath(record[@"source"][@"path"], error)) return NO;
  NSDictionary *target = record[@"target"], *persistent = record[@"persistent"];
  if (![persistent[@"target"] isKindOfClass:NSDictionary.class]) return NO;
  NSString *parent = [record[@"directory"][@"path"] stringByDeletingLastPathComponent];
  if (![PersistentDirectory(parent, record[@"directory"][@"parent"], @"directory", @"parent", error)
      isEqual:persistent[@"parent"]]) return NO;
  for (NSString *part in @[@"parent", @"item", @"contents"]) {
    NSString *path = target[@"path"];
    if ([part isEqual:@"parent"]) path = path.stringByDeletingLastPathComponent;
    if ([part isEqual:@"contents"]) path = [path stringByAppendingPathComponent:@"Contents"];
    if (![PersistentDirectory(path, target[part], @"target", part, error) isEqual:persistent[@"target"][part]]) return NO;
  }
  return !SSPreparationCloseUncertain;
}
static BOOL OrphanRecord(NSDictionary *record, BOOL published, NSError **error) {
  if (![record isKindOfClass:NSDictionary.class]) return NO;
  if (![record[@"failure"] isKindOfClass:NSDictionary.class]) return NO;
  if (record[@"terminalVersion"] && !record[@"failure"][@"publication"]) return InterruptedOrphan(record, error);
  if (published && record[@"terminalVersion"]) {
    if (!PublishedFailure(record) || [record[@"failure"][@"code"] longLongValue] == 0) return NO;
    NSDictionary *source = record[@"source"];
    NSDictionary *current = Capture(source[@"path"], YES);
    return current ? [current isEqual:source] : AbsentPath(source[@"path"], error);
  }
  return LegacyOrphanRecord(record) &&
      AbsentPath(record[@"source"][@"path"], error) &&
      AbsentPath(record[@"directory"][@"path"], error);
}
static NSDictionary *OrphanRetirement(NSDictionary *record, NSData *bytes) {
  NSString *digest = SSObservationDigest(bytes);
  return @{@"operation":record[@"binding"][@"requestId"], @"request":digest, @"journal":digest,
    @"source":record[@"source"][@"path"], @"target":record[@"target"][@"path"]};
}
static NSDictionary *UnstartedRetirement(NSDictionary *binding, NSData *journal, NSData *state, NSString *source, NSString *target) {
  return @{@"operation":binding[@"requestId"], @"request":SSObservationDigest(state),
    @"journal":SSObservationDigest(journal), @"source":source, @"target":target};
}
static BOOL OrphanRetirementsFit(NSDictionary *historical, NSDictionary *pending, NSError **error) {
  NSArray *entries = SSRetirementRead(SSPreparationFD, error);
  if (!entries) return NO;
  NSUInteger additional = 0;
  for (NSDictionary *wanted in @[historical, pending]) {
    BOOL found = NO;
    for (NSDictionary *entry in entries) {
      if (![entry[@"operation"] isEqual:wanted[@"operation"]]) continue;
      if (![entry isEqual:wanted]) return Fail(error, ESTALE);
      found = YES;
      break;
    }
    if (!found) additional++;
  }
  return entries.count + additional <= SSRetirementEntries ? YES : Fail(error, ENOSPC);
}
static BOOL ReconcileOrphan(NSURL *source, NSURL *target, NSDictionary *binding, BOOL published,
    BOOL (^verify)(NSError **error), BOOL (^recheck)(NSError **error), NSError **error) {
  if (SSPreparationCloseUncertain) return Fail(error, SSPreparationUncertaintyCode());
  if (SSPreparationReadOnly || SSPreparationFD < 0 || SSPreparationLockFD < 0) return Fail(error, EBADF);
  NSDictionary *record = SSPreparationRecord;
  if (!OrphanRecord(record, published, error) ||
      !source.isFileURL || source.host.length || !target.isFileURL || target.host.length || !SSBindingValid(binding) || !verify ||
      [binding[@"requestId"] isEqual:record[@"binding"][@"requestId"]]) return Fail(error, ESTALE);
  NSDictionary *currentSource = Capture(source.path, YES), *currentTarget = Capture(target.path, YES);
  NSString *oldSource = record[@"source"][@"path"], *oldDirectory = record[@"directory"][@"path"];
  if (!currentSource || !currentTarget || ![currentTarget[@"path"] isEqual:record[@"target"][@"path"]] || [currentSource[@"path"] isEqual:oldSource] ||
      ![[oldSource stringByDeletingLastPathComponent].stringByDeletingLastPathComponent isEqual:[currentSource[@"path"] stringByDeletingLastPathComponent].stringByDeletingLastPathComponent] ||
      Overlaps(currentSource[@"path"], currentTarget[@"path"]) || Overlaps(oldSource, currentSource[@"path"]) ||
      Overlaps(oldSource, currentTarget[@"path"]) || Overlaps(oldDirectory, currentSource[@"path"]) ||
      Overlaps(oldDirectory, currentTarget[@"path"])) return Fail(error, ESTALE);
  NSDictionary *cleanup = SSCleanupIdleMaintenanceSnapshot(error);
  NSDictionary *qualified = SSObservationDirectorySnapshot(SSPreparationFD, SSPreparationLockFD, SSPreparationLock, SSPreparationObservedDirectory, error);
  NSDictionary *observed = SSObservationReadAt(SSPreparationFD, SSPreparationJournal, (NSUInteger)SSPreparationMaximumBytes, YES, NO, error);
  NSDictionary *journal = observed ? [NSPropertyListSerialization propertyListWithData:observed[@"data"] options:0 format:NULL error:error] : nil;
  if (!cleanup || !qualified || ![journal isKindOfClass:NSDictionary.class] || journal.count != 2 || ![journal[@"schema"] isEqual:SSPreparationSchema] || ![journal[@"record"] isEqual:record]) return Fail(error, ESTALE);
  if (!verify(error)) return Fail(error, EPERM);
  NSDictionary *fresh = SSObservationReadAt(SSPreparationFD, SSPreparationJournal, (NSUInteger)SSPreparationMaximumBytes, YES, NO, error);
  if (![currentSource isEqual:Capture(source.path, YES)] || ![currentTarget isEqual:Capture(target.path, YES)] ||
      ![cleanup isEqual:SSCleanupIdleMaintenanceSnapshot(error)] ||
      ![qualified isEqual:SSObservationDirectorySnapshot(SSPreparationFD, SSPreparationLockFD, SSPreparationLock, SSPreparationObservedDirectory, error)] ||
      ![fresh[@"snapshot"] isEqual:observed[@"snapshot"]]) return Fail(error, ESTALE);
  if (!OrphanRecord(record, published, error) || (recheck && !recheck(error)) ||
      !ArchiveJournal(observed[@"data"], SSPreparationSupersededPrefix, error)) return NO;
  if (!SSRetirementAppend(SSPreparationFD, OrphanRetirement(record, observed[@"data"]), error)) return UncertainIO(error, errno);
  SSPreparationRecord = nil;
  if (!Save(error)) { SSPreparationRecord = [record mutableCopy]; return NO; }
  NSLog(@"[shipit-preparation] event=orphan-superseded journal=%@", SSObservationDigest(observed[@"data"]));
  return YES;
}
BOOL SSPreparationReconcile(NSURL *source, NSURL *target, NSDictionary *binding, BOOL (^verify)(NSError **error), NSError **error) {
  return ReconcileOrphan(source, target, binding, NO, verify, nil, error);
}
static void RemoveUnpublishedDirectory(const char *name, struct stat created) {
  struct stat named;
  // The private parent and its lock remain held. Never recurse into an
  // unregistered directory or remove a different object at its former name.
  if (fstatat(SSPreparationFD, name, &named, AT_SYMLINK_NOFOLLOW) == 0 &&
      S_ISDIR(named.st_mode) && [Identity(named) isEqual:Identity(created)]) {
    if (unlinkat(SSPreparationFD, name, AT_REMOVEDIR) == 0) {
      if (fsync(SSPreparationFD) != 0) UncertainIO(NULL, errno);
    } else if (errno != ENOENT) {
      NSLog(@"[shipit-preparation] event=unpublished-directory-retained name=%s errno=%d", name, errno);
    }
  }
}
static NSDictionary *RegisterPreparationDirectory(NSDictionary *store, NSMutableDictionary *record, BOOL rebuild, NSError **error) {
  NSString *leaf = [SSPreparationPrefix stringByAppendingString:NSUUID.UUID.UUIDString];
  const char *name = leaf.fileSystemRepresentation;
  if (mkdirat(SSPreparationFD, name, S_IRWXU) != 0) { Fail(error, errno); return nil; }
  int child = openat(SSPreparationFD, name, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
  struct stat created;
  BOOL identified = child >= 0 && fstat(child, &created) == 0;
  int code = identified ? 0 : errno;
  if (!identified) {
    // An exhausted descriptor table can still identify the fresh leaf relative
    // to the locked store. If a pin exists, only trust that pin's own identity.
    identified = child < 0 ? fstatat(SSPreparationFD, name, &created, AT_SYMLINK_NOFOLLOW) == 0 : fstat(child, &created) == 0;
  }
  if (identified && (!S_ISDIR(created.st_mode) || created.st_uid != geteuid() || (created.st_mode & (S_IRWXG | S_IRWXO)))) {
    identified = NO;
    if (!code) code = ESTALE;
  }
  NSDictionary *directory = nil;
  if (!code) {
    directory = Capture([SSPreparationObservedDirectory stringByAppendingPathComponent:leaf], NO);
    if (!directory) code = errno ?: EIO;
    else if (![directory[@"parent"] isEqual:store[@"directory"]] || ![directory[@"item"] isEqual:Identity(created)]) code = ESTALE;
  }
  BOOL published = NO, saved = NO;
  if (code) {
    Fail(error, code);
  } else {
    if (rebuild) record[@"rebuild"] = @{@"directory":directory};
    else record[@"directory"] = directory;
    saved = SaveRecord(record, &published, error);
  }
  int original = errno;
  if (published) SSPreparationRecord = record;
  else if (identified) RemoveUnpublishedDirectory(name, created);
  else NSLog(@"[shipit-preparation] event=unpublished-directory-unidentified name=%s errno=%d", name, code);
  if (child >= 0 && close(child) != 0) {
    UncertainIO(saved ? error : NULL, errno);
    if (saved) return nil;
  }
  errno = original;
  return saved ? directory : nil;
}
static NSDictionary *CopyCandidate(NSDictionary *source, NSDictionary *target, NSDictionary *directory,
    NSURL *sourceURL, NSURL *targetURL, NSError **error) {
    NSString *candidatePath = [directory[@"path"] stringByAppendingPathComponent:[source[@"path"] lastPathComponent]];
    NSURL *candidateURL = [NSURL fileURLWithPath:candidatePath isDirectory:YES];
    NSTimeInterval start = NSProcessInfo.processInfo.systemUptime;
    unsigned long long identifier = mach_absolute_time();
    @try { NSLog(@"[shipit-timing] schema=1 id=%llu stage=copy-candidate event=start", identifier); } @catch (__unused NSException *exception) {}
    BOOL copied = [NSFileManager.defaultManager copyItemAtURL:[NSURL fileURLWithPath:source[@"path"]] toURL:candidateURL error:error];
    @try { NSLog(@"[shipit-timing] schema=1 id=%llu stage=copy-candidate event=end result=%@ elapsedMs=%.3f errorCode=%ld", identifier, copied ? @"success" : @"error", (NSProcessInfo.processInfo.systemUptime - start) * SSPreparationMilliseconds, (long)(copied ? 0 : (error ? (*error).code : EIO))); } @catch (__unused NSException *exception) {}
    if (!copied) return nil;
    NSDictionary *candidate = Capture(candidatePath, YES);
    if (!candidate) { Fail(error, errno); return nil; }
    if (![source isEqual:Capture(sourceURL.path, YES)] || ![target isEqual:Capture(targetURL.path, YES)] || ![directory isEqual:Capture(directory[@"path"], NO)]) { Fail(error, ESTALE); return nil; }
    // Persist candidate directory entries before acknowledging readiness. Signature
    // validation remains authoritative if storage loses copied content on recovery.
    for (NSString *path in @[candidatePath, directory[@"path"]]) {
        int fd = OpenDirectory(path);
        if (fd < 0) { Fail(error, errno); return nil; }
        BOOL synced = fsync(fd) == 0; int code = errno; close(fd);
        if (!synced) { Fail(error, code); return nil; }
    }
    return candidate;
}
static NSDictionary *RebuildJournal(NSError **error) {
  NSDictionary *entry = SSObservationReadAt(SSPreparationFD, SSPreparationJournal, (NSUInteger)SSPreparationMaximumBytes, YES, NO, error);
  if (!entry) return nil;
  id journal = [NSPropertyListSerialization propertyListWithData:entry[@"data"] options:0 format:NULL error:error];
  if (![journal isEqual:@{@"schema":SSPreparationSchema, @"record":SSPreparationRecord}]) { Fail(error, ESTALE); return nil; }
  return entry[@"snapshot"];
}
static BOOL DiscardRebuildDirectory(NSDictionary *source, NSDictionary *target, BOOL keepCommittedCandidate, NSError **error) {
  NSDictionary *rebuild = SSPreparationRecord[@"rebuild"];
  if (!rebuild.count) return YES;
  NSDictionary *store = SSObservationDirectorySnapshot(SSPreparationFD, SSPreparationLockFD, SSPreparationLock, SSPreparationObservedDirectory, error);
  if (!store) return NO;
  NSDictionary *directory = rebuild[@"directory"];
  if (![directory[@"parent"] isEqual:store[@"directory"]] ||
      ![[directory[@"path"] stringByDeletingLastPathComponent] isEqual:SSPreparationObservedDirectory]) return Fail(error, ESTALE);
  NSError *cleanupError = nil;
  if (!DiscardDirectory(source, target, rebuild, &cleanupError)) {
    if (!keepCommittedCandidate || !rebuild[@"candidate"]) {
      if (error) *error = cleanupError;
      return NO;
    }
    // Keep the old capture for another cleanup attempt. A durable switch is
    // required to use the replacement; full verification still follows.
    if (SSPreparationCloseUncertain) return Fail(error, SSPreparationUncertaintyCode());
    if (![store isEqual:SSObservationDirectorySnapshot(SSPreparationFD, SSPreparationLockFD, SSPreparationLock, SSPreparationObservedDirectory, NULL)])
      return Fail(error, ESTALE);
    if (!RebuildJournal(error)) return NO;
    NSLog(@"[shipit-preparation] event=superseded-directory-retained name=%@ errno=%ld",
          [directory[@"path"] lastPathComponent], (long)cleanupError.code);
    return YES;
  }
  SSPreparationRecord[@"rebuild"] = @{};
  if (Save(error)) return YES;
  NSLog(@"[shipit-preparation] event=rebuild-cleanup-journal-failed name=%@ errno=%d", [directory[@"path"] lastPathComponent], errno);
  SSPreparationRecord[@"rebuild"] = rebuild;
  return NO;
}
static NSURL *PrepareCandidate(NSURL *sourceURL, NSURL *targetURL, NSDictionary *binding, NSError **error,
    void (^step)(NSString *)) {
    if (SSPreparationCloseUncertain) { Fail(error, SSPreparationUncertaintyCode()); return nil; }
    if (SSPreparationReadOnly) { Fail(error, EROFS); return nil; }
    if (SSPreparationFD < 0) { Fail(error, EBADF); return nil; }
    if (!sourceURL.isFileURL || !targetURL.isFileURL) { Fail(error, EINVAL); return nil; }
    if (SSPreparationRecord[@"ownership"]) { Fail(error, ECANCELED); return nil; }
    NSDictionary *source = Capture(sourceURL.path, YES);
    if (!source) { Fail(error, errno); return nil; }
    if (!SSRetirementAllows(SSPreparationFD, [NSURL fileURLWithPath:source[@"path"]], error)) return nil;
    NSDictionary *target = Capture(targetURL.path, YES);
    if (!target) { Fail(error, errno); return nil; }
    NSError *ackError = nil;
    if (SSReadinessRead(sourceURL, targetURL, &ackError) == SSReadinessFailed) { if (error) *error = ackError; return nil; }
    if (Overlaps(source[@"path"], target[@"path"]) || Overlaps(SSPreparationObservedDirectory, source[@"path"]) ||
        Overlaps(SSPreparationObservedDirectory, target[@"path"])) { Fail(error, EINVAL); return nil; }
    if (binding && !SSBindingValid(binding)) { Fail(error, EINVAL); return nil; }
    if ([source[@"path"] isEqual:SSPreparationRecord[@"source"][@"path"]] && ![(binding ?: @{}) isEqual:(SSPreparationRecord[@"binding"] ?: @{})]) { Fail(error, ESTALE); return nil; }
    BOOL same = [source isEqual:SSPreparationRecord[@"source"]] && [target isEqual:SSPreparationRecord[@"target"]];
    if (SSPreparationRecord[@"failure"] && ([source[@"path"] isEqual:SSPreparationRecord[@"source"][@"path"]] || !FailurePublished())) { Fail(error, ECANCELED); return nil; }
    if (SSPreparationRecord && !same && [source[@"path"] isEqual:SSPreparationRecord[@"source"][@"path"]]) { Fail(error, ESTALE); return nil; }
    NSDictionary *store = SSObservationDirectorySnapshot(SSPreparationFD, SSPreparationLockFD, SSPreparationLock, SSPreparationObservedDirectory, error);
    if (!store) return nil;
    NSString *candidatePath = [SSPreparationRecord[@"directory"][@"path"] stringByAppendingPathComponent:[SSPreparationRecord[@"source"][@"path"] lastPathComponent]];
    NSUInteger attempt = same ? [SSPreparationRecord[@"attempts"] unsignedIntegerValue] + 1 : 1;
    if (same && [SSPreparationRecord[@"state"] isEqual:SSPreparationReady]) {
        BOOL legacy = ![SSPreparationRecord[@"directory"][@"parent"] isEqual:store[@"directory"]];
        NSDictionary *directory = Capture(SSPreparationRecord[@"directory"][@"path"], NO);
        if (directory && ![directory isEqual:SSPreparationRecord[@"directory"]]) { Fail(error, ESTALE); return nil; }
        if (!directory && errno != ENOENT) { Fail(error, errno); return nil; }
        if (directory) {
            int fd = OpenDirectory(directory[@"path"]); struct stat st;
            if (fd < 0) { Fail(error, errno); return nil; }
            if (fstat(fd, &st) != 0) { int code = errno; close(fd); Fail(error, code); return nil; }
            close(fd);
            if (st.st_uid != geteuid() || (st.st_mode & (S_IRWXG | S_IRWXO))) { Fail(error, EPERM); return nil; }
        }
        NSDictionary *candidate = directory ? Capture(candidatePath, YES) : nil;
        if ([candidate isEqual:SSPreparationRecord[@"candidate"]]) {
            if (!legacy) {
                if (!DiscardRebuildDirectory(source, target, YES, error)) return nil;
                NSLog(@"[shipit-preparation] event=reused attempt=%lu", (unsigned long)[SSPreparationRecord[@"attempts"] unsignedIntegerValue]);
                return [NSURL fileURLWithPath:candidatePath isDirectory:YES];
            }
        } else if (candidate || errno != ENOENT) { Fail(error, candidate ? ESTALE : errno); return nil; }
        if (legacy) {
            // A legacy ready copy in the OS temporary directory can lose sealed
            // members overnight. Relocate this completed attempt once. A failed
            // copy leaves a durable copying record and pays the usual next attempt.
            attempt = [SSPreparationRecord[@"attempts"] unsignedIntegerValue];
        }
    }
    if ((same && SSPreparationRecord[@"rebuild"]) || attempt > SSPreparationAttempts) { Fail(error, ELOOP); return nil; }
    step(@"retire-previous-candidate");
    if (!DiscardRebuildDirectory(source, target, NO, error) || !Discard(source, target, error)) return nil;
    // Persist the owned destination and charge this preparation attempt before copying.
    NSMutableDictionary *record = [@{@"source":source, @"target":target, @"state":SSPreparationCopying, @"attempts":@(attempt), @"terminalVersion":SSPreparationTerminalVersion} mutableCopy];
    if (binding) record[@"binding"] = binding;
    step(@"register-preparation-directory");
    NSDictionary *directory = RegisterPreparationDirectory(store, record, NO, error);
    if (!directory) return nil;
    // Persistent proof covers the registered parent and the original bundles.
    // A hard identity error must not leave a fully copied application behind.
    NSDictionary *persistent = nil;
    if (binding) {
        step(@"verify-preparation-identity");
        NSError *identityError = nil;
        persistent = PersistentPreparation(SSPreparationRecord, &identityError);
        if (identityError) { Fail(error, (int)identityError.code); return nil; }
    }
    step(@"copy-and-sync-candidate");
    NSDictionary *candidate = CopyCandidate(source, target, directory, sourceURL, targetURL, error);
    if (!candidate) return nil;
    step(@"save-ready-journal");
    SSPreparationRecord[@"persistent"] = persistent;
    // The normal installer still validates the candidate signature after termination.
    SSPreparationRecord[@"candidate"] = candidate;
    SSPreparationRecord[@"state"] = SSPreparationReady;
    if (!Save(error)) {
        SSPreparationRecord[@"state"] = SSPreparationCopying;
        [SSPreparationRecord removeObjectsForKeys:@[@"candidate", @"persistent"]];
        return nil;
    }
    NSLog(@"[shipit-preparation] event=ready attempt=%lu", (unsigned long)attempt);
    return [NSURL fileURLWithPath:candidate[@"path"] isDirectory:YES];
}
NSURL *SSPreparationCopy(NSURL *sourceURL, NSURL *targetURL, NSDictionary *binding, NSError **error) {
    __block NSString *current = @"inspect-previous-preparation";
    SSPreparationEvent(binding, current, nil, nil);
    NSURL *candidate = PrepareCandidate(sourceURL, targetURL, binding, error, ^(NSString *next) {
        SSPreparationEvent(binding, current, @"ok", nil);
        current = next;
        SSPreparationEvent(binding, current, nil, nil);
    });
    SSPreparationEvent(binding, current, candidate ? @"ok" : @"failed", !candidate && error ? *error : nil);
    return candidate;
}
static BOOL ValidatePreparation(NSURL *sourceURL, NSURL *targetURL, NSDictionary *binding, NSError **error) {
    if (SSPreparationCloseUncertain) return Fail(error, SSPreparationUncertaintyCode());
    if (SSPreparationFD < 0) return Fail(error, EBADF);
    if (SSPreparationRecord[@"failure"]) return Fail(error, ECANCELED);
    if (![(binding ?: @{}) isEqual:(SSPreparationRecord[@"binding"] ?: @{})]) return Fail(error, ESTALE);
    if (!sourceURL.isFileURL || !targetURL.isFileURL) return Fail(error, EINVAL);
    if (![SSPreparationRecord[@"state"] isEqual:SSPreparationReady]) return Fail(error, ESTALE);
    for (NSString *key in @[@"source", @"target", @"directory"]) {
        NSDictionary *expected = SSPreparationRecord[key];
        NSURL *url = [key isEqual:@"source"] ? sourceURL : [key isEqual:@"target"] ? targetURL : [NSURL fileURLWithPath:expected[@"path"]];
        NSDictionary *current = Capture(url.path, ![key isEqual:@"directory"]);
        if (!current || ![current isEqual:expected]) return Fail(error, ESTALE);
    }
    int directory = OpenDirectory(SSPreparationRecord[@"directory"][@"path"]);
    if (directory < 0) return Fail(error, errno);
    struct stat info;
    BOOL inspected = fstat(directory, &info) == 0;
    int code = errno; close(directory);
    if (!inspected) return Fail(error, code);
    return info.st_uid == geteuid() && !(info.st_mode & (S_IRWXG | S_IRWXO)) ? YES : Fail(error, EPERM);
}
BOOL SSPreparationValidate(NSURL *sourceURL, NSURL *targetURL, NSDictionary *binding, NSURL *candidateURL, NSError **error) {
    if (SSPreparationCloseUncertain) return Fail(error, SSPreparationUncertaintyCode());
    if (!candidateURL.isFileURL) return Fail(error, EINVAL);
    if (!ValidatePreparation(sourceURL, targetURL, binding, error)) return NO;
    NSDictionary *expected = SSPreparationRecord[@"candidate"], *current = Capture(candidateURL.path, YES);
    if ([current isEqual:expected]) return YES;
    NSLog(@"[shipit-preparation] event=validation-failed subject=candidate ownership-transition=%@",
        CandidateOwnershipMatches(expected, current) ? @"yes" : @"no");
    return Fail(error, ESTALE);
}
NSString *const SSPreparationWitnessDirectory = @"/private/var/db/scholarseed-shipit";
// Only a concrete path or identity change can invalidate a user's preparation.
static SSPreparationProof WitnessLookupFailure(int code) {
    switch (code) {
        case ENOENT: case ENOTDIR: case ELOOP: case ESTALE: case EINVAL:
            return SSPreparationProofInvalid;
        default: return SSPreparationProofUnavailable;
    }
}
static BOOL WatchObservationUnavailable(NSError *error) {
    if (SSPreparationCloseUncertain) return YES;
    if (![error.domain isEqual:NSPOSIXErrorDomain]) return NO;
    switch (error.code) {
        case EINTR: case EAGAIN: case EBUSY: case EIO: case EMFILE: case ENFILE: case ETIMEDOUT:
            return YES;
        default: return NO;
    }
}
static NSDictionary *WatchRequestState(NSURL *source, NSURL *target, NSDictionary *binding, BOOL *cleanupIdle, NSError **error);
static dispatch_block_t PublishWitness(NSURL *source, NSURL *target, NSDictionary *binding, NSURL *candidate,
    NSString *socketDirectory, NSDictionary *original, BOOL *cleanupIdle, BOOL *observationUnavailable, NSError **error) {
    if (!original) { Fail(error, ESTALE); return nil; }
    if (!SSBindingValid(binding)) { Fail(error, EINVAL); return nil; }
    if (!SSPreparationValidate(source, target, binding, candidate, error)) return nil;
    NSDictionary *record = [SSPreparationRecord copy];
    NSMutableDictionary *src = [record[@"source"] mutableCopy], *dst = [record[@"target"] mutableCopy];
    [src removeObjectForKey:@"contents"]; [dst removeObjectForKey:@"contents"];
    NSDictionary *captures = [record dictionaryWithValuesForKeys:@[@"source", @"target", @"directory", @"candidate"]];
    NSData *bytes = [NSJSONSerialization dataWithJSONObject:captures options:NSJSONWritingSortedKeys error:error];
    if (!bytes) return nil;
    NSString *preparation = SSObservationDigest(bytes);
    NSDictionary *scope = @{@"binding":binding, @"source":src, @"target":dst, @"preparation":preparation};
    dispatch_block_t stop = SSWitnessServe(socketDirectory, scope, [src[@"parent"][@"uid"] unsignedIntValue], ^SSPreparationProof{
        for (NSString *key in captures) {
            NSDictionary *expected = captures[key];
            NSDictionary *actual = Capture(expected[@"path"], ![key isEqual:@"directory"]);
            if (!actual) return WitnessLookupFailure(errno);
            if (![expected isEqual:actual]) return SSPreparationProofInvalid;
        }
        int directory = OpenDirectory(record[@"directory"][@"path"]);
        if (directory < 0) return WitnessLookupFailure(errno);
        struct stat info;
        SSPreparationProof proof = SSPreparationProofUnavailable;
        if (fstat(directory, &info) == 0) {
            BOOL private = [Identity(info) isEqual:record[@"directory"][@"item"]] &&
                info.st_uid == geteuid() && !(info.st_mode & (S_IRWXG | S_IRWXO));
            proof = private ? SSPreparationProofReady : SSPreparationProofInvalid;
        }
        return close(directory) == 0 ? proof : SSPreparationProofUnavailable;
    }, error);
    if (stop) {
        BOOL stillIdle = NO;
        NSError *observationError = nil;
        NSDictionary *observed = WatchRequestState(source, target, binding, &stillIdle, &observationError);
        if (![original isEqual:observed]) {
            stop();
            *observationUnavailable = !observed && WatchObservationUnavailable(observationError);
            if (*observationUnavailable && error) *error = observationError;
            else Fail(error, ESTALE);
            return nil;
        }
        if (!stillIdle) *cleanupIdle = NO;
    }
    if (stop && !SSReadinessPublishWitness(source, target, binding, preparation, error)) { stop(); return nil; }
    return stop;
}
// The public request belongs to the publishing user even when launchd runs ShipIt as root.
// Bind the denial to the original inode as well as its bytes so a copied request cannot reuse it.
static NSDictionary *WatchRequestState(NSURL *source, NSURL *target, NSDictionary *binding, BOOL *cleanupIdle, NSError **error) {
    NSDictionary *src = SSPreparationRecord[@"source"];
    NSDictionary *dst = SSPreparationRecord[@"target"];
    if (!source.isFileURL || !target.isFileURL || !src || !dst ||
        ![binding isEqual:SSPreparationRecord[@"binding"]] || SSPreparationRecord[@"ownership"] ||
        [SSPreparationRecord[@"rebuild"] count] || SSCleanupKnownRequest(source) || !SSCleanupAllowsPreparation(cleanupIdle)) {
        Fail(error, ESTALE); return nil;
    }
    for (NSArray *pair in @[@[source.path, src], @[target.path, dst]]) {
        NSDictionary *observed = Capture(pair[0], YES);
        int lookupCode = observed ? ESTALE : errno ?: EIO;
        if (![observed isEqual:pair[1]]) {
            Fail(error, lookupCode); return nil;
        }
    }
    NSString *slot = [src[@"path"] stringByDeletingLastPathComponent].stringByDeletingLastPathComponent;
    int parent = OpenDirectory(slot);
    if (parent < 0) { Fail(error, errno ?: EIO); return nil; }
    uid_t publisher = [src[@"parent"][@"uid"] unsignedIntValue];
    struct stat directory;
    NSDictionary *state = nil;
    int code = 0;
    if (fstat(parent, &directory) != 0) code = errno;
    else if (directory.st_uid != publisher || (directory.st_mode & (S_IWGRP | S_IWOTH))) code = ESTALE;
    else {
        NSError *readError = nil;
        state = SSObservationReadOwnedAt(parent, @"ShipItState.plist", SSSuccessionStateBytes, NO, publisher, NO, &readError);
        if (!state) code = (int)readError.code ?: EIO;
    }
    if (close(parent) != 0) { UncertainIO(error, errno); return nil; }
    if (!state) { Fail(error, code ?: EIO); return nil; }
    id request = [NSJSONSerialization JSONObjectWithData:state[@"data"] options:0 error:NULL];
    if (![request isKindOfClass:NSDictionary.class] || [request count] != SSSuccessionRequestFields ||
        !SSSuccessionLabelMatches(request[@"bundleIdentifier"], slot.lastPathComponent) ||
        ![binding isEqual:request[@"binding"]] || !SSObservationBoolean(request[@"useUpdateBundleName"]) ||
        !SSObservationBoolean(request[@"installationAuthorized"]) || [request[@"installationAuthorized"] boolValue] ||
        !SSObservationBoolean(request[@"launchAfterInstallation"]) || [request[@"launchAfterInstallation"] boolValue] ||
        !SSSuccessionRollbackAbsent(slot.lastPathComponent, SSSuccessionRollbackKey, NULL)) { Fail(error, ESTALE); return nil; }
    for (NSArray *pair in @[@[@"updateBundleURL", src], @[@"targetBundleURL", dst]]) {
        if (![request[pair[0]] isKindOfClass:NSString.class]) { Fail(error, ESTALE); return nil; }
        NSURL *url = [NSURL URLWithString:request[pair[0]]];
        if (!url.isFileURL || url.host.length || url.query || url.fragment) { Fail(error, ESTALE); return nil; }
        NSDictionary *observed = Capture(url.path, YES);
        int lookupCode = observed ? ESTALE : errno ?: EIO;
        if (![observed isEqual:pair[1]]) {
            Fail(error, lookupCode); return nil;
        }
    }
    NSDictionary *snapshot = state[@"snapshot"], *identity = snapshot[@"identity"];
    NSArray *ctime = snapshot[@"ctime"];
    return @{@"sha256":snapshot[@"sha256"], @"device":[identity[@"dev"] stringValue], @"inode":[identity[@"ino"] stringValue],
        @"uid":identity[@"uid"], @"changed":[NSString stringWithFormat:@"%@%09u", ctime[0], [ctime[1] unsignedIntValue]], @"parent":Identity(directory)};
}
static NSDictionary *WatchFailureState(NSURL *source, NSURL *target, NSDictionary *binding) {
    BOOL cleanupIdle = NO;
    NSDictionary *state = WatchRequestState(source, target, binding, &cleanupIdle, NULL);
    return cleanupIdle ? state : nil;
}
static BOOL RecordFailure(NSURL *source, NSURL *target, NSDictionary *binding, NSInteger code, NSDictionary *ownerState, NSError **error);
dispatch_block_t SSPreparationWatch(NSURL *source, NSURL *target, NSDictionary *binding, NSURL *candidate, NSString *socketDirectory, NSError **error) {
    SSPreparationWitnessState = nil;
    if (SSPreparationCloseUncertain) { Fail(error, SSPreparationUncertaintyCode()); return nil; }
    NSError *failure = nil;
    BOOL cleanupIdle = NO;
    NSDictionary *original = WatchRequestState(source, target, binding, &cleanupIdle, &failure);
    if (!original && WatchObservationUnavailable(failure)) {
        if (error) *error = failure;
        return nil;
    }
    BOOL observationUnavailable = NO;
    dispatch_block_t stop = PublishWitness(source, target, binding, candidate, socketDirectory, original, &cleanupIdle, &observationUnavailable, &failure);
    // Only an idle cleanup journal can qualify the original observation for a later denial.
    NSDictionary *failureState = cleanupIdle ? original : nil;
    if (stop) { SSPreparationWitnessState = failureState; return stop; }
    if (observationUnavailable) {
        if (error) *error = failure;
        return nil;
    }
    // Squirrel waits for a bound result. Persist failure before notification so an
    // interruption can finish publishing it through ordinary ShipIt recovery.
    NSInteger code = [failure.domain isEqual:NSPOSIXErrorDomain] && failure.code > 0 && failure.code <= INT_MAX
        ? failure.code : EIO;
    NSError *terminalError = nil;
    NSDictionary *state = code != ECANCELED && [failureState isEqual:WatchFailureState(source, target, binding)] ? failureState : nil;
    if (!RecordFailure(source, target, binding, code, state, &terminalError) ||
        !SSPreparationFinishFailure(source, target, binding, NO, nil, nil, &terminalError)) {
        NSError *publicationError = nil;
        if (!SSReadinessPublishBound(source, target, binding, NO, code, &publicationError))
            NSLog(@"[shipit-preparation] event=witness-failure-publication-failed error=%@ journal=%@", publicationError, terminalError);
    }
    if (error) *error = failure ?: [NSError errorWithDomain:NSPOSIXErrorDomain code:code userInfo:nil];
    return nil;
}
SSPreparationProof SSPreparationPrivilegedProof(NSDictionary *scope) {
    return SSWitnessQuery(SSPreparationWitnessDirectory, scope, 0);
}
BOOL SSPreparationFileSecurityMatches(CFFileSecurityRef security) {
    uid_t owner;
    gid_t group;
    mode_t mode;
    return security && CFFileSecurityGetOwner(security, &owner) && owner == getuid() &&
        CFFileSecurityGetGroup(security, &group) && group == getgid() &&
        CFFileSecurityGetMode(security, &mode) && !(mode & (S_IWGRP | S_IWOTH));
}
BOOL SSPreparationBeginOwnership(NSURL *source, NSURL *target, NSDictionary *binding, NSURL *candidate, NSError **error) {
    if (SSPreparationCloseUncertain) return Fail(error, SSPreparationUncertaintyCode());
    if (SSPreparationReadOnly) return Fail(error, EROFS);
    if (!SSPreparationValidate(source, target, binding, candidate, error)) return NO;
    if (SSPreparationRecord[@"ownership"]) return Fail(error, ECANCELED);
    SSPreparationRecord[@"ownership"] = @YES;
    if (Save(error)) { SSPreparationOwnershipRecord = SSPreparationRecord; return YES; }
    [SSPreparationRecord removeObjectForKey:@"ownership"];
    return NO;
}
NSURL *SSPreparationRebuildCandidate(NSURL *sourceURL, NSURL *targetURL, NSDictionary *binding, NSURL *candidateURL, NSError **error) {
  if (SSPreparationCloseUncertain) { Fail(error, SSPreparationUncertaintyCode()); return nil; }
  if (SSPreparationReadOnly) { Fail(error, EROFS); return nil; }
  if (SSPreparationFD < 0) { Fail(error, EBADF); return nil; }
  if (!candidateURL.isFileURL || !SSBindingValid(binding)) { Fail(error, EINVAL); return nil; }
  if (!ValidatePreparation(sourceURL, targetURL, binding, error)) return nil;
  if (SSPreparationRecord[@"rebuild"]) { Fail(error, ELOOP); return nil; }
  if (SSPreparationOwnershipRecord != SSPreparationRecord || !SSPreparationRecord[@"ownership"]) { Fail(error, EPERM); return nil; }
  NSDictionary *oldCandidate = Capture(candidateURL.path, YES);
  if (!CandidateOwnershipMatches(SSPreparationRecord[@"candidate"], oldCandidate)) { Fail(error, ESTALE); return nil; }
  NSDictionary *store = SSObservationDirectorySnapshot(SSPreparationFD, SSPreparationLockFD, SSPreparationLock, SSPreparationObservedDirectory, error);
  if (!store || !RebuildJournal(error)) return nil;
  NSDictionary *source = SSPreparationRecord[@"source"], *target = SSPreparationRecord[@"target"], *oldDirectory = SSPreparationRecord[@"directory"];
  if (![oldDirectory[@"parent"] isEqual:store[@"directory"]] ||
      ![oldDirectory[@"path"] isEqual:[SSPreparationObservedDirectory stringByAppendingPathComponent:[oldDirectory[@"path"] lastPathComponent]]] ||
      Overlaps(source[@"path"], target[@"path"]) || Overlaps(SSPreparationObservedDirectory, source[@"path"]) ||
      Overlaps(SSPreparationObservedDirectory, target[@"path"]) ||
      SSReadinessReadBound(sourceURL, targetURL, binding, NULL) == SSReadinessFailed) { Fail(error, ESTALE); return nil; }

  // Charge the extra copy before it starts. Keep the old ready bundle and its
  // ownership intent available for terminal restoration if copying is interrupted.
  NSDictionary *directory = RegisterPreparationDirectory(store, [SSPreparationRecord mutableCopy], YES, error);
  if (!directory) return nil;
  NSDictionary *journal = RebuildJournal(error);
  if (!journal) return nil;
  NSDictionary *candidate = CopyCandidate(source, target, directory, sourceURL, targetURL, error);
  if (!candidate) return nil;
  if (![store isEqual:SSObservationDirectorySnapshot(SSPreparationFD, SSPreparationLockFD, SSPreparationLock, SSPreparationObservedDirectory, error)] ||
      ![journal isEqual:RebuildJournal(error)] || !ValidatePreparation(sourceURL, targetURL, binding, error) ||
      ![oldCandidate isEqual:Capture(candidateURL.path, YES)] || SSReadinessReadBound(sourceURL, targetURL, binding, NULL) == SSReadinessFailed) {
    Fail(error, ESTALE); return nil;
  }

  // Switch the complete copy and the directory to discard in one journal write.
  // An interruption on either side leaves exactly one authoritative candidate.
  NSMutableDictionary *before = SSPreparationRecord;
  SSPreparationRecord = [before mutableCopy];
  SSPreparationRecord[@"candidate"] = candidate;
  SSPreparationRecord[@"directory"] = directory;
  SSPreparationRecord[@"rebuild"] = @{@"directory":oldDirectory, @"candidate":oldCandidate};
  [SSPreparationRecord removeObjectForKey:@"ownership"];
  if (!Save(error)) { SSPreparationRecord = before; return nil; }
  if (!DiscardRebuildDirectory(source, target, YES, error)) return nil;
  NSLog(@"[shipit-preparation] event=candidate-rebuilt");
  return [NSURL fileURLWithPath:candidate[@"path"] isDirectory:YES];
}
BOOL SSPreparationAcceptOwnership(NSURL *sourceURL, NSURL *targetURL, NSDictionary *binding, NSURL *candidateURL, NSError **error) {
    if (SSPreparationCloseUncertain) return Fail(error, SSPreparationUncertaintyCode());
    if (SSPreparationReadOnly) return Fail(error, EROFS);
    if (!candidateURL.isFileURL) return Fail(error, EINVAL);
    if (!ValidatePreparation(sourceURL, targetURL, binding, error)) return NO;
    // An unfinished rebuild needs its ownership intent for failure recovery.
    NSDictionary *rebuild = SSPreparationRecord[@"rebuild"];
    if (rebuild[@"directory"] && !rebuild[@"candidate"]) return Fail(error, ECANCELED);
    NSDictionary *before = SSPreparationRecord[@"candidate"], *after = Capture(candidateURL.path, YES);
    if (!CandidateOwnershipMatches(before, after)) return Fail(error, ESTALE);
    // SQRLInstaller.takeOwnershipOfFileSecurity uses the real UID, not a
    // request-supplied account. Its private copy remains under our EUID-owned parent.
    if (![after[@"item"][@"uid"] isEqual:@(getuid())] || ![after[@"contents"][@"uid"] isEqual:@(getuid())]) return Fail(error, EPERM);
    if (!SSPreparationRecord[@"ownership"]) return Fail(error, EPERM);
    SSPreparationRecord[@"candidate"] = after;
    [SSPreparationRecord removeObjectForKey:@"ownership"];
    if (!Save(error)) { SSPreparationRecord[@"candidate"] = before; SSPreparationRecord[@"ownership"] = @YES; return NO; }
    NSLog(@"[shipit-preparation] event=ownership-accepted uid=%u bundle-changed=%d contents-changed=%d",
        getuid(), ![before[@"item"] isEqual:after[@"item"]], ![before[@"contents"] isEqual:after[@"contents"]]);
    return SSPreparationValidate(sourceURL, targetURL, binding, candidateURL, error);
}
static BOOL PreparedFilesMatch(NSDictionary *record, NSURL *source, NSError **error) {
    if (!source.isFileURL || ![record[@"state"] isEqual:SSPreparationReady]) return Fail(error, ESTALE);
    if (![Capture(source.path, YES) isEqual:record[@"source"]]) return Fail(error, ESTALE);
    if (!CandidateOwnershipMatches(record[@"candidate"], Capture(record[@"candidate"][@"path"], YES))) return Fail(error, ESTALE);
    NSDictionary *expected = record[@"directory"];
    if (![Capture(expected[@"path"], NO) isEqual:expected]) return Fail(error, ESTALE);
    int directory = OpenDirectory(expected[@"path"]);
    if (directory < 0) return Fail(error, errno);
    struct stat info;
    BOOL safe = fstat(directory, &info) == 0 && info.st_uid == geteuid() && !(info.st_mode & (S_IRWXG | S_IRWXO));
    close(directory);
    return safe ? YES : Fail(error, EPERM);
}
static BOOL FailureTrusted(NSURL *source, NSError **error) {
    if (SSPreparationCloseUncertain) return Fail(error, SSPreparationUncertaintyCode());
    if (SSPreparationFD < 0) return Fail(error, EBADF);
    return PreparedFilesMatch(SSPreparationRecord, source, error);
}
static NSDictionary *MissingPreparation(NSDictionary *record, NSURL *source, NSURL *target, BOOL allowRemount) {
    NSDictionary *directory = record[@"directory"], *candidate = record[@"candidate"];
    if (!source.isFileURL || !target.isFileURL || ![record[@"state"] isEqual:SSPreparationReady] ||
        ![record[@"terminalVersion"] isEqual:SSPreparationTerminalVersion] || record[@"ownership"] || record[@"rebuild"] ||
        ![candidate[@"parent"] isEqual:directory[@"item"]] ||
        Overlaps(directory[@"path"], source.path) || Overlaps(directory[@"path"], target.path)) return nil;
    NSDictionary *currentSource = Capture(source.path, YES), *currentTarget = Capture(target.path, YES);
    if (!currentSource || !currentTarget) return nil;
    BOOL exact = [currentSource isEqual:record[@"source"]] && [currentTarget isEqual:record[@"target"]];
    SSPreparedCandidateState state = PreparedCandidateState(record);
    if (exact && MissingCandidate(state)) {
        if (record[@"persistent"] && ![PersistentPreparation(record, NULL) isEqual:record[@"persistent"]]) return nil;
        return @{@"state":@(state), @"source":currentSource, @"target":currentTarget, @"directory":directory};
    }
    if (!allowRemount || ![record[@"persistent"] isKindOfClass:NSDictionary.class] ||
        ![currentSource[@"path"] isEqual:record[@"source"][@"path"]] ||
        ![currentTarget[@"path"] isEqual:record[@"target"][@"path"]]) return nil;
    // After a mount change only a wholly absent private directory qualifies.
    // Never rebind the stored identity of an existing preparation copy.
    int fd = OpenDirectory([directory[@"path"] stringByDeletingLastPathComponent]);
    if (fd < 0) return nil;
    struct stat parent;
    BOOL observed = fstat(fd, &parent) == 0;
    if (close(fd) != 0) { UncertainIO(NULL, errno); return nil; }
    if (!observed) return nil;
    NSMutableDictionary *currentDirectory = [directory mutableCopy];
    currentDirectory[@"parent"] = Identity(parent);
    NSMutableDictionary *remounted = [record mutableCopy];
    remounted[@"source"] = currentSource;
    remounted[@"target"] = currentTarget;
    remounted[@"directory"] = currentDirectory;
    for (NSString *key in @[@"source", @"target", @"directory"]) {
        for (NSString *part in [key isEqual:@"directory"] ? @[@"parent"] : @[@"parent", @"item", @"contents"]) {
            NSDictionary *expected = record[key][part], *current = remounted[key][part];
            if (![current[@"ino"] isEqual:expected[@"ino"]] || ![current[@"uid"] isEqual:expected[@"uid"]]) return nil;
        }
    }
    if (PreparedCandidateState(remounted) != SSPreparedCandidateMissingDirectory ||
        ![PersistentPreparation(remounted, NULL) isEqual:record[@"persistent"]]) return nil;
    return @{@"state":@(SSPreparedCandidateMissingDirectory), @"source":currentSource, @"target":currentTarget, @"directory":currentDirectory};
}
static BOOL BoundMissingCancellation(NSDictionary *record) {
    NSDictionary *failure = record[@"failure"];
    return SSObservationInteger(failure[@"code"]) && [failure[@"code"] integerValue] == ECANCELED &&
        [failure[@"target"] isEqual:record[@"target"]] && !failure[@"launched"] &&
        failure[@"publication"] && ValidTerminalRecord(record);
}
static BOOL FailureFilesMatch(NSURL *source, NSURL *target, NSURL *state, NSDictionary *request, NSError **error) {
    if (SSObservationBoolean(request[@"installationAuthorized"]) && ![request[@"installationAuthorized"] boolValue] &&
        SSObservationBoolean(request[@"launchAfterInstallation"]) && ![request[@"launchAfterInstallation"] boolValue] &&
        BoundMissingCancellation(SSPreparationRecord) &&
        MissingPreparation(SSPreparationRecord, source, target, NO)) {
        // A missing copy cannot prove an intact preparation. Its cancellation must have no competing installation or rollback.
        NSString *label = SSSuccessionStateLabel(request[@"bundleIdentifier"], state.path);
        return label && !SSCleanupKnownRequest(source) && SSSuccessionRollbackAbsent(label, SSSuccessionRollbackKey, error);
    }
    return FailureTrusted(source, error);
}
static NSDictionary *ObserveState(NSURL *state, NSError **error) {
    if (!state.isFileURL || state.host.length) { Fail(error, EINVAL); return nil; }
    int parent = OpenDirectory(state.path.stringByDeletingLastPathComponent);
    if (parent < 0) { Fail(error, errno); return nil; }
    NSDictionary *observed = SSObservationReadAt(parent, state.path.lastPathComponent, (NSUInteger)SSPreparationMaximumBytes, NO, NO, error);
    int saved = errno;
    if (close(parent) != 0 && observed) { Fail(error, errno); return nil; }
    errno = saved;
    return observed;
}
static NSData *ProofBytes(id value) {
  if (![value isKindOfClass:NSString.class]) return nil;
  NSData *data = [[NSData alloc] initWithBase64EncodedString:value options:0];
  return data.length && data.length <= (NSUInteger)SSPreparationMaximumBytes && [[data base64EncodedStringWithOptions:0] isEqual:value] ? data : nil;
}
static NSDictionary *OrphanRefused(NSError **error, NSString *stage, int code) {
  NSLog(@"[shipit-preparation] event=orphan-refused stage=%@ errno=%d", stage, code);
  Fail(error, code);
  return nil;
}
// Explicit retirement never infers installation success. It accepts historical
// captures, including missing sources, only to archive and deny that exact request.
static NSDictionary *RetirementEntry(NSDictionary *proof) {
  NSData *journal = ProofBytes(proof[@"journalBytes"]), *state = ProofBytes(proof[@"stateBytes"]);
  if (!journal || !state) return nil;
  return @{@"operation":proof[@"binding"][@"requestId"], @"request":SSObservationDigest(state),
    @"journal":SSObservationDigest(journal), @"source":proof[@"source"][@"path"], @"target":proof[@"target"][@"path"]};
}
BOOL SSPreparationArchiveSnapshot(NSDictionary *proof, NSError **error) {
  NSData *journal = ProofBytes(proof[@"journalBytes"]), *state = ProofBytes(proof[@"stateBytes"]);
  if (!journal || !state || SSPreparationReadOnly || SSPreparationFD < 0) return Fail(error, EINVAL);
  return ArchiveJournal(journal, SSPreparationSupersededPrefix, error) && ArchiveJournal(state, SSPreparationStatePrefix, error);
}
NSDictionary *SSPreparationRetirementSnapshot(NSURL *source, NSURL *target, NSDictionary *binding,
    NSURL *state, NSDictionary *expected, SSPreparationActivity (^activity)(void), NSError **error) {
  if (SSPreparationCloseUncertain || SSPreparationReadOnly || SSPreparationFD < 0 || !SSBindingValid(binding) || !activity ||
      !source.isFileURL || source.host.length || !target.isFileURL || target.host.length) { Fail(error, EINVAL); return nil; }
  if (expected && (![expected isKindOfClass:NSDictionary.class] || (expected.count != 11 && expected.count != 12) ||
      ![expected[@"kind"] isEqual:@"retired-preparation-observation"] || ![expected[@"binding"] isEqual:binding])) { Fail(error, EINVAL); return nil; }
  if (activity() != SSPreparationActivityAbsent) return OrphanRefused(error, @"retirement-activity", EBUSY);
  NSDictionary *cleanup = SSCleanupMaintenanceSnapshot(error);
  NSDictionary *qualification = SSObservationDirectorySnapshot(SSPreparationFD, SSPreparationLockFD, SSPreparationLock, SSPreparationObservedDirectory, error);
  NSDictionary *current = SSObservationReadAt(SSPreparationFD, SSPreparationJournal, SSPreparationMaximumBytes, YES, NO, error);
  NSDictionary *loaded = current ? [NSPropertyListSerialization propertyListWithData:current[@"data"] options:0 format:NULL error:error] : nil;
  if (!cleanup || ![cleanup[@"recordCount"] isEqual:@0] || !qualification || loaded.count != 2 ||
      ![loaded[@"schema"] isEqual:SSPreparationSchema] || ![loaded[@"record"] isEqual:SSPreparationRecord ?: @{}]) return OrphanRefused(error, @"retirement-journal", ESTALE);
  NSData *journalBytes = expected ? ProofBytes(expected[@"journalBytes"]) : current[@"data"];
  NSDictionary *journal = journalBytes ? [NSPropertyListSerialization propertyListWithData:journalBytes options:0 format:NULL error:error] : nil;
  NSDictionary *record = journal[@"record"];
  if (journal.count != 2 || ![journal[@"schema"] isEqual:SSPreparationSchema] ||
      ![record isKindOfClass:NSDictionary.class] || !StrictCapture(record[@"source"], YES) || !StrictCapture(record[@"target"], YES) ||
      !SSRetirementPath(source.path) || ![record[@"source"][@"path"] isEqual:source.path] ||
      ![record[@"target"][@"path"] isEqual:target.path] || Overlaps(source.path, target.path) ||
      (record[@"binding"] && ![record[@"binding"] isEqual:binding])) return OrphanRefused(error, @"retirement-scope", ESTALE);
  NSDictionary *targetCapture = Capture(target.path, YES);
  if (!targetCapture || ![targetCapture[@"path"] isEqual:target.path]) return OrphanRefused(error, @"retirement-target", ESTALE);
  if (SSPreparationRecord) {
    if (![current[@"data"] isEqual:journalBytes] || (expected && ![current[@"snapshot"] isEqual:expected[@"journal"]])) return OrphanRefused(error, @"retirement-original", ESTALE);
  } else {
    NSDictionary *entry = expected ? RetirementEntry(expected) : nil;
    if (!entry || ![SSRetirementRead(SSPreparationFD, error) containsObject:entry] ||
        !ArchiveMatches(journalBytes, SSPreparationSupersededPrefix, error)) return OrphanRefused(error, @"retirement-ledger", ESTALE);
  }
  NSDictionary *observed = ObserveState(state, error);
  int missing = errno;
  NSData *stateBytes = expected ? ProofBytes(expected[@"stateBytes"]) : observed[@"data"];
  if (!observed && (missing != ENOENT || SSPreparationRecord || !expected || !ArchiveMatches(stateBytes, SSPreparationStatePrefix, error)))
    return OrphanRefused(error, @"retirement-state", ESTALE);
  if (observed && expected && (![observed[@"data"] isEqual:stateBytes] || ![observed[@"snapshot"] isEqual:expected[@"state"]]))
    return OrphanRefused(error, @"retirement-state-changed", ESTALE);
  NSDictionary *request = stateBytes ? [NSJSONSerialization JSONObjectWithData:stateBytes options:0 error:NULL] : nil;
  if (![request isKindOfClass:NSDictionary.class] || request.count != (request[@"binding"] ? 7u : 6u) ||
      (request[@"binding"] && ![request[@"binding"] isEqual:binding]) || ![request[@"bundleIdentifier"] isKindOfClass:NSString.class] ||
      !SSObservationBoolean(request[@"installationAuthorized"]) || !SSObservationBoolean(request[@"launchAfterInstallation"]) ||
      !SSObservationBoolean(request[@"useUpdateBundleName"])) return OrphanRefused(error, @"retirement-request", EINVAL);
  for (NSArray *pair in @[@[@"updateBundleURL", source.path], @[@"targetBundleURL", target.path]]) {
    id text = request[pair[0]]; NSURL *url = [text isKindOfClass:NSString.class] ? [NSURL URLWithString:text] : nil;
    if (!url.isFileURL || url.host.length || url.query || url.fragment || ![url.path isEqual:pair[1]]) return OrphanRefused(error, @"retirement-url", EINVAL);
  }
  NSDictionary *proof = @{@"kind":@"retired-preparation-observation", @"binding":binding, @"bundleIdentifier":request[@"bundleIdentifier"],
    @"source":record[@"source"], @"target":targetCapture, @"journalBytes":[journalBytes base64EncodedStringWithOptions:0],
    @"journal":expected ? expected[@"journal"] : current[@"snapshot"], @"stateBytes":[stateBytes base64EncodedStringWithOptions:0],
    @"state":expected ? expected[@"state"] : observed[@"snapshot"], @"cleanup":cleanup, @"qualification":qualification};
  if (expected) for (NSString *key in proof) if (![proof[key] isEqual:expected[key]]) return OrphanRefused(error, @"retirement-proof", ESTALE);
  if (activity() != SSPreparationActivityAbsent || ![targetCapture isEqual:Capture(target.path, YES)] ||
      ![cleanup isEqual:SSCleanupMaintenanceSnapshot(error)] ||
      ![qualification isEqual:SSObservationDirectorySnapshot(SSPreparationFD, SSPreparationLockFD, SSPreparationLock, SSPreparationObservedDirectory, error)] ||
      ![current[@"snapshot"] isEqual:SSObservationReadAt(SSPreparationFD, SSPreparationJournal, SSPreparationMaximumBytes, YES, NO, error)[@"snapshot"]])
    return OrphanRefused(error, @"retirement-final", ESTALE);
  NSDictionary *after = ObserveState(state, error);
  if (observed ? ![after[@"snapshot"] isEqual:observed[@"snapshot"]] : after != nil || errno != ENOENT) return OrphanRefused(error, @"retirement-final-state", ESTALE);
  return proof;
}
BOOL SSPreparationRetirementRepair(NSURL *source, NSURL *target, NSDictionary *binding, NSURL *state,
    NSDictionary *expected, SSPreparationActivity (^activity)(void), BOOL (^verify)(NSError **), NSError **error) {
  if (!expected || !verify || !SSPreparationRetirementSnapshot(source, target, binding, state, expected, activity, error) || !verify(error) ||
      !SSPreparationRetirementSnapshot(source, target, binding, state, expected, activity, error) || !SSPreparationArchiveSnapshot(expected, error)) return NO;
  if (SSPreparationRecord) {
    if (!SSRetirementAppend(SSPreparationFD, RetirementEntry(expected), error)) return UncertainIO(error, errno);
    SSPreparationRecord = nil;
    if (!Save(error)) return UncertainIO(error, errno);
  }
  if (!SSPreparationRetirementSnapshot(source, target, binding, state, expected, activity, error)) return NO;
  NSDictionary *observed = ObserveState(state, error);
  if (!observed) return errno == ENOENT ? YES : NO;
  int parent = OpenDirectory(state.path.stringByDeletingLastPathComponent);
  if (parent < 0) return Fail(error, errno);
  NSDictionary *current = SSObservationReadAt(parent, state.lastPathComponent, SSPreparationMaximumBytes, NO, NO, error);
  BOOL removed = [current[@"snapshot"] isEqual:expected[@"state"]] && unlinkat(parent, state.lastPathComponent.fileSystemRepresentation, 0) == 0;
  int code = errno;
  if (removed && fsync(parent) != 0) { removed = NO; code = errno; UncertainIO(NULL, code); }
  if (close(parent) != 0) return UncertainIO(error, errno);
  if (!removed) return Fail(error, code ?: ESTALE);
  return SSPreparationRetirementSnapshot(source, target, binding, state, expected, activity, error) != nil;
}
static NSDictionary *OrphanObservation(NSURL *source, NSURL *target, NSDictionary *binding,
    NSURL *state, NSDictionary *expected, SSPreparationActivity (^activity)(void), BOOL planning, NSError **error) {
  if (SSPreparationCloseUncertain) { Fail(error, SSPreparationUncertaintyCode()); return nil; }
  if (SSPreparationReadOnly || SSPreparationFD < 0 || SSPreparationLockFD < 0 || !SSBindingValid(binding) || (!planning && !activity) || (planning && expected)) { Fail(error, EBADF); return nil; }
  if (expected && (![expected isKindOfClass:NSDictionary.class] || (expected.count != 11 && expected.count != 12) ||
      ![expected[@"kind"] isEqual:SSPreparationOrphanKind] || ![expected[@"binding"] isEqual:binding] ||
      ![expected[@"journal"] isKindOfClass:NSDictionary.class] || ![expected[@"state"] isKindOfClass:NSDictionary.class])) { Fail(error, EINVAL); return nil; }
  if (!planning && activity() != SSPreparationActivityAbsent) return OrphanRefused(error, @"activity", EBUSY);
  NSDictionary *cleanup = SSCleanupIdleMaintenanceSnapshot(error);
  NSDictionary *qualification = SSObservationDirectorySnapshot(SSPreparationFD, SSPreparationLockFD, SSPreparationLock, SSPreparationObservedDirectory, error);
  NSDictionary *currentJournal = SSObservationReadAt(SSPreparationFD, SSPreparationJournal, (NSUInteger)SSPreparationMaximumBytes, YES, NO, error);
  NSDictionary *journal = currentJournal ? [NSPropertyListSerialization propertyListWithData:currentJournal[@"data"] options:0 format:NULL error:error] : nil;
  if (!cleanup || !qualification || ![journal isKindOfClass:NSDictionary.class] || journal.count != 2 || ![journal[@"schema"] isEqual:SSPreparationSchema] || ![journal[@"record"] isKindOfClass:NSDictionary.class]) return OrphanRefused(error, @"journal", ESTALE);
  NSData *journalBytes = expected ? ProofBytes(expected[@"journalBytes"]) : currentJournal[@"data"];
  NSDictionary *original = journalBytes ? [NSPropertyListSerialization propertyListWithData:journalBytes options:0 format:NULL error:error] : nil;
  if (![original isKindOfClass:NSDictionary.class]) return OrphanRefused(error, @"journal", ESTALE);
  NSDictionary *legacy = original[@"record"];
  if (original.count != 2 || ![original[@"schema"] isEqual:SSPreparationSchema] ||
      ![legacy isKindOfClass:NSDictionary.class] ||
      (!legacy[@"terminalVersion"] && !LegacyOrphanRecord(legacy))) { Fail(error, EINVAL); return nil; }
  if (!OrphanRecord(legacy, YES, error)) return OrphanRefused(error, @"historical-transaction", ESTALE);
  BOOL versioned = legacy[@"terminalVersion"] != nil;
  if (SSPreparationRecord) {
    if (![currentJournal[@"data"] isEqual:journalBytes] || (expected && ![currentJournal[@"snapshot"] isEqual:expected[@"journal"]])) return OrphanRefused(error, @"original-journal", ESTALE);
  } else if (!expected || [journal[@"record"] count] ||
      !ArchiveMatches(journalBytes, SSPreparationSupersededPrefix, error) ||
      (versioned && ![SSRetirementRead(SSPreparationFD, error) containsObject:OrphanRetirement(legacy, journalBytes)]))
    return OrphanRefused(error, @"archived-journal", ESTALE);
  NSDictionary *sourceCapture = source.isFileURL && !source.host.length ? Capture(source.path, YES) : nil;
  NSDictionary *targetCapture = target.isFileURL && !target.host.length ? Capture(target.path, YES) : nil;
  NSString *oldSource = legacy[@"source"][@"path"], *oldDirectory = legacy[@"directory"][@"path"];
  if (!sourceCapture || !targetCapture || ![targetCapture[@"path"] isEqual:legacy[@"target"][@"path"]] ||
      [sourceCapture[@"path"] isEqual:oldSource] || [binding[@"requestId"] isEqual:legacy[@"binding"][@"requestId"]] ||
      ![[oldSource stringByDeletingLastPathComponent].stringByDeletingLastPathComponent isEqual:[sourceCapture[@"path"] stringByDeletingLastPathComponent].stringByDeletingLastPathComponent] ||
      Overlaps(sourceCapture[@"path"], targetCapture[@"path"]) || Overlaps(oldSource, sourceCapture[@"path"]) ||
      Overlaps(oldSource, targetCapture[@"path"]) || Overlaps(oldDirectory, sourceCapture[@"path"]) ||
      Overlaps(oldDirectory, targetCapture[@"path"])) return OrphanRefused(error, @"scope", ESTALE);
  NSDictionary *observedState = ObserveState(state, error);
  int stateError = errno;
  NSData *stateBytes = expected ? ProofBytes(expected[@"stateBytes"]) : observedState[@"data"];
  if (!observedState && (stateError != ENOENT || SSPreparationRecord || !expected || !ArchiveMatches(stateBytes, SSPreparationStatePrefix, error))) return OrphanRefused(error, @"archived-state", ESTALE);
  if (!observedState && versioned && ![SSRetirementRead(SSPreparationFD, error)
      containsObject:UnstartedRetirement(binding, journalBytes, stateBytes, sourceCapture[@"path"], targetCapture[@"path"])])
    return OrphanRefused(error, @"archived-state-retirement", ESTALE);
  if (observedState && expected && (![observedState[@"data"] isEqual:stateBytes] || ![observedState[@"snapshot"] isEqual:expected[@"state"]])) return OrphanRefused(error, @"original-state", ESTALE);
  NSDictionary *request = stateBytes ? [NSJSONSerialization JSONObjectWithData:stateBytes options:0 error:NULL] : nil;
  if (![request isKindOfClass:NSDictionary.class] || request.count != 7 || ![request[@"binding"] isEqual:binding] ||
      ![request[@"bundleIdentifier"] isKindOfClass:NSString.class] || ![request[@"bundleIdentifier"] length] ||
      !SSObservationBoolean(request[@"installationAuthorized"]) || [request[@"installationAuthorized"] boolValue] ||
      !SSObservationBoolean(request[@"launchAfterInstallation"]) || [request[@"launchAfterInstallation"] boolValue] || !SSObservationBoolean(request[@"useUpdateBundleName"])) { Fail(error, EINVAL); return nil; }
  for (NSArray *pair in @[@[@"updateBundleURL", sourceCapture], @[@"targetBundleURL", targetCapture]]) {
    id value = request[pair[0]];
    NSURL *url = [value isKindOfClass:NSString.class] ? [NSURL URLWithString:value] : nil;
    if (!url.isFileURL || url.host.length || ![Capture(url.path, YES) isEqual:pair[1]]) { Fail(error, ESTALE); return nil; }
  }
  if (versioned && !OrphanRetirementsFit(
      OrphanRetirement(legacy, journalBytes),
      UnstartedRetirement(binding, journalBytes, stateBytes, sourceCapture[@"path"], targetCapture[@"path"]), error))
    return OrphanRefused(error, @"retirement-capacity", errno ?: EIO);
  NSDictionary *result = @{@"kind":planning ? @"orphan-preparation-plan" : SSPreparationOrphanKind, @"binding":binding, @"bundleIdentifier":request[@"bundleIdentifier"],
    @"source":sourceCapture, @"target":targetCapture, @"journalBytes":[journalBytes base64EncodedStringWithOptions:0],
    @"journal":expected ? expected[@"journal"] : currentJournal[@"snapshot"], @"stateBytes":[stateBytes base64EncodedStringWithOptions:0],
    @"state":expected ? expected[@"state"] : observedState[@"snapshot"], @"cleanup":cleanup, @"qualification":qualification};
  if (expected) {
    NSMutableArray *changed = [NSMutableArray array];
    for (NSString *key in result) if (![result[key] isEqual:expected[key]]) [changed addObject:key];
    if (changed.count) {
      NSLog(@"[shipit-preparation] event=orphan-proof-changed fields=%@", [changed componentsJoinedByString:@","]);
      return OrphanRefused(error, @"proof", ESTALE);
    }
  }
  if (!planning && activity() != SSPreparationActivityAbsent) return OrphanRefused(error, @"final-activity", EBUSY);
  if (!OrphanRecord(legacy, YES, error)) return OrphanRefused(error, @"final-historical-transaction", ESTALE);
  if (![sourceCapture isEqual:Capture(source.path, YES)] || ![targetCapture isEqual:Capture(target.path, YES)]) return OrphanRefused(error, @"final-scope", ESTALE);
  if (![cleanup isEqual:SSCleanupIdleMaintenanceSnapshot(error)]) return OrphanRefused(error, @"final-cleanup", ESTALE);
  if (![qualification isEqual:SSObservationDirectorySnapshot(SSPreparationFD, SSPreparationLockFD, SSPreparationLock, SSPreparationObservedDirectory, error)]) return OrphanRefused(error, @"final-qualification", ESTALE);
  if (![currentJournal[@"snapshot"] isEqual:SSObservationReadAt(SSPreparationFD, SSPreparationJournal, (NSUInteger)SSPreparationMaximumBytes, YES, NO, error)[@"snapshot"]]) return OrphanRefused(error, @"final-journal", ESTALE);
  NSDictionary *finalState = ObserveState(state, error);
  if (observedState ? ![observedState[@"snapshot"] isEqual:finalState[@"snapshot"]] : finalState != nil || errno != ENOENT) return OrphanRefused(error, @"final-state", ESTALE);
  if (error) *error = nil;
  return result;
}
NSDictionary *SSPreparationOrphanPlan(NSURL *source, NSURL *target, NSDictionary *binding, NSURL *state, NSError **error) {
  return OrphanObservation(source, target, binding, state, nil, nil, YES, error);
}
NSDictionary *SSPreparationOrphanSnapshot(NSURL *source, NSURL *target, NSDictionary *binding,
    NSURL *state, NSDictionary *expected, SSPreparationActivity (^activity)(void), NSError **error) {
  return OrphanObservation(source, target, binding, state, expected, activity, NO, error);
}
BOOL SSPreparationRepair(NSURL *source, NSURL *target, NSDictionary *binding, NSURL *state,
    NSDictionary *expected, SSPreparationActivity (^activity)(void), BOOL (^verify)(NSError **error), NSError **error) {
  if (!expected || !verify || !SSPreparationOrphanSnapshot(source, target, binding, state, expected, activity, error)) return NO;
  if (SSPreparationRecord) {
    if (!ReconcileOrphan(source, target, binding, YES, verify, ^BOOL(NSError **failure) {
      return SSPreparationOrphanSnapshot(source, target, binding, state, expected, activity, failure) != nil;
    }, error)) return NO;
  } else if (!verify(error)) return Fail(error, EPERM);
  if (!SSPreparationOrphanSnapshot(source, target, binding, state, expected, activity, error)) return NO;
  NSDictionary *request = ObserveState(state, error);
  if (!request) return errno == ENOENT ? YES : NO;
  if (![request[@"snapshot"] isEqual:expected[@"state"]]) return Fail(error, ESTALE);
  if (!ArchiveJournal(request[@"data"], SSPreparationStatePrefix, error)) return NO;
  NSData *journal = ProofBytes(expected[@"journalBytes"]);
  NSDictionary *historical = [NSPropertyListSerialization propertyListWithData:journal options:0 format:NULL error:NULL];
  if (historical[@"record"][@"terminalVersion"]) {
    if (!SSPreparationOrphanSnapshot(source, target, binding, state, expected, activity, error)) return NO;
    if (!SSRetirementAppend(SSPreparationFD, UnstartedRetirement(binding, journal, request[@"data"], expected[@"source"][@"path"], expected[@"target"][@"path"]), error))
      return UncertainIO(error, errno);
  }
  int parent = OpenDirectory(state.path.stringByDeletingLastPathComponent);
  if (parent < 0) return Fail(error, errno);
  NSDictionary *current = SSObservationReadAt(parent, state.lastPathComponent, (NSUInteger)SSPreparationMaximumBytes, NO, NO, error);
  BOOL consumed = [current[@"snapshot"] isEqual:expected[@"state"]];
  if (consumed) consumed = unlinkat(parent, state.lastPathComponent.fileSystemRepresentation, 0) == 0;
  int code = errno;
  if (consumed && fsync(parent) != 0) { consumed = NO; code = errno; UncertainIO(NULL, code); }
  if (close(parent) != 0) return UncertainIO(error, errno);
  if (!consumed) return Fail(error, code ?: ESTALE);
  return SSPreparationOrphanSnapshot(source, target, binding, state, expected, activity, error) != nil;
}
static id FailureAcknowledgement(NSURL *source, NSURL *target, NSDictionary *binding, NSInteger code,
    BOOL allowMissing, NSError **error) {
    BOOL missing = NO;
    NSDictionary *ack = SSReadinessFailureSnapshot(source, target, binding, code, &missing, error);
    if (!ack && missing && allowMissing) {
        if (error) *error = nil;
        return NSNull.null;
    }
    return ack;
}

NSString * const SSPreparationRetryDomain = @"SSPreparationRetry";

static NSDictionary *FailureSnapshot(NSURL *source, NSURL *target, NSDictionary *binding,
    NSURL *state, SSPreparationActivity (^activity)(void), BOOL retry, NSError **error) {
    if (SSPreparationCloseUncertain) { Fail(error, SSPreparationUncertaintyCode()); return nil; }
    if (!SSPreparationReadOnly || SSPreparationFD < 0 || SSPreparationLockFD < 0 || getuid() != geteuid()) { Fail(error, EBADF); return nil; }
    NSDictionary *cleanup = SSCleanupReadOnlySnapshot(error);
    if (!cleanup) return nil;
    SSPreparationActivity activityBefore = activity ? activity() : SSPreparationActivityUnknown;
    if (activityBefore != SSPreparationActivityAbsent) { Fail(error, activityBefore == SSPreparationActivityActive ? EBUSY : EAGAIN); return nil; }
    NSDictionary *qualification = SSObservationDirectorySnapshot(SSPreparationFD, SSPreparationLockFD, SSPreparationLock, SSPreparationObservedDirectory, error);
    NSDictionary *journal = SSObservationReadAt(SSPreparationFD, SSPreparationJournal, (NSUInteger)SSPreparationMaximumBytes, YES, NO, error);
    NSDictionary *failure = SSPreparationRecord[@"failure"];
    NSDictionary *observedState = ObserveState(state, error);
    id request = observedState ? [NSJSONSerialization JSONObjectWithData:observedState[@"data"] options:0 error:NULL] : nil;
    if (!qualification || ![journal[@"snapshot"] isEqual:SSPreparationObservation]) { Fail(error, ESTALE); return nil; }
    if (retry && SSBindingValid(binding) && SSBindingValid(SSPreparationRecord[@"binding"]) &&
        [request isKindOfClass:NSDictionary.class] && [binding isEqual:request[@"binding"]] &&
        SSObservationInteger(failure[@"code"])) {
        SSPreparationRetryReason reason = 0;
        if (![binding[@"requestId"] isEqual:SSPreparationRecord[@"binding"][@"requestId"]]) reason = SSPreparationOtherRequest;
        else if ([binding isEqual:SSPreparationRecord[@"binding"]] && SSPreparationRecord[@"terminalVersion"] && !failure[@"publication"])
            reason = SSPreparationMissingPublication;
        if (reason) {
            if (error) *error = [NSError errorWithDomain:SSPreparationRetryDomain code:reason userInfo:nil];
            return nil;
        }
    }
    if (!SSBindingValid(binding) || ![binding isEqual:SSPreparationRecord[@"binding"]] ||
        !SSObservationInteger(failure[@"code"]) || SSPreparationRecord[@"ownership"] || Overlaps(source.path, target.path) ||
        !StrictCapture(SSPreparationRecord[@"source"], YES) || !StrictCapture(SSPreparationRecord[@"target"], YES) ||
        !SSObservationInteger(SSPreparationRecord[@"attempts"]) || ![request isKindOfClass:NSDictionary.class] ||
        !FailureFilesMatch(source, target, state, request, error) || !FailurePublished() ||
        ![Capture(target.path, YES) isEqual:SSPreparationRecord[@"target"]] || SSCleanupCommittedRequest(source, target)) {
        Fail(error, ESTALE); return nil;
    }
    NSInteger code = [failure[@"code"] integerValue];
    BOOL allowMissing = retry && PublishedFailure(SSPreparationRecord);
    id ack = FailureAcknowledgement(source, target, binding, code, allowMissing, error);
    if (!ack || [request count] != 7 ||
        ![request[@"binding"] isEqual:binding] || ![request[@"bundleIdentifier"] isKindOfClass:NSString.class] || ![request[@"bundleIdentifier"] length]) { Fail(error, EINVAL); return nil; }
    for (NSString *key in @[@"useUpdateBundleName", @"installationAuthorized", @"launchAfterInstallation"])
        if (!SSObservationBoolean(request[key])) { Fail(error, EINVAL); return nil; }
    if ([request[@"installationAuthorized"] boolValue] && ![request[@"launchAfterInstallation"] boolValue]) { Fail(error, EINVAL); return nil; }
    for (NSArray *pair in @[@[@"updateBundleURL", @"source"], @[@"targetBundleURL", @"target"]]) {
        if (![request[pair[0]] isKindOfClass:NSString.class]) { Fail(error, EINVAL); return nil; }
        NSURL *url = [NSURL URLWithString:request[pair[0]]];
        if (!url.isFileURL || url.host.length || ![Capture(url.path, YES) isEqual:SSPreparationRecord[pair[1]]]) { Fail(error, ESTALE); return nil; }
    }
    if (activity() != SSPreparationActivityAbsent ||
        ![SSCleanupReadOnlySnapshot(error) isEqual:cleanup] ||
        ![SSObservationReadAt(SSPreparationFD, SSPreparationJournal, (NSUInteger)SSPreparationMaximumBytes, YES, NO, error)[@"snapshot"] isEqual:journal[@"snapshot"]] ||
        ![FailureAcknowledgement(source, target, binding, code, allowMissing, error) isEqual:ack] ||
        ![ObserveState(state, error)[@"snapshot"] isEqual:observedState[@"snapshot"]] ||
        ![SSObservationDirectorySnapshot(SSPreparationFD, SSPreparationLockFD, SSPreparationLock, SSPreparationObservedDirectory, error) isEqual:qualification] ||
        !FailureFilesMatch(source, target, state, request, error) || !FailureTargetRestored()) { Fail(error, ESTALE); return nil; }
    return @{@"kind":@"terminal-failure-observation", @"binding":binding, @"code":@(code), @"bundleIdentifier":request[@"bundleIdentifier"], @"source":SSPreparationRecord[@"source"],
        @"target":SSPreparationRecord[@"target"], @"journal":journal[@"snapshot"], @"ack":ack, @"state":observedState[@"snapshot"],
        @"cleanup":cleanup, @"qualification":qualification};
}
NSDictionary *SSPreparationFailureSnapshot(NSURL *source, NSURL *target, NSDictionary *binding,
    NSURL *state, SSPreparationActivity (^activity)(void), NSError **error) {
    return FailureSnapshot(source, target, binding, state, activity, NO, error);
}
NSDictionary *SSPreparationRetrySnapshot(NSURL *source, NSURL *target, NSDictionary *binding,
    NSURL *state, SSPreparationActivity (^activity)(void), NSError **error) {
    return FailureSnapshot(source, target, binding, state, activity, YES, error);
}
// A waiting helper may finish an ungranted request whose private copy is
// provably absent under its recorded parent. A substituted object or a missing
// parent remains owned. Never inspect or delete a replacement at the old path.
static BOOL MissingWitnessCopy(NSURL *source, NSURL *target, NSDictionary *binding, NSDictionary *state) {
    return state && MissingPreparation(SSPreparationRecord, source, target, NO) &&
        [state isEqual:WatchFailureState(source, target, binding)];
}
static BOOL RecordFailure(NSURL *source, NSURL *actualTarget, NSDictionary *binding, NSInteger code, NSDictionary *ownerState, NSError **error) {
    if (SSPreparationCloseUncertain) return Fail(error, SSPreparationUncertaintyCode());
    if (SSPreparationReadOnly) return Fail(error, EROFS);
    if (SSPreparationRecord[@"failure"]) return Fail(error, EALREADY);
    if (![(binding ?: @{}) isEqual:(SSPreparationRecord[@"binding"] ?: @{})]) return Fail(error, ESTALE);
    BOOL missing = code == ENOENT && MissingWitnessCopy(source, actualTarget, binding, ownerState);
    if ((!missing && !FailureTrusted(source, error)) || !actualTarget.isFileURL) return NO;
    NSDictionary *expected = SSPreparationRecord[@"target"], *actual = Capture(actualTarget.path, YES);
    if (!actual || ![actual[@"parent"] isEqual:expected[@"parent"]] ||
        ![actual[@"item"] isEqual:expected[@"item"]] || ![actual[@"contents"] isEqual:expected[@"contents"]] ||
        ![[actual[@"path"] stringByDeletingLastPathComponent] isEqual:[expected[@"path"] stringByDeletingLastPathComponent]]) return Fail(error, ESTALE);
    id previous = SSPreparationRecord[@"failure"];
    id previousOwnership = SSPreparationRecord[@"ownership"];
    NSDictionary *previousCandidate = SSPreparationRecord[@"candidate"];
    NSDictionary *candidate = missing ? previousCandidate : Capture(previousCandidate[@"path"], YES);
    if (!missing && !CandidateOwnershipMatches(previousCandidate, candidate)) return Fail(error, ESTALE);
    // A failed signature/permission operation can have completed ownership first.
    // Persist that snapshot only with the terminal fence; this never admits install.
    SSPreparationRecord[@"candidate"] = candidate;
    NSMutableDictionary *failure = [@{@"target":actual, @"code":@(code)} mutableCopy];
    if (ownerState) failure[@"ownerState"] = ownerState;
    SSPreparationRecord[@"failure"] = failure;
    [SSPreparationRecord removeObjectForKey:@"ownership"];
    if (Save(error)) return YES;
    SSPreparationRecord[@"candidate"] = previousCandidate;
    if (previousOwnership) SSPreparationRecord[@"ownership"] = previousOwnership;
    if (previous) SSPreparationRecord[@"failure"] = previous; else [SSPreparationRecord removeObjectForKey:@"failure"];
    return NO;
}
BOOL SSPreparationRecordFailure(NSURL *source, NSURL *actualTarget, NSDictionary *binding, NSInteger code, NSError **error) {
    if (code == ECANCELED && MissingWitnessCopy(source, actualTarget, binding, SSPreparationWitnessState))
        return RecordFailure(source, actualTarget, binding, ENOENT, SSPreparationWitnessState, error);
    return RecordFailure(source, actualTarget, binding, code, nil, error);
}
static SSPreparationFailure RecoverFailure(NSURL *source, NSURL *target, NSDictionary *binding, NSInteger *code, NSError **error, const char **reason) {
    if (SSPreparationCloseUncertain) { Fail(error, SSPreparationUncertaintyCode()); return SSPreparationFailureInvalid; }
    if (SSPreparationReadOnly) { Fail(error, EROFS); return SSPreparationFailureInvalid; }
    if (!SSRetirementAllows(SSPreparationFD, source, error)) return SSPreparationFailureInvalid;
    if (!SSPreparationRecord[@"failure"]) {
        if (!SSPreparationRecord[@"ownership"]) return SSPreparationFailureNone;
        // No target acquisition is permitted until ownership intent is cleared
        // together with the verified candidate snapshot. Never resume this attempt.
        if (!SSPreparationRecordFailure(source, target, binding, ECANCELED, error)) return SSPreparationFailureInvalid;
    }
    if (!source.isFileURL || !target.isFileURL) { Fail(error, EINVAL); return SSPreparationFailureInvalid; }
    char sourceParent[PATH_MAX];
    if (!realpath(source.path.stringByDeletingLastPathComponent.fileSystemRepresentation, sourceParent)) {
        Fail(error, errno); return SSPreparationFailureInvalid;
    }
    if (![[@(sourceParent) stringByAppendingPathComponent:source.lastPathComponent] isEqual:SSPreparationRecord[@"source"][@"path"]]) {
        if (FailurePublished()) return SSPreparationFailureNone;
        *reason = "previous-source-differs-failure-unconfirmed";
        Fail(error, ECANCELED); return SSPreparationFailureInvalid;
    }
    if (![(binding ?: @{}) isEqual:(SSPreparationRecord[@"binding"] ?: @{})]) { Fail(error, ESTALE); return SSPreparationFailureInvalid; }
    NSDictionary *expected = SSPreparationRecord[@"target"], *failure = SSPreparationRecord[@"failure"];
    if ([failure[@"code"] isEqual:@(ENOENT)] && MissingWitnessCopy(source, target, binding, failure[@"ownerState"])) {
        if (code) *code = ENOENT;
        return SSPreparationFailureRestored;
    }
    if (!FailureTrusted(source, error)) return SSPreparationFailureInvalid;
    char canonical[PATH_MAX];
    if (!realpath(target.path.stringByDeletingLastPathComponent.fileSystemRepresentation, canonical) ||
        ![[@(canonical) stringByAppendingPathComponent:target.lastPathComponent] isEqual:expected[@"path"]]) {
        Fail(error, ESTALE); return SSPreparationFailureInvalid;
    }
    NSDictionary *current = Capture(expected[@"path"], YES);
    if (![current isEqual:expected]) {
        int missing = errno;
        NSDictionary *actual = failure[@"target"];
        if (current || missing != ENOENT || ![Capture(actual[@"path"], YES) isEqual:actual]) {
            Fail(error, ESTALE); return SSPreparationFailureInvalid;
        }
        int parent = OpenDirectory([expected[@"path"] stringByDeletingLastPathComponent]);
        struct stat info;
        BOOL matched = parent >= 0 && fstat(parent, &info) == 0 && [Identity(info) isEqual:expected[@"parent"]];
        BOOL restored = matched && renameatx_np(parent, [actual[@"path"] lastPathComponent].fileSystemRepresentation,
            parent, [expected[@"path"] lastPathComponent].fileSystemRepresentation, RENAME_EXCL) == 0 && fsync(parent) == 0;
        int saved = errno; if (parent >= 0) close(parent);
        if (!restored) { Fail(error, saved ?: ESTALE); return SSPreparationFailureInvalid; }
    }
    if (![Capture(expected[@"path"], YES) isEqual:expected] || !FailureTrusted(source, error)) {
        Fail(error, ESTALE); return SSPreparationFailureInvalid;
    }
    if (![failure[@"target"][@"path"] isEqual:expected[@"path"]]) {
        struct stat remaining;
        if (lstat([failure[@"target"][@"path"] fileSystemRepresentation], &remaining) == 0 || errno != ENOENT) {
            Fail(error, ESTALE); return SSPreparationFailureInvalid;
        }
    }
    if (code) *code = [failure[@"code"] integerValue];
    return SSPreparationFailureRestored;
}
SSPreparationFailure SSPreparationRecoverFailure(NSURL *source, NSURL *target, NSDictionary *binding, NSInteger *code, NSError **error) {
    SSPreparationEvent(binding, @"recover-previous-failure", nil, nil);
    const char *reason = NULL;
    SSPreparationFailure failure = RecoverFailure(source, target, binding, code, error, &reason);
    BOOL invalid = failure == SSPreparationFailureInvalid;
    SSPreparationEventWithReason(binding, @"recover-previous-failure", invalid ? @"failed" : @"ok", invalid && error ? *error : nil, reason, reason ? SSPreparationRecord[@"binding"] : nil);
    return failure;
}
BOOL SSPreparationFinishFailure(NSURL *source, NSURL *target, NSDictionary *binding, BOOL authorized,
    BOOL (^running)(void), BOOL (^launch)(void), NSError **error) {
    if (SSPreparationCloseUncertain) return Fail(error, SSPreparationUncertaintyCode());
    if (SSPreparationReadOnly) return Fail(error, EROFS);
    NSInteger code = 0;
    if (SSPreparationRecoverFailure(source, target, binding, &code, error) != SSPreparationFailureRestored) return NO;
    if (!ValidTerminalRecord(SSPreparationRecord)) return Fail(error, EINVAL);
    if (SSPreparationRecord[@"terminalVersion"] && !SSPreparationRecord[@"failure"][@"publication"]) {
        NSDictionary *publication = TerminalPublication(SSPreparationRecord);
        if (!publication || !FailureTargetRestored()) return Fail(error, ESTALE);
        id before = SSPreparationRecord[@"failure"];
        NSMutableDictionary *failure = [before mutableCopy];
        failure[@"publication"] = publication;
        SSPreparationRecord[@"failure"] = failure;
        if (!Save(error)) { SSPreparationRecord[@"failure"] = before; return NO; }
    }
    NSDictionary *ownerState = SSPreparationRecord[@"failure"][@"ownerState"];
    if (ownerState) {
        if (authorized || !SSPreparationRecord[@"failure"][@"publication"] ||
            ![ownerState isEqual:WatchFailureState(source, target, binding)] ||
            (code == ENOENT && !FailureTrusted(source, NULL) && !MissingWitnessCopy(source, target, binding, ownerState)))
            return Fail(error, ESTALE);
        return SSReadinessPublishOwnerFailure(source, target, binding, code, SSPreparationRecord[@"source"],
            SSPreparationRecord[@"target"], SSPreparationRecord[@"candidate"][@"path"], ownerState, error);
    }
    if (!SSReadinessPublishBound(source, target, binding, NO, code, error)) return NO;
    if (!authorized || [SSPreparationRecord[@"failure"][@"launched"] boolValue]) return YES;
    if (!running || !launch) return Fail(error, EINVAL);
    if (!running() && !launch()) return Fail(error, EIO);
    NSMutableDictionary *failure = [SSPreparationRecord[@"failure"] mutableCopy];
    failure[@"launched"] = @YES;
    id before = SSPreparationRecord[@"failure"];
    SSPreparationRecord[@"failure"] = failure;
    if (Save(error)) return YES;
    SSPreparationRecord[@"failure"] = before;
    return NO;
}
NSDictionary *SSPreparationAbandonSnapshot(NSString *directory, NSURL *source, NSURL *target,
    NSDictionary *binding, BOOL allowMissingCandidate, NSError **error) {
    int fd = OpenDirectory(directory);
    if (fd < 0) { Fail(error, errno); return nil; }
    int lock = openat(fd, SSPreparationLock.UTF8String, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC);
    NSDictionary *qualification = lock >= 0 ? SSObservationDirectorySnapshot(fd, lock, SSPreparationLock, directory, error) : nil;
    NSDictionary *observed = qualification ? SSObservationReadAt(fd, SSPreparationJournal, SSPreparationMaximumBytes, YES, NO, error) : nil;
    int code = errno;
    if (lock >= 0 && close(lock) != 0) { code = errno; observed = nil; }
    if (close(fd) != 0) { code = errno; observed = nil; }
    if (!observed) { Fail(error, code); return nil; }
    id journal = [NSPropertyListSerialization propertyListWithData:observed[@"data"] options:0 format:NULL error:error];
    id record = [journal isKindOfClass:NSDictionary.class] ? journal[@"record"] : nil;
    if (![record isKindOfClass:NSDictionary.class] || [journal count] != 2 || ![journal[@"schema"] isEqual:SSPreparationSchema] ||
        !SSObservationInteger(record[@"attempts"]) || [record[@"attempts"] unsignedIntegerValue] == 0 ||
        [record[@"attempts"] unsignedIntegerValue] > SSPreparationAttempts ||
        !SSBindingValid(binding) || ![record[@"binding"] isEqual:binding] ||
        ![record[@"state"] isEqual:SSPreparationReady] || record[@"ownership"] || !ValidTerminalRecord(record) ||
        !StrictCapture(record[@"source"], YES) || !StrictCapture(record[@"target"], YES) ||
        !StrictCapture(record[@"candidate"], YES) || !StrictCapture(record[@"directory"], NO) ||
        ![[record[@"directory"][@"path"] lastPathComponent] hasPrefix:SSPreparationPrefix] ||
        ![record[@"candidate"][@"path"] isEqual:[record[@"directory"][@"path"] stringByAppendingPathComponent:[source.path lastPathComponent]]] ||
        !target.isFileURL) { Fail(error, ESTALE); return nil; }
    NSDictionary *missing = allowMissingCandidate ? MissingPreparation(record, source, target, YES) : nil;
    if (missing) return @{@"qualification":qualification, @"journal":observed[@"snapshot"], @"missingCandidate":missing};
    if (![Capture(target.path, YES) isEqual:record[@"target"]] || !PreparedFilesMatch(record, source, error)) {
        Fail(error, ESTALE); return nil;
    }
    return @{@"qualification":qualification, @"journal":observed[@"snapshot"]};
}
static BOOL CancelMissingPreparation(NSURL *source, NSURL *target, NSDictionary *binding, NSDictionary *snapshot, NSError **error) {
    NSDictionary *journal = SSObservationReadAt(SSPreparationFD, SSPreparationJournal, SSPreparationMaximumBytes, YES, NO, error);
    NSDictionary *scope = MissingPreparation(SSPreparationRecord, source, target, YES);
    if (![journal[@"snapshot"] isEqual:snapshot[@"journal"]] ||
        ![scope isEqual:snapshot[@"missingCandidate"]] || SSCleanupKnownRequest(source)) return Fail(error, ESTALE);
    NSDictionary *prior = SSPreparationRecord[@"failure"];
    if (prior && !BoundMissingCancellation(SSPreparationRecord)) return Fail(error, ESTALE);
    NSString *previousDigest = prior[@"previousReceipt"];
    if (!prior || ![scope[@"directory"] isEqual:SSPreparationRecord[@"directory"]] ||
        ![scope[@"source"] isEqual:SSPreparationRecord[@"source"]] || ![scope[@"target"] isEqual:SSPreparationRecord[@"target"]]) {
        // A later remount may interrupt a preceding rebind. Retain the digest of the actual
        // receipt, checked against either the old publication or its already pinned predecessor.
        if (prior && !SSReadinessCapturePredecessor(source, prior[@"publication"], prior[@"previousReceipt"],
            &previousDigest, error)) return NO;
        // Fence the old request and publish its terminal evidence in one journal write.
        // There is no candidate to move, restore or delete.
        NSMutableDictionary *before = SSPreparationRecord;
        SSPreparationRecord = [before mutableCopy];
        for (NSString *key in @[@"source", @"target", @"directory"]) SSPreparationRecord[key] = scope[key];
        NSMutableDictionary *failure = [@{@"target":scope[@"target"], @"code":@(ECANCELED)} mutableCopy];
        if (previousDigest) failure[@"previousReceipt"] = previousDigest;
        SSPreparationRecord[@"failure"] = failure;
        NSDictionary *publication = TerminalPublication(SSPreparationRecord);
        if (publication) failure[@"publication"] = publication;
        if (!publication || !Save(error)) {
            SSPreparationRecord = before;
            return publication ? NO : Fail(error, ESTALE);
        }
    }
    if (![scope isEqual:MissingPreparation(SSPreparationRecord, source, target, NO)]) return Fail(error, ESTALE);
    return SSReadinessRepublishCancellation(source, target, binding, scope[@"source"], scope[@"target"], previousDigest, error);
}
BOOL SSPreparationAbandonScopeMatches(NSDictionary *previous, NSDictionary *current) {
    if (!previous || !current) return NO;
    if ([previous isEqual:current]) return YES;
    // Only a separately qualified missing copy can extend the same journal and lock proof.
    if (previous[@"missingCandidate"] || !current[@"missingCandidate"]) return NO;
    NSMutableDictionary *journalAndLockScope = [current mutableCopy];
    [journalAndLockScope removeObjectForKey:@"missingCandidate"];
    return [previous isEqual:journalAndLockScope];
}
BOOL SSPreparationAbandon(NSURL *source, NSURL *target, NSDictionary *binding,
    NSDictionary *snapshot, SSPreparationActivity (^activity)(void), NSDictionary *(^verify)(NSError **), NSError **error) {
    if (SSPreparationCloseUncertain) return Fail(error, SSPreparationUncertaintyCode());
    if (SSPreparationReadOnly || SSPreparationFD < 0 || !activity || !verify) return Fail(error, EBADF);
    NSDictionary *cleanup = SSCleanupIdleMaintenanceSnapshot(error);
    if (!cleanup) return NO;
    NSDictionary *qualification = SSObservationDirectorySnapshot(SSPreparationFD, SSPreparationLockFD, SSPreparationLock, SSPreparationObservedDirectory, error);
    if (!qualification) return NO;
    if (activity() != SSPreparationActivityAbsent) return Fail(error, EBUSY);
    if (!SSBindingValid(binding) || ![binding isEqual:SSPreparationRecord[@"binding"]] ||
        ![SSPreparationRecord[@"state"] isEqual:SSPreparationReady]) return Fail(error, ESTALE);
    NSDictionary *current = verify(error);
    if (!current) return NO;
    if (!SSPreparationAbandonScopeMatches(snapshot, current) || ![qualification isEqual:current[@"qualification"]] ||
        activity() != SSPreparationActivityAbsent ||
        ![qualification isEqual:SSObservationDirectorySnapshot(SSPreparationFD, SSPreparationLockFD, SSPreparationLock, SSPreparationObservedDirectory, error)] ||
        ![cleanup isEqual:SSCleanupIdleMaintenanceSnapshot(error)]) return Fail(error, ESTALE);
    // A durable cancellation is consumed by the same successor protocol as
    // normal termination. Preserve the native request and never relaunch it.
    if (current[@"missingCandidate"]) return CancelMissingPreparation(source, target, binding, current, error);
    if (![Capture(source.path, YES) isEqual:SSPreparationRecord[@"source"]] ||
        ![Capture(target.path, YES) isEqual:SSPreparationRecord[@"target"]]) return Fail(error, ESTALE);
    if (!SSPreparationRecord[@"failure"] &&
        !SSPreparationRecordFailure(source, target, binding, ECANCELED, error)) return NO;
    return SSPreparationFinishFailure(source, target, binding, NO, nil, nil, error);
}
BOOL SSPreparationRetire(NSURL *sourceURL, NSURL *targetURL, NSError **error) {
    if (SSPreparationCloseUncertain) return Fail(error, SSPreparationUncertaintyCode());
    if (SSPreparationReadOnly) return Fail(error, EROFS);
    if (SSPreparationFD < 0) return Fail(error, EBADF);
    if (SSPreparationRecord[@"failure"]) return Fail(error, ECANCELED);
  if (!sourceURL.isFileURL || !targetURL.isFileURL) return Fail(error, EINVAL);
  if (!SSPreparationRecord) return YES;
  NSDictionary *source = Capture(sourceURL.path, YES);
  if (!source) return Fail(error, errno);
  NSDictionary *target = Capture(targetURL.path, YES);
  if (!target) return Fail(error, errno);
  NSDictionary *candidate = SSPreparationRecord[@"candidate"];
  NSString *originalTarget = SSPreparationRecord[@"target"][@"path"];
  NSString *renamedTarget = [originalTarget.stringByDeletingLastPathComponent stringByAppendingPathComponent:[source[@"path"] lastPathComponent]];
  if (![SSPreparationRecord[@"state"] isEqual:SSPreparationReady] ||
      ![source isEqual:SSPreparationRecord[@"source"]] ||
      (![target[@"path"] isEqual:originalTarget] && ![target[@"path"] isEqual:renamedTarget]) ||
      ![target[@"parent"] isEqual:SSPreparationRecord[@"target"][@"parent"]]) return Fail(error, ESTALE);
  BOOL renamed = [target[@"item"] isEqual:candidate[@"item"]] && [target[@"contents"] isEqual:candidate[@"contents"]];
  if (!renamed && (SSPreparationRecord[@"ownership"] ||
      !SSCleanupConfirmsCopiedCandidate(source, candidate, target, originalTarget))) return Fail(error, ESTALE);
  if (!DiscardRebuildDirectory(source, target, NO, error)) return NO;
  NSMutableDictionary *record = SSPreparationRecord;
  SSPreparationRecord = nil;
  if (!Save(error)) { SSPreparationRecord = record; return NO; }
  NSLog(@"[shipit-preparation] event=retired");
  return YES;
}
