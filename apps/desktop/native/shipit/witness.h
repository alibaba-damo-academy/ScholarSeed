#import <Foundation/Foundation.h>
#import "binding.h"
#import "observation.h"
#import "preparation.h"
#include <poll.h>
#include <sys/file.h>
#include <sys/socket.h>
#include <sys/un.h>

// A client receives a bound observation from a waiting helper. The helper never reads
// commands, paths or authorization data from a connection.
static const int SSWitnessTimeoutMS = 150;
static const int SSWitnessBacklog = 4;
static inline NSData *SSWitnessDigest(NSDictionary *scope) {
    if (scope.count != 4 || !SSBindingValid(scope[@"binding"]) || !SSBindingHex(scope[@"preparation"], 64) ||
        ![scope[@"source"] isKindOfClass:NSDictionary.class] ||
        ![scope[@"target"] isKindOfClass:NSDictionary.class]) return nil;
    NSData *bytes = [NSJSONSerialization dataWithJSONObject:scope options:NSJSONWritingSortedKeys error:NULL];
    return bytes ? [SSObservationDigest(bytes) dataUsingEncoding:NSASCIIStringEncoding] : nil;
}

static inline BOOL SSWitnessAddress(NSString *directory, NSDictionary *scope, struct sockaddr_un *address) {
    NSString *request = scope[@"binding"][@"requestId"];
    if (!SSBindingHex(request, 64)) return NO;
    address->sun_family = AF_UNIX;
    address->sun_len = sizeof(*address);
    int length = snprintf(address->sun_path, sizeof(address->sun_path), "%s/%s", directory.fileSystemRepresentation, request.UTF8String);
    return length > 0 && (size_t)length < sizeof(address->sun_path);
}

static inline int SSWitnessSocket(void) {
    int fd = socket(AF_UNIX, SOCK_STREAM, 0);
    if (fd >= 0 && (fcntl(fd, F_SETFD, FD_CLOEXEC) < 0 || fcntl(fd, F_SETFL, O_NONBLOCK) < 0)) {
        int code = errno; close(fd); errno = code; return -1;
    }
    return fd;
}

static inline BOOL SSWitnessPoll(int fd, short events) {
    struct pollfd descriptor = {.fd = fd, .events = events};
    return poll(&descriptor, 1, SSWitnessTimeoutMS) == 1 && (descriptor.revents & events);
}

// Keep the original ready digest for older clients. A denial uses a different
// digest over the same pinned scope; no response is evidence of neither result.
static inline NSData *SSWitnessDenial(NSData *readyDigest) {
    return [SSObservationDigest(readyDigest) dataUsingEncoding:NSASCIIStringEncoding];
}

static inline SSPreparationProof SSWitnessQuery(NSString *directory, NSDictionary *scope, uid_t helperUID) {
    NSData *expected = SSWitnessDigest(scope);
    struct sockaddr_un address = {0};
    if (!expected || !SSWitnessAddress(directory, scope, &address)) return SSPreparationProofUnavailable;
    int fd = SSWitnessSocket();
    if (fd < 0) return SSPreparationProofUnavailable;
    int connected = connect(fd, (const struct sockaddr *)&address, sizeof(address));
    int error = 0;
    socklen_t length = sizeof(error);
    BOOL reachable = connected == 0 || (errno == EINPROGRESS && SSWitnessPoll(fd, POLLOUT) &&
        getsockopt(fd, SOL_SOCKET, SO_ERROR, &error, &length) == 0 && !error);
    uid_t uid;
    gid_t gid;
    unsigned char bytes[CC_SHA256_DIGEST_LENGTH * 2];
    SSPreparationProof proof = SSPreparationProofUnavailable;
    if (reachable && getpeereid(fd, &uid, &gid) == 0 && uid == helperUID &&
        SSWitnessPoll(fd, POLLIN) && recv(fd, bytes, sizeof(bytes), 0) == sizeof(bytes)) {
        NSData *response = [NSData dataWithBytes:bytes length:sizeof(bytes)];
        if ([response isEqualToData:expected]) proof = SSPreparationProofReady;
        else if ([response isEqualToData:SSWitnessDenial(expected)]) proof = SSPreparationProofInvalid;
    }
    return close(fd) == 0 ? proof : SSPreparationProofUnavailable;
}

// The preparation lock serializes the journal. This short-lived lock separately
// serializes bind, stale socket reclamation and listen across helper instances.
static inline int SSWitnessLock(NSString *directory) {
    BOOL created = mkdir(directory.fileSystemRepresentation, 0711) == 0;
    if (!created && errno != EEXIST) return -1;
    int fd = open(directory.fileSystemRepresentation, O_DIRECTORY | O_RDONLY | O_NOFOLLOW | O_CLOEXEC);
    if (fd < 0) return -1;
    struct stat info;
    int code = 0;
    if (fstat(fd, &info) != 0) code = errno;
    else if (!S_ISDIR(info.st_mode) || info.st_uid != geteuid() ||
        (!created && (info.st_mode & ALLPERMS) != 0711)) code = EPERM;
    else if (flock(fd, LOCK_EX | LOCK_NB) != 0 || (created && fchmod(fd, 0711) != 0)) code = errno;
    if (!code) return fd;
    close(fd); errno = code; return -1;
}

static inline BOOL SSWitnessBind(int fd, int directory, const char *name, const struct sockaddr_un *address) {
    if (bind(fd, (const struct sockaddr *)address, sizeof(*address)) == 0) return YES;
    if (errno != EADDRINUSE) return NO;
    struct stat previous, current;
    if (fstatat(directory, name, &previous, AT_SYMLINK_NOFOLLOW) != 0 ||
        !S_ISSOCK(previous.st_mode) || previous.st_uid != geteuid() || previous.st_nlink != 1) return NO;
    int probe = SSWitnessSocket();
    if (probe < 0) return NO;
    BOOL stale = connect(probe, (const struct sockaddr *)address, sizeof(*address)) != 0 && errno == ECONNREFUSED;
    close(probe);
    if (!stale || fstatat(directory, name, &current, AT_SYMLINK_NOFOLLOW) != 0 ||
        current.st_dev != previous.st_dev || current.st_ino != previous.st_ino) { errno = EADDRINUSE; return NO; }
    return unlinkat(directory, name, 0) == 0 && bind(fd, (const struct sockaddr *)address, sizeof(*address)) == 0;
}

static inline dispatch_block_t SSWitnessServe(NSString *directory, NSDictionary *scope, uid_t clientUID,
    SSPreparationProof (^verify)(void), NSError **error) {
    NSData *response = SSWitnessDigest(scope);
    struct sockaddr_un address = {0};
    if (!response || !SSWitnessAddress(directory, scope, &address)) {
        SSObservationFail(error, EINVAL); return nil;
    }
    NSData *denial = SSWitnessDenial(response);
    int owner = SSWitnessLock(directory);
    if (owner < 0) { SSObservationFail(error, errno); return nil; }
    int fd = SSWitnessSocket();
    NSString *name = scope[@"binding"][@"requestId"];
    if (fd < 0 || !SSWitnessBind(fd, owner, name.UTF8String, &address)) {
        int code = errno; if (fd >= 0) close(fd); close(owner); SSObservationFail(error, code); return nil;
    }
    dispatch_queue_t queue = dispatch_queue_create("org.scholarseed.shipit.readiness", DISPATCH_QUEUE_SERIAL);
    dispatch_source_t server = nil;
    if (!fchmodat(owner, name.UTF8String, 0622, AT_SYMLINK_NOFOLLOW) && !listen(fd, SSWitnessBacklog))
        server = dispatch_source_create(DISPATCH_SOURCE_TYPE_READ, fd, 0, queue);
    if (!server) {
        int code = errno ?: EIO; unlinkat(owner, name.UTF8String, 0); close(owner); close(fd); SSObservationFail(error, code); return nil;
    }
    flock(owner, LOCK_UN);
    __block BOOL active = YES;
    dispatch_source_set_event_handler(server, ^{
        int client = accept(fd, NULL, NULL);
        if (client < 0) return;
        uid_t uid;
        gid_t gid;
        int noSignal = 1;
        if (active && fcntl(client, F_SETFD, FD_CLOEXEC) == 0 &&
            !setsockopt(client, SOL_SOCKET, SO_NOSIGPIPE, &noSignal, sizeof(noSignal)) &&
            !getpeereid(client, &uid, &gid) && uid == clientUID) {
            SSPreparationProof proof = verify();
            NSData *reply = proof == SSPreparationProofReady ? response :
                proof == SSPreparationProofInvalid ? denial : nil;
            if (reply) (void)send(client, reply.bytes, reply.length, MSG_DONTWAIT);
        }
        close(client);
    });
    dispatch_source_set_cancel_handler(server, ^{ close(fd); close(owner); });
    dispatch_resume(server);
    return ^{
        dispatch_sync(queue, ^{
            if (!active) return;
            active = NO;
            unlinkat(owner, name.UTF8String, 0);
            dispatch_source_cancel(server);
        });
    };
}
