#ifndef SS_DARWIN_PERSISTENT_IDENTITY_H
#define SS_DARWIN_PERSISTENT_IDENTITY_H

#include <errno.h>
#include <inttypes.h>
#include <stdio.h>
#include <sys/attr.h>
#include <sys/stat.h>
#include <uuid/uuid.h>

#define SS_PERSISTENT_IDENTITY_PREFIX "darwin:"
// Include the separators, terminating NUL and two hex digits for each field byte.
enum {
  SSPersistentIdentityBytes = sizeof(SS_PERSISTENT_IDENTITY_PREFIX ":::") +
      2 * (sizeof(uuid_t) + 2 * sizeof(uint64_t) + sizeof(uint32_t))
};

static inline int SSPersistentVolumeError(int code) {
#if defined(EOPNOTSUPP) && EOPNOTSUPP != ENOTSUP
  if (code == EOPNOTSUPP) return ENOTSUP;
#endif
  return code ? code : EIO;
}

// st_dev identifies the current mount. The UUID, inode and birth time identify
// the object across mounts without granting authority over a reused inode.
static inline int SSReadPersistentIdentity(int descriptor, const struct stat *info, char *identity,
                                           size_t capacity, const char **operation, attrgroup_t *missingFields) {
  struct attrlist attributes = {.bitmapcount = ATTR_BIT_MAP_COUNT, .volattr = ATTR_VOL_INFO | ATTR_VOL_UUID};
  struct { uint32_t length; uuid_t uuid; } volume = {0};
  if (operation) *operation = "persistent-identity";
  if (missingFields) *missingFields = 0;
  struct timespec birth = info->st_birthtimespec;
  if (birth.tv_sec < 0 || birth.tv_nsec < 0 || birth.tv_nsec >= 1000000000 ||
      (!birth.tv_sec && birth.tv_nsec)) return EINVAL;
  attrgroup_t missing = (!info->st_ino ? ATTR_CMN_FILEID : 0) | (!birth.tv_sec ? ATTR_CMN_CRTIME : 0);
  if (missing) {
    if (missingFields) *missingFields = missing;
    return EINVAL;
  }
  if (fgetattrlist(descriptor, &attributes, &volume, sizeof(volume), 0)) {
    int code = errno;
    if (operation) *operation = "fgetattrlist";
    return SSPersistentVolumeError(code);
  }
  // getattrlist can omit an unsupported UUID, leaving only the byte count.
  if (volume.length == sizeof(volume.length)) return ENOTSUP;
  if (volume.length != sizeof(volume)) return EIO;
  if (uuid_is_null(volume.uuid)) return ENOTSUP;
  char uuid[2 * sizeof(volume.uuid) + 1];
  for (size_t i = 0; i < sizeof(volume.uuid); i++) snprintf(uuid + i * 2, 3, "%02x", volume.uuid[i]);
  int length = snprintf(identity, capacity, SS_PERSISTENT_IDENTITY_PREFIX "%s:%016" PRIx64 ":%016" PRIx64 ":%08" PRIx32,
      uuid, (uint64_t)info->st_ino, (uint64_t)info->st_birthtimespec.tv_sec, (uint32_t)info->st_birthtimespec.tv_nsec);
  return length >= 0 && (size_t)length < capacity ? 0 : EOVERFLOW;
}

static inline int SSPersistentIdentity(int descriptor, const struct stat *info, char *identity,
                                       size_t capacity, const char **operation) {
  return SSReadPersistentIdentity(descriptor, info, identity, capacity, operation, NULL);
}
#endif
