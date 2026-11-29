#import "successor.h"
#import "SQRLUpdater.h"
#import "SQRLShipItRequest.h"
#import "binding.h"
#import "readiness.h"
#import "observation.h"
#import "SQRLShipItLauncher.h"
#import <AppKit/AppKit.h>
#import <ReactiveObjC/ReactiveObjC.h>
#include <errno.h>
#include <copyfile.h>

@interface SQRLUpdater (SSSuccessorSupport)
- (RACSignal *)ss_authorizeRelaunch;
- (RACSignal *)shipItStateURL;
- (SQRLShipItRequest *)scholarseedRequest;
@end

static const NSUInteger SSGrantRequestLimit = 64 * 1024;
static const char *SSGrantDraft = ".scholarseed-grant-next";

static BOOL SSGrantFileUnchanged(int directory, const char *name, const struct stat *original, NSError **error) {
  struct stat current;
  if (fstatat(directory, name, &current, AT_SYMLINK_NOFOLLOW) != 0) return SSObservationFail(error, errno);
  BOOL same = original->st_dev == current.st_dev && original->st_ino == current.st_ino &&
    original->st_size == current.st_size && original->st_mode == current.st_mode && current.st_nlink == 1 &&
    original->st_uid == current.st_uid && original->st_gid == current.st_gid &&
    original->st_ctimespec.tv_sec == current.st_ctimespec.tv_sec && original->st_ctimespec.tv_nsec == current.st_ctimespec.tv_nsec &&
    original->st_mtimespec.tv_sec == current.st_mtimespec.tv_sec && original->st_mtimespec.tv_nsec == current.st_mtimespec.tv_nsec;
  return same || SSObservationFail(error, ESTALE);
}

// A crashed coordinator can leave only this one draft. Reclaim it while holding
// its inode lock and the same coordination claim used for publication.
static BOOL SSRemoveGrantDraft(int directory, NSError **error) {
  struct stat named;
  if (fstatat(directory, SSGrantDraft, &named, AT_SYMLINK_NOFOLLOW) != 0) return errno == ENOENT || SSObservationFail(error, errno);
  if (!S_ISREG(named.st_mode)) return SSObservationFail(error, ESTALE);
  int fd = openat(directory, SSGrantDraft, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_EXLOCK | O_CLOEXEC);
  if (fd < 0) return errno == ENOENT || SSObservationFail(error, errno);
  struct stat held;
  int code = 0;
  if (fstat(fd, &held) != 0) code = errno;
  else if (!S_ISREG(held.st_mode) || held.st_dev != named.st_dev || held.st_ino != named.st_ino ||
      held.st_uid != geteuid() || held.st_nlink != 1 ||
      (held.st_mode & (S_IWGRP | S_IWOTH)) || held.st_size < 0 || held.st_size > (off_t)SSGrantRequestLimit) code = ESTALE;
  else if (!SSGrantFileUnchanged(directory, SSGrantDraft, &held, NULL)) code = errno;
  else if (unlinkat(directory, SSGrantDraft, 0) != 0) code = errno;
  if (close(fd) != 0 && !code) code = errno;
  return !code || SSObservationFail(error, code);
}

// The coordinator serializes Squirrel writers for this slot. Stage and flush all
// bytes before calling Desktop, so admission only authorizes the final rename.
static BOOL SSPublishGrant(NSURL *url, NSDictionary *expected, NSData *bytes, BOOL (^admit)(NSError **), NSError **error) {
  if (bytes.length > SSGrantRequestLimit) return SSObservationFail(error, EFBIG);
  NSString *name = url.lastPathComponent;
  int directory = SSObservationOpenDirectory(url.URLByDeletingLastPathComponent.path);
  if (directory < 0) return SSObservationFail(error, errno);
  int source = -1, draft = -1;
  BOOL published = NO;
  struct stat original, staged;
  @try {
    source = openat(directory, name.fileSystemRepresentation, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC);
    if (source < 0 || fstat(source, &original) != 0) return SSObservationFail(error, errno);
    if (!SSReadinessFileHasNoACL(source)) return SSObservationFail(error, errno ?: EPERM);
    NSDictionary *observed = SSObservationReadAt(directory, name, SSGrantRequestLimit, NO, NO, error);
    if (!observed) return NO;
    if (![expected isEqual:[NSJSONSerialization JSONObjectWithData:observed[@"data"] options:0 error:error]]) return SSObservationFail(error, ESTALE);
    if (!SSGrantFileUnchanged(directory, name.fileSystemRepresentation, &original, error)) return NO;
    if (!SSRemoveGrantDraft(directory, error)) return NO;
    draft = SSReadinessOpenPrivateDraft(directory, SSGrantDraft);
    if (draft < 0) return SSObservationFail(error, errno);
    for (NSUInteger offset = 0; offset < bytes.length;) {
      ssize_t count = write(draft, (const unsigned char *)bytes.bytes + offset, bytes.length - offset);
      if (count < 0 && errno == EINTR) continue;
      if (count <= 0) return SSObservationFail(error, count ? errno : EIO);
      offset += (NSUInteger)count;
    }
    // Keep the qualified request's mode and ownership on a draft created without ACL inheritance.
    if (fcopyfile(source, draft, NULL, COPYFILE_STAT) != 0)
      return SSObservationFail(error, errno);
    if (!SSReadinessFileHasNoACL(draft)) return SSObservationFail(error, errno ?: EPERM);
    if (fsync(draft) != 0 || fstat(draft, &staged) != 0) return SSObservationFail(error, errno);
    if (staged.st_uid != original.st_uid || staged.st_gid != original.st_gid || staged.st_mode != original.st_mode)
      return SSObservationFail(error, ESTALE);
    if (!SSGrantFileUnchanged(directory, name.fileSystemRepresentation, &original, error) ||
        !SSGrantFileUnchanged(directory, SSGrantDraft, &staged, error)) return NO;
    NSError *admissionError = nil;
    if (!admit(&admissionError)) {
      if (error) *error = admissionError ?: [NSError errorWithDomain:NSPOSIXErrorDomain code:ECANCELED userInfo:nil];
      return NO;
    }
    if (!SSGrantFileUnchanged(directory, name.fileSystemRepresentation, &original, error) ||
        !SSGrantFileUnchanged(directory, SSGrantDraft, &staged, error)) return NO;
    if (renameat(directory, SSGrantDraft, directory, name.fileSystemRepresentation) != 0)
      return SSObservationFail(error, errno);
    published = YES;
    if (fsync(directory) != 0) NSLog(@"[squirrel-grant] directory flush after committed grant failed: %d", errno);
    return YES;
  } @finally {
    if (draft >= 0) {
      if (!published && fstat(draft, &staged) == 0 && SSGrantFileUnchanged(directory, SSGrantDraft, &staged, NULL))
        unlinkat(directory, SSGrantDraft, 0);
      close(draft);
    }
    if (source >= 0) close(source);
    close(directory);
  }
}

static BOOL SSCommitGrant(SQRLUpdater *updater, NSDictionary *binding, BOOL (^admit)(void), NSError **error) {
  SQRLShipItRequest *prepared = updater.scholarseedRequest;
  if (!NSThread.isMainThread || !admit || !SSBindingValid(binding) || ![binding isEqual:prepared.binding] ||
      prepared.installationAuthorized || prepared.launchAfterInstallation) {
    if (error) *error = [NSError errorWithDomain:NSPOSIXErrorDomain code:ESTALE userInfo:nil];
    return NO;
  }
  NSDictionary *expected = [MTLJSONAdapter JSONDictionaryFromModel:(id<MTLJSONSerializing>)prepared error:error];
  if (!expected) return NO;
  NSMutableDictionary *grant = [expected mutableCopy];
  grant[@"installationAuthorized"] = @YES;
  grant[@"launchAfterInstallation"] = @YES;
  NSData *bytes = [NSJSONSerialization dataWithJSONObject:grant options:0 error:error];
  if (!bytes) return NO;
  NSError *stateError = nil;
  NSURL *state = [updater.shipItStateURL firstOrDefault:nil success:NULL error:&stateError];
  if (!state.isFileURL) {
    if (error) *error = stateError ?: [NSError errorWithDomain:NSPOSIXErrorDomain code:EINVAL userInfo:nil];
    return NO;
  }
  __block BOOL written = NO;
  __block NSError *failure = nil;
  NSFileCoordinator *coordinator = [[NSFileCoordinator alloc] initWithFilePresenter:nil];
  [coordinator coordinateWritingItemAtURL:state options:0 error:error byAccessor:^(NSURL *url) {
    if (!NSThread.isMainThread || ![url isEqual:state]) {
      failure = [NSError errorWithDomain:NSPOSIXErrorDomain code:ESTALE userInfo:nil];
      return;
    }
    written = SSPublishGrant(url, expected, bytes, ^BOOL(NSError **readinessError) {
      if (updater.scholarseedRequest != prepared) return SSObservationFail(readinessError, ESTALE);
      if (SSReadinessReadBound(prepared.updateBundleURL, prepared.targetBundleURL, binding, readinessError) != SSReadinessReady)
        return *readinessError ? NO : SSObservationFail(readinessError, ESTALE);
      return admit();
    }, &failure);
  }];
  if (!written && error && failure) *error = failure;
  return written;
}

@interface SSAlternateLauncher : SQRLShipItLauncher
@end

@implementation SSAlternateLauncher
+ (NSString *)shipItJobLabel {
  return [[super shipItJobLabel] stringByAppendingString:@".next"];
}
@end

@interface SSSuccessorUpdater : SQRLUpdater <SSSuccessor>
@property (nonatomic) BOOL alternate;
@property (nonatomic) BOOL checking;
@property (nonatomic) BOOL ready;
@property (nonatomic, copy) void (^completion)(NSError *);
@end

// Accessed only on the AppKit main thread. A disposed check retains its slot
// until completion because RACCommand may continue doing work without a subscriber.
static SSSuccessorUpdater *SSSuccessors[2];

@implementation SSSuccessorUpdater
- (Class)ss_launcherClass {
  return self.alternate ? SSAlternateLauncher.class : SQRLShipItLauncher.class;
}

- (void)finishCheck:(NSError *)error {
  self.checking = NO;
  void (^completion)(NSError *) = self.completion;
  self.completion = nil;
  if (!completion) {
    SSSuccessors[self.alternate] = nil;
    return;
  }
  self.ready = !error;
  completion(error);
}

- (void)beginCheck {
  if (!self.completion) {
    [self finishCheck:nil];
    return;
  }
  __block BOOL downloaded = NO;
  [[[self.checkForUpdatesCommand execute:nil] deliverOn:RACScheduler.mainThreadScheduler]
    subscribeNext:^(id update) {
      downloaded = update != nil;
    } error:^(NSError *error) {
      [self finishCheck:error];
    } completed:^{
      BOOL ready = downloaded && self.state == SQRLUpdaterStateAwaitingRelaunch;
      [self finishCheck:ready ? nil : [NSError errorWithDomain:NSPOSIXErrorDomain code:ENODATA userInfo:nil]];
    }];
}

- (BOOL)ss_installSuccessor:(NSError **)error {
  if (!NSThread.isMainThread || !NSApp || !self.ready || SSSuccessors[self.alternate] != self) {
    if (error) *error = [NSError errorWithDomain:NSPOSIXErrorDomain code:ESTALE userInfo:nil];
    return NO;
  }
  // The original request read, bound readiness check and coordinated grant write
  // complete before asking AppKit to quit. Report grant failures to the caller.
  if (![[self ss_authorizeRelaunch] waitUntilCompleted:error]) return NO;
  self.ready = NO;
  [NSApp terminate:self];
  return YES;
}

- (BOOL)ss_commitSuccessor:(NSDictionary *)binding admit:(BOOL (^)(void))admit error:(NSError **)error {
  if (!NSThread.isMainThread || !self.ready || SSSuccessors[self.alternate] != self) {
    if (error) *error = [NSError errorWithDomain:NSPOSIXErrorDomain code:ESTALE userInfo:nil];
    return NO;
  }
  if (!SSCommitGrant(self, binding, admit, error)) return NO;
  self.ready = NO;
  return YES;
}

- (void)ss_disposeSuccessor {
  if (!NSThread.isMainThread || SSSuccessors[self.alternate] != self) return;
  self.completion = nil;
  self.ready = NO;
  if (!self.checking) SSSuccessors[self.alternate] = nil;
}
@end

@interface SQRLUpdater (SSSuccessorFactory) <SSSuccessorFactory>
@end

static id<SSSuccessor> SSPrepareFeed(NSURL *feed, BOOL alternate, BOOL interactive, void (^completion)(NSError *)) {
  if (!NSThread.isMainThread || !completion || SSSuccessors[alternate]) return nil;
  // Accept only the capability URL emitted by squirrelFeed.
  NSString *address = feed.absoluteString;
  if (!address.length || [address rangeOfString:@"^http://127\\.0\\.0\\.1:[1-9][0-9]{0,4}/[a-f0-9]{64}/feed$"
                                  options:NSRegularExpressionSearch].length != address.length ||
      feed.port.unsignedIntegerValue > UINT16_MAX) return nil;
  NSMutableURLRequest *request = [NSMutableURLRequest requestWithURL:feed];
  if (interactive) [request setValue:SSUpdateInteractionAllowed forHTTPHeaderField:SSUpdateInteractionHeader];
  SSSuccessorUpdater *updater = [[SSSuccessorUpdater alloc] initWithUpdateRequest:[request copy]];
  if (!updater) return nil;
  updater.alternate = alternate;
  updater.completion = completion;
  updater.checking = YES;
  SSSuccessors[alternate] = updater;
  dispatch_async(dispatch_get_main_queue(), ^{ [updater beginCheck]; });
  return updater;
}

// Electron owns this instance. A standby, including one reusing the primary slot,
// must never replace the original Electron updater in this registration.
static __weak SQRLUpdater *SSPrimaryUpdater;
void SSRememberPrimaryUpdater(id updater) {
  if (![updater isKindOfClass:SQRLUpdater.class] || [updater isKindOfClass:SSSuccessorUpdater.class]) return;
  @synchronized (SQRLUpdater.class) { SSPrimaryUpdater = updater; }
}

@implementation SQRLUpdater (SSSuccessorFactory)
+ (BOOL)ss_commitPrimary:(NSDictionary *)binding admit:(BOOL (^)(void))admit error:(NSError **)error {
  if (!admit) return SSObservationFail(error, ESTALE);
  SQRLUpdater *updater;
  @synchronized (SQRLUpdater.class) { updater = SSPrimaryUpdater; }
  return SSCommitGrant(updater, binding, ^BOOL {
    @synchronized (SQRLUpdater.class) { return SSPrimaryUpdater == updater && admit(); }
  }, error);
}
+ (id<SSSuccessor>)ss_prepareSuccessor:(NSURL *)feed alternate:(BOOL)alternate
                            completion:(void (^)(NSError *))completion {
  return SSPrepareFeed(feed, alternate, NO, completion);
}
+ (id<SSSuccessor>)ss_prepareInteractiveSuccessor:(NSURL *)feed alternate:(BOOL)alternate
                                       completion:(void (^)(NSError *))completion {
  return SSPrepareFeed(feed, alternate, YES, completion);
}
@end
