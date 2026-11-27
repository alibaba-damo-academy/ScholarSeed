#ifndef SCHOLARSEED_DIRECTORY_H
#define SCHOLARSEED_DIRECTORY_H
#include <stdbool.h>
#include <stdint.h>
#include <stddef.h>
#ifdef _WIN32
#include <windows.h>
typedef HANDLE file_handle;
#define INVALID_FILE INVALID_HANDLE_VALUE
#else
typedef int file_handle;
#define INVALID_FILE (-1)
#endif

struct directory;
/* PRIVATE denotes product records: Windows access is decided by the OS.
   INSTALLATION retains execution ACL qualification; Darwin PRIVATE is unchanged. */
enum directory_role { DIRECTORY_PRIVATE, DIRECTORY_PROJECT, DIRECTORY_INSTALLATION };
#define DIRECTORY_IDENTITY_BYTES 96
#define DIRECTORY_READ_LIMIT (1024 * 1024)
#define DIRECTORY_COPY_LIMIT (512U * 1024 * 1024)
#define DIRECTORY_RECORD_LIMIT 4096
#define DIRECTORY_NAME_BYTES 128
struct directory_record {
  char name[DIRECTORY_NAME_BYTES + 1];
  unsigned char *data;
  size_t length;
};
struct directory_records {
  struct directory_record *items;
  size_t count;
};
struct directory_error {
  const char *code;
  uint32_t system;
#ifndef _WIN32
  /* Original identity errno when system reports the subsequent volume query failure. */
  uint32_t identity_system;
#endif
  /* Raw NTSTATUS before Win32 mapping; 0 when unavailable. Several NTSTATUS values
     collapse to one Win32 code, so occupancy and permission loss stay separable. */
  int32_t native_status;
  const char *permission_reason;
  uint32_t permission_mask;
  int permission_index, permission_scope;
};
struct directory_reclamation {
  uint32_t removed;
  bool busy;
  bool retained;
};

/* Existing-only collection, fenced by the permanent identity admission-a.
   ERR_LEASE_RELEASE leaves remaining handles alive until process death. */
bool directory_reclaim(struct directory *directory, const char *identity,
                       struct directory_reclamation *result, struct directory_error *error);

struct directory *directory_open_role(const char *path, bool create, enum directory_role role, struct directory_error *error);
struct directory *directory_open(const char *path, bool create, struct directory_error *error);
struct directory *directory_pin_child(struct directory *parent, const char *name, struct directory_error *error);
file_handle directory_file(struct directory *directory, const char *name, struct directory_error *error);
file_handle directory_bound_file(struct directory *directory, const char *name,
                                 const char *identity, struct directory_error *error);
bool directory_file_identity(file_handle file, char *identity, struct directory_error *error);
#ifndef _WIN32
bool directory_named_file_identity(struct directory *directory, const char *name,
                                           const char *expected, bool persistent,
                                           char identity[DIRECTORY_IDENTITY_BYTES],
                                           struct directory_error *error);
#endif
/* Exclusive lock on the pinned directory itself, for legacy-writer compatibility.
   Darwin only; Windows has no legacy directory-flock writer to exclude. */
file_handle directory_lock_self(struct directory *directory, struct directory_error *error);
/* Single staged slot for directory_replace. The caller's exclusive record lock
   makes any existing staged record a crashed writer's orphan, so residue is
   bounded to one file and no random name generator is needed. */
#define DIRECTORY_REPLACE_STAGED "replace-staged"
/* Atomically replace one leaf with the supplied bytes, relative to the pinned
   directory. Once the rename lands, no pathname deletion or overwrite follows:
   a later sync failure is reported as ERR_LEASE_SYNC (result uncertain). */
bool directory_replace(struct directory *directory, const char *name, const unsigned char *buffer,
                       size_t length, struct directory_error *error);
bool directory_read(struct directory *directory, const char *name, unsigned char *buffer,
                    size_t limit, size_t *length, bool *missing, struct directory_error *error);
/* Caller holds the shared namespace guard against every cooperating mutator.
   This bounded inventory is not an OS snapshot. limit bounds total payload too. */
bool directory_list(struct directory *directory, size_t entries, size_t limit,
                    struct directory_records *records, struct directory_error *error);
void directory_records_free(struct directory_records *records);
bool directory_create(struct directory *directory, const char *name, const unsigned char *buffer,
                      size_t length, struct directory_error *error);
/* Synchronously hand off one regular leaf across distinct pinned PRIVATE roots.
   limit bounds total bytes. Publish only after validating the complete staging
   file, without replacing the destination. ERR_LEASE_SYNC after publication
   forbids rollback or retry. A failed Darwin stage stays under the lease-owned
   temporary root for retirement; never unlink a potentially rebound pathname. */
bool directory_copy(struct directory *source, struct directory *destination, const char *name,
                    uint64_t limit, struct directory_error *error);
bool directory_consume(struct directory *directory, const char *name, const unsigned char *expected,
                       size_t length, uint64_t device, uint64_t inode, struct directory_error *error);
#ifdef __APPLE__
bool directory_replace_project(struct directory *directory, const char *name,
                               const unsigned char *expected, size_t expected_length,
                               const unsigned char *next, size_t next_length,
                               struct directory_error *error);
bool directory_prune_lock_only(struct directory *directory, const char *name, bool *removed,
                               struct directory_error *error);
#endif
bool directory_child(struct directory *directory, const char *name,
                     char identity[DIRECTORY_IDENTITY_BYTES], struct directory_error *error);
const char *directory_identity(struct directory *directory);
#ifndef _WIN32
/* Cross-boot identity, read from the admitted directory handle, never a path lookup. */
bool directory_persistent_identity(struct directory *directory,
                                   char identity[DIRECTORY_IDENTITY_BYTES],
                                   struct directory_error *error);
#endif
size_t directory_depth(struct directory *directory);
const char *directory_ancestor(struct directory *directory, size_t index);
uint32_t directory_close(struct directory *directory);
#ifdef _WIN32
/* Caller holds exclusive maintenance for the pinned disposable cache root. */
bool directory_clear_cache(struct directory *directory, struct directory_error *error);
bool directory_publish_cache(struct directory *directory, const char *staged, const char *name,
                             struct directory_error *error);
bool directory_discard_cache_alias(struct directory *directory, const char *staged, const char *name,
                                   struct directory_error *error);
#endif
#endif
