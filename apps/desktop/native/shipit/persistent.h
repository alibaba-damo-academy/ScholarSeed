#ifndef SS_DARWIN_PERSISTENT_IDENTITY_H
#define SS_DARWIN_PERSISTENT_IDENTITY_H

#include <errno.h>
#include <inttypes.h>
#include <stdio.h>
#include <sys/attr.h>
#include <sys/stat.h>
#include <uuid/uuid.h>

enum { SSPersistentIdentityBytes = 96 };

// st_dev identifies the current mount. The UUID, inode and birth time identify
// the object across mounts without granting authority over a reused inode.
static inline int SSPersistentIdentity(int descriptor, const struct stat *info, char *identity, size_t capacity) {
  struct attrlist attributes = {.bitmapcount = ATTR_BIT_MAP_COUNT, .volattr = ATTR_VOL_INFO | ATTR_VOL_UUID};
  struct { uint32_t length; uuid_t uuid; } volume = {0};
  if (fgetattrlist(descriptor, &attributes, &volume, sizeof(volume), 0)) return -1;
  if (volume.length != sizeof(volume) || uuid_is_null(volume.uuid) || !info->st_ino ||
      info->st_birthtimespec.tv_sec <= 0 || info->st_birthtimespec.tv_nsec < 0 ||
      info->st_birthtimespec.tv_nsec >= 1000000000) return ENOTSUP;
  char uuid[33];
  for (size_t i = 0; i < sizeof(volume.uuid); i++) snprintf(uuid + i * 2, 3, "%02x", volume.uuid[i]);
  int length = snprintf(identity, capacity, "darwin:%s:%016" PRIx64 ":%016" PRIx64 ":%08" PRIx32,
      uuid, (uint64_t)info->st_ino, (uint64_t)info->st_birthtimespec.tv_sec, (uint32_t)info->st_birthtimespec.tv_nsec);
  return length >= 0 && (size_t)length < capacity ? 0 : EOVERFLOW;
}
#endif
