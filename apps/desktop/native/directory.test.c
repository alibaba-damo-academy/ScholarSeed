// Directory contracts with real OS handles and injected syscall failures.
// Substitution exists only in this test translation unit, never in lease.node.
#include <stdio.h>
#include <stdlib.h>
#include <errno.h>
#include <stdbool.h>
static bool capture_locks;
static size_t captured_count;
static bool zero_next_write;
#ifdef _WIN32
#include <windows.h>
static BOOL WINAPI zero_write(HANDLE file, LPCVOID bytes, DWORD length, LPDWORD written, LPOVERLAPPED overlap) {
  if (!zero_next_write) return WriteFile(file, bytes, length, written, overlap);
  zero_next_write = false;
  *written = 0;
  SetLastError(ERROR_SUCCESS);
  return TRUE;
}
#define WriteFile zero_write
static HANDLE captured_locks[8];
static BOOL WINAPI captured_lock(HANDLE file, DWORD flags, DWORD reserved, DWORD low, DWORD high, LPOVERLAPPED overlap) {
  BOOL result = LockFileEx(file, flags, reserved, low, high, overlap);
  if (result && capture_locks && captured_count < 8) captured_locks[captured_count++] = file;
  return result;
}
#define LockFileEx captured_lock
static size_t calls, fail_at;
static BOOL WINAPI interrupted_close(HANDLE handle) {
  BOOL result = CloseHandle(handle);
  if (++calls == fail_at) { SetLastError(ERROR_OPERATION_ABORTED); return FALSE; }
  return result;
}
#define CloseHandle interrupted_close
#else
#include <unistd.h>
#include <fcntl.h>
#include <sys/file.h>
#include <sys/stat.h>
#include <string.h>
#include <sys/attr.h>
struct volume_fixture {
  struct { uint32_t length; unsigned char bytes[16]; } uuid;
  struct { uint32_t length; vol_attributes_attr_t fields; } capabilities;
  int uuid_error, capability_error;
};
static struct volume_fixture *volume_fixture;

static int attribute_reply(void *buffer, size_t capacity, const void *reply, size_t size, int error) {
  // A fixture layout mismatch must fail the contract before copying any bytes.
  if (capacity < size) {
    fprintf(stderr, "volume attribute fixture needs %zu bytes, received %zu\n", size, capacity);
    exit(EXIT_FAILURE);
  }
  if (error) { errno = error; return -1; }
  memcpy(buffer, reply, size);
  return 0;
}

static int observed_volume_attributes(int fd, void *attrs, void *buffer, size_t size, unsigned int options) {
  struct attrlist *request = attrs;
  if (!volume_fixture) return fgetattrlist(fd, attrs, buffer, size, options);
  if (request->bitmapcount != ATTR_BIT_MAP_COUNT || request->reserved || request->commonattr ||
      request->dirattr || request->fileattr || request->forkattr || options) {
    fprintf(stderr, "unexpected volume attribute fixture request shape\n");
    exit(EXIT_FAILURE);
  }
  if (request->volattr == (ATTR_VOL_INFO | ATTR_VOL_UUID)) {
    return attribute_reply(buffer, size, &volume_fixture->uuid, sizeof(volume_fixture->uuid), volume_fixture->uuid_error);
  }
  if (request->volattr == (ATTR_VOL_INFO | ATTR_VOL_ATTRIBUTES)) {
    return attribute_reply(buffer, size, &volume_fixture->capabilities, sizeof(volume_fixture->capabilities),
                           volume_fixture->capability_error);
  }
  fprintf(stderr, "unexpected volume attributes 0x%x\n", request->volattr);
  exit(EXIT_FAILURE);
}
#define fgetattrlist observed_volume_attributes
static ssize_t zero_write(int file, const void *bytes, size_t length) {
  if (!zero_next_write) return write(file, bytes, length);
  zero_next_write = false;
  errno = 0;
  return 0;
}
#define write zero_write
static int open_fault, mkdir_fault;
static struct stat workspace_parent;
static bool fail_workspace_call(int parent, const char *name, int *fault) {
  if (!*fault || strcmp(name, "workspace")) return false;
  struct stat current;
  if (fstat(parent, &current) || current.st_dev != workspace_parent.st_dev ||
      current.st_ino != workspace_parent.st_ino) return false;
  errno = *fault;
  *fault = 0;
  return true;
}
#define openat(parent, name, ...) (fail_workspace_call(parent, name, &open_fault) ? -1 : openat(parent, name, __VA_ARGS__))
#define mkdirat(parent, name, mode) (fail_workspace_call(parent, name, &mkdir_fault) ? -1 : mkdirat(parent, name, mode))
static int captured_locks[8];
static int captured_lock(int file, int operation) {
  int result = flock(file, operation);
  if (!result && capture_locks && captured_count < 8) captured_locks[captured_count++] = file;
  return result;
}
#define flock captured_lock
static size_t calls, fail_at;
static int interrupted_close(int handle) {
  int result = close(handle);
  if (++calls == fail_at) { errno = EINTR; return -1; }
  return result;
}
#define close interrupted_close
#endif
#include "directory.c"

#ifndef _WIN32
static unsigned identity_rejection(const char *name, int fd, const struct stat *info,
                                   const char *expected, uint32_t system, uint32_t identity_system) {
  char identity[IDENTITY_BYTES];
  struct directory_error error = {0};
  bool accepted = persistent_file_identity(fd, info, identity, &error);
  if (!accepted && error.code && !strcmp(error.code, expected) &&
      error.system == system && error.identity_system == identity_system) return 0;
  const char *actual = accepted ? "accepted" : error.code;
  fprintf(stderr, "persistent identity [%s]: expected %s/%u/%u, got %s/%u/%u\n",
          name, expected, system, identity_system, actual ? actual : "unknown", error.system, error.identity_system);
  return 1;
}

static bool persistent_identity_contract(void) {
  int fd = open(".", O_RDONLY | O_DIRECTORY);
  if (fd < 0) {
    perror("persistent identity setup: open(.)");
    return false;
  }
  struct stat info;
  if (fstat(fd, &info)) {
    perror("persistent identity setup: fstat");
    close(fd);
    return false;
  }
  struct volume_fixture fixture = {0};
  fixture.uuid.length = sizeof(fixture.uuid);
  fixture.capabilities.length = sizeof(fixture.capabilities);
  fixture.capabilities.fields.validattr.commonattr = ATTR_CMN_FILEID | ATTR_CMN_CRTIME;
  for (size_t i = 0; i < sizeof(fixture.uuid.bytes); i++) fixture.uuid.bytes[i] = (unsigned char)(0xf0 + i);
  volume_fixture = &fixture;
  info.st_ino = UINT64_C(0x1020304050607080);
  info.st_birthtimespec = (struct timespec){.tv_sec = 0x12345678, .tv_nsec = 0x0a0b0c0d};
  struct directory_error error = {0};
  const char expected[] =
    "darwin:f0f1f2f3f4f5f6f7f8f9fafbfcfdfeff:1020304050607080:0000000012345678:0a0b0c0d";
  char identity[IDENTITY_BYTES];
  memset(identity, 0xff, sizeof(identity));
  unsigned failures = 0;
  if (!persistent_file_identity(fd, &info, identity, &error) || memcmp(identity, expected, sizeof(expected))) {
    fprintf(stderr, "persistent identity [valid identity]: expected canonical spelling\n");
    failures++;
  }
  if (SSPersistentVolumeError(0) != EIO ||
      SSPersistentIdentity(fd, &info, identity, sizeof(expected) - 1, NULL) != EOVERFLOW) {
    fprintf(stderr, "persistent identity: missing errno or insufficient capacity was not reported\n");
    failures++;
  }

  const char *native = "ERR_LEASE_NATIVE", *unsupported = "ERR_LEASE_UNSUPPORTED";
  const struct { const char *name; int error; const char *code; uint32_t system; } uuid_failures[] = {
    {"UUID I/O failure", EIO, native, EIO}, {"UUID invalid argument", EINVAL, native, EINVAL},
    {"UUID unsupported", ENOTSUP, unsupported, 0},
#if defined(EOPNOTSUPP) && EOPNOTSUPP != ENOTSUP
    {"UUID operation unsupported", EOPNOTSUPP, unsupported, 0},
#endif
  };
  for (size_t i = 0; i < sizeof(uuid_failures) / sizeof(uuid_failures[0]); i++) {
    fixture.uuid_error = uuid_failures[i].error;
    failures += identity_rejection(uuid_failures[i].name, fd, &info, uuid_failures[i].code, uuid_failures[i].system, 0);
  }
  fixture.uuid_error = 0;
  fixture.uuid.length = sizeof(uint32_t);
  failures += identity_rejection("omitted UUID", fd, &info, unsupported, 0, 0);
  fixture.uuid.length++;
  failures += identity_rejection("truncated UUID", fd, &info, native, EIO, 0);
  fixture.uuid.length = sizeof(fixture.uuid);
  memset(fixture.uuid.bytes, 0, sizeof(fixture.uuid.bytes));
  failures += identity_rejection("nil UUID", fd, &info, unsupported, 0, 0);

  info.st_birthtimespec = (struct timespec){0};
  failures += identity_rejection("missing supported birth time", fd, &info, native, EINVAL, 0);
  fixture.capabilities.fields.validattr.commonattr = ATTR_CMN_FILEID;
  failures += identity_rejection("unsupported birth time", fd, &info, unsupported, 0, 0);
  fixture.capability_error = EIO;
  failures += identity_rejection("volume query I/O failure", fd, &info, native, EIO, EINVAL);
  fixture.capability_error = ENOTSUP;
  failures += identity_rejection("volume query unsupported", fd, &info, native, ENOTSUP, EINVAL);
#if defined(EOPNOTSUPP) && EOPNOTSUPP != ENOTSUP
  fixture.capability_error = EOPNOTSUPP;
  failures += identity_rejection("volume query operation unsupported", fd, &info, native, ENOTSUP, EINVAL);
#endif
  fixture.capability_error = ENODATA;
  failures += identity_rejection("volume query no data error", fd, &info, native, ENODATA, EINVAL);
  fixture.capability_error = 0;
  fixture.capabilities.length = sizeof(uint32_t);
  failures += identity_rejection("omitted volume report", fd, &info, native, ENODATA, EINVAL);
  fixture.capabilities.length++;
  failures += identity_rejection("truncated volume report", fd, &info, native, EIO, EINVAL);
  fixture.capabilities.length = sizeof(fixture.capabilities);

  info.st_ino = 0;
  const struct { const char *name; attrgroup_t valid, native; bool supported; } reports[] = {
    {"both fields supported", ATTR_CMN_FILEID | ATTR_CMN_CRTIME, 0, true},
    {"only file ID supported", ATTR_CMN_FILEID, 0, true},
    {"only birth time supported", ATTR_CMN_CRTIME, 0, true},
    {"only native file ID advertised", 0, ATTR_CMN_FILEID, true},
    {"neither field supported", 0, 0, false},
  };
  for (size_t i = 0; i < sizeof(reports) / sizeof(reports[0]); i++) {
    fixture.capabilities.fields.validattr.commonattr = reports[i].valid;
    fixture.capabilities.fields.nativeattr.commonattr = reports[i].native;
    failures += identity_rejection(reports[i].name, fd, &info, reports[i].supported ? native : unsupported,
                                   reports[i].supported ? EINVAL : 0, 0);
  }
  info.st_birthtimespec = (struct timespec){.tv_sec = 0x12345678, .tv_nsec = 0x0a0b0c0d};
  fixture.capabilities.fields.validattr.commonattr = ATTR_CMN_CRTIME;
  failures += identity_rejection("only missing inode unsupported", fd, &info, unsupported, 0, 0);
  fixture.capabilities.fields.validattr.commonattr |= ATTR_CMN_FILEID;
  failures += identity_rejection("only missing inode supported", fd, &info, native, EINVAL, 0);
  // Malformed timestamps take precedence over a missing inode and require no capability query.
  fixture.capability_error = EACCES;
  const struct { const char *name; struct timespec birth; } malformed[] = {
    {"zero seconds with nanoseconds", {0, 1}}, {"negative seconds", {-1, 0}},
    {"negative nanoseconds", {1, -1}}, {"nanoseconds out of range", {1, 1000000000}},
  };
  for (size_t i = 0; i < sizeof(malformed) / sizeof(malformed[0]); i++) {
    info.st_birthtimespec = malformed[i].birth;
    failures += identity_rejection(malformed[i].name, fd, &info, native, EINVAL, 0);
  }
  volume_fixture = NULL;
  struct statfs mount;
  if (fstat(fd, &info) || fstatfs(fd, &mount)) {
    perror("persistent identity smoke: inspect volume");
    failures++;
  } else if (!strcmp(mount.f_fstypename, "apfs")) {
    if (!persistent_file_identity(fd, &info, identity, &error) ||
        strncmp(identity, SS_PERSISTENT_IDENTITY_PREFIX, sizeof(SS_PERSISTENT_IDENTITY_PREFIX) - 1)) {
      fprintf(stderr, "persistent identity smoke: no APFS directory identity\n");
      failures++;
    }
    const attrgroup_t fields[] = {ATTR_CMN_FILEID, ATTR_CMN_CRTIME};
    for (size_t i = 0; i < sizeof(fields) / sizeof(fields[0]); i++) {
      bool absent = false;
      int code = check_volume_identity_attributes(fd, fields[i], &absent);
      if (code || absent) {
        fprintf(stderr, "persistent identity smoke: APFS common attribute 0x%x unavailable (%d)\n", fields[i], code);
        failures++;
      }
    }
  }
  if (close(fd)) { perror("persistent identity cleanup: close"); return false; }
  printf("persistent identity contract: %u failed\n", failures);
  return failures == 0;
}

static bool check_workspace_faults(const char *root, const char *path) {
  struct directory_error error = {0};
  open_fault = EINTR;
  struct directory *workspace = directory_open(path, true, &error);
  struct stat info;
  char identity[IDENTITY_BYTES];
  bool valid = workspace && !open_fault && stat(path, &info) == 0;
  if (valid) {
    snprintf(identity, sizeof(identity), "posix:%016" PRIx64 ":%016" PRIx64,
             (uint64_t)info.st_dev, (uint64_t)info.st_ino);
    valid = !strcmp(directory_identity(workspace), identity);
  }
  if (workspace && directory_close(workspace)) valid = false;
  open_fault = EACCES;
  workspace = directory_open(path, false, &error);
  valid = valid && !workspace && !open_fault && error.system == EACCES && !strcmp(error.code, "ERR_LEASE_DIRECTORY");
  if (workspace) directory_close(workspace);
  if (rmdir(path)) valid = false;
  struct directory *parent = directory_open(root, false, &error);
  if (parent) {
    mkdir_fault = EINTR;
    open_fault = EINTR;
    bool created = directory_child(parent, "workspace", identity, &error);
    valid = valid && created && !mkdir_fault && !open_fault;
    if (created && rmdir(path)) valid = false;
    mkdir_fault = EACCES;
    bool denied = !directory_child(parent, "workspace", identity, &error);
    valid = valid && denied && !mkdir_fault && error.system == EACCES && !strcmp(error.code, "ERR_LEASE_NATIVE");
    if (directory_close(parent)) valid = false;
  } else valid = false;
  return valid;
}

static bool interrupted_workspace_contract(void) {
  const char *temporary = getenv("TMPDIR");
  if (!temporary) temporary = getenv("TEMP");
  char resolved[PATH_UNITS], root[PATH_UNITS], path[PATH_UNITS];
  if (!temporary || !realpath(temporary, resolved)) return false;
  int length = snprintf(root, sizeof(root), "%s/lease-workspace-XXXXXX", resolved);
  if (length < 0 || (size_t)length >= sizeof(root) || !mkdtemp(root)) return false;
  length = snprintf(path, sizeof(path), "%s/workspace", root);
  bool valid = length >= 0 && (size_t)length < sizeof(path);
  if (valid) {
    valid = !stat(root, &workspace_parent) && check_workspace_faults(root, path);
    if (rmdir(path) && errno != ENOENT) valid = false;
  }
  if (rmdir(root)) valid = false;
  printf("workspace directory pin after EINTR and EACCES: %s\n", valid ? "passed" : "failed");
  return valid;
}
#endif

#define CHAIN_HANDLES 2
#define TOTAL_HANDLES (CHAIN_HANDLES * 3)
static file_handle ordered[TOTAL_HANDLES];
static size_t total;

static struct directory *chain(void) {
  struct directory *value = calloc(1, sizeof(*value));
  if (!value) exit(2);
  for (size_t i = 0; i < CHAIN_HANDLES; i++) {
#ifdef _WIN32
    file_handle handle = CreateFileW(L".", FILE_READ_ATTRIBUTES,
      FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, NULL, OPEN_EXISTING,
      FILE_FLAG_BACKUP_SEMANTICS, NULL);
#else
    file_handle handle = open(".", O_RDONLY | O_DIRECTORY | O_CLOEXEC);
#endif
    if (handle == INVALID_FILE) exit(3);
    value->handles[value->count++] = handle;
  }
  return value;
}

static void collect(struct directory *value) {
  if (value->physical) collect(value->physical);
  if (value->logical) collect(value->logical);
  for (size_t i = value->count; i; i--) ordered[total++] = value->handles[i - 1];
}

#ifdef _WIN32
// Real Windows ACLs: product data trusts OS access, executable roots do not.
static bool data_access_contract(void) {
  struct directory account = {0};
  struct directory_error error = {0};
  if (!user_security(&account, &error)) return false;
  LPWSTR user = NULL;
  if (!ConvertSidToStringSidW(account.user, &user)) return false;
  wchar_t sddl[512];
  swprintf(sddl, 512, L"O:%lsD:P(A;OICI;FA;;;%ls)(A;OICI;FA;;;SY)(A;OICI;GRGW;;;WD)", user, user);
  PSECURITY_DESCRIPTOR shared = NULL, denied = NULL;
  bool valid = ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl, SDDL_REVISION_1, &shared, NULL);
  swprintf(sddl, 512, L"D:P(D;;GW;;;WD)(A;;FA;;;%ls)(A;;FA;;;SY)", user);
  valid = valid && ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl, SDDL_REVISION_1, &denied, NULL);
  LocalFree(user);
  char name[96], path[4096], record[4096];
  snprintf(name, sizeof(name), "directory-data-%lu", GetCurrentProcessId());
  SECURITY_ATTRIBUTES security = {sizeof(security), shared, FALSE};
  bool created = valid && CreateDirectoryA(name, &security);
  valid = created && GetFullPathNameA(name, sizeof(path), path, NULL);
  struct directory *data = valid ? directory_open(path, false, &error) : NULL;
  valid = valid && data;
  if (data) {
    unsigned char bytes[65]; size_t length; bool missing;
    valid = valid && directory_read(data, "storage-config.json", bytes, 64, &length, &missing, &error) && missing;
    valid = valid && directory_create(data, "record", (const unsigned char *)"kept", 4, &error);
    snprintf(record, sizeof(record), "%s/record", name);
    valid = valid && SetFileSecurityA(record, DACL_SECURITY_INFORMATION, shared);
    valid = valid && directory_read(data, "record", bytes, 64, &length, &missing, &error) && !missing && length == 4;
    HANDLE file = valid ? directory_file(data, "record", &error) : INVALID_FILE;
    valid = valid && file != INVALID_FILE;
    if (file != INVALID_FILE) valid = close_handle(file) == 0 && valid;
    valid = valid && SetFileSecurityA(record, DACL_SECURITY_INFORMATION, denied);
    file = directory_file(data, "record", &error);
    valid = valid && file == INVALID_FILE && error.system == ERROR_ACCESS_DENIED;
    if (file != INVALID_FILE) close_handle(file);
    valid = directory_close(data) == 0 && valid;
    struct directory *execution = directory_open_role(path, false, DIRECTORY_INSTALLATION, &error);
    valid = valid && !execution && !strcmp(error.code, "ERR_LEASE_PERMISSION");
    if (execution) directory_close(execution);
    DeleteFileA(record);
  }
  if (created) valid = RemoveDirectoryA(name) && valid;
  if (shared) LocalFree(shared);
  if (denied) LocalFree(denied);
  free(account.user);
  LocalFree(account.security);
  printf("Windows user-data ACL / real access denial / execution rejection: %s\n", valid ? "PASS" : "FAIL");
  return valid;
}

static bool owner_rights_contract(void) {
  struct directory account = {0};
  struct directory_error error = {0};
  if (!user_security(&account, &error)) return false;
  PSID owner = NULL;
  BOOL defaulted = FALSE, present = FALSE;
  PACL acl = NULL;
  bool descriptor_valid = GetSecurityDescriptorOwner(account.security, &owner, &defaulted) &&
      owner && EqualSid(owner, account.user) &&
      GetSecurityDescriptorDacl(account.security, &present, &acl, &defaulted) &&
      present && acl && acl->AceCount == 2;
  bool user_allowed = false, system_allowed = false;
  for (DWORD i = 0; descriptor_valid && i < acl->AceCount; i++) {
    void *entry = NULL;
    if (!GetAce(acl, i, &entry)) { descriptor_valid = false; break; }
    ACCESS_ALLOWED_ACE *ace = entry;
    if (ace->Header.AceType != ACCESS_ALLOWED_ACE_TYPE ||
        ace->Mask != FILE_ALL_ACCESS) { descriptor_valid = false; break; }
    PSID principal = &ace->SidStart;
    if (EqualSid(principal, account.user)) user_allowed = true;
    else if (IsWellKnownSid(principal, WinLocalSystemSid)) system_allowed = true;
    else descriptor_valid = false;
  }
  if (!descriptor_valid || !user_allowed || !system_allowed) {
    free(account.user);
    LocalFree(account.security);
    return false;
  }
  const wchar_t *descriptors[] = {
    L"D:P(A;OICI;FA;;;OW)(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)",
    L"D:P(D;;WD;;;OW)(A;OICI;FA;;;OW)(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)",
    L"D:P(A;OICI;FA;;;OW)(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;;FA;;;WD)",
    L"D:P(A;;FA;;;OW)(A;;FA;;;SY)(A;;FA;;;S-1-15-3-1)",
    L"D:P(A;;FA;;;OW)(A;;FA;;;SY)(A;;FA;;;S-1-15-3-2968813833-811790644-2202111208-3784096404-1081847329-2708967783-1438471679)",
    L"D:P(A;;FA;;;OW)(A;;FA;;;SY)(A;;FA;;;S-1-15-3-1)(A;;FA;;;WD)",
    L"D:P(A;;FA;;;OW)(A;;FA;;;SY)(A;;FA;;;S-1-15-2-1)",
  };
  const bool endpoint_allowed[] = {true, true, false, false, false, false, false};
  /* Capability writers follow the same ordinary-ancestor policy as other
     untrusted writers; only an actual physical volume gets its narrow role. */
  const bool ancestor_allowed[] = {true, true, false, false, false, false, false};
  bool valid = true;
  for (size_t i = 0; valid && i < sizeof(descriptors) / sizeof(descriptors[0]); i++) {
    PSECURITY_DESCRIPTOR descriptor = NULL;
    wchar_t name[96];
    swprintf(name, 96, L"directory-owner-rights-%lu-%zu", GetCurrentProcessId(), i);
    if (!ConvertStringSecurityDescriptorToSecurityDescriptorW(
          descriptors[i], SDDL_REVISION_1, &descriptor, NULL)) { valid = false; break; }
    SECURITY_ATTRIBUTES security = {sizeof(security), descriptor, FALSE};
    bool created = CreateDirectoryW(name, &security);
    LocalFree(descriptor);
    if (!created) { valid = false; break; }
    HANDLE handle = CreateFileW(name, FILE_READ_ATTRIBUTES | READ_CONTROL,
      FILE_SHARE_READ | FILE_SHARE_WRITE, NULL, OPEN_EXISTING,
      FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, NULL);
    bool accepted = handle != INVALID_HANDLE_VALUE && permissions(handle, account.user, false, &error);
    bool parent_accepted = handle != INVALID_HANDLE_VALUE && permissions(handle, account.user, true, &error);
    printf("kernel ACL case %zu: endpoint=%d expected=%d ancestor=%d expected=%d\n",
      i, accepted, endpoint_allowed[i], parent_accepted, ancestor_allowed[i]);
    valid = accepted == endpoint_allowed[i] && parent_accepted == ancestor_allowed[i];
    if (handle != INVALID_HANDLE_VALUE && !CloseHandle(handle)) valid = false;
    if (!RemoveDirectoryW(name)) valid = false;
  }
  free(account.user);
  LocalFree(account.security);
  return valid;
}
#endif

static bool handle_alive(file_handle handle) {
#ifdef _WIN32
  DWORD flags;
  return GetHandleInformation(handle, &flags) != 0;
#else
  return fcntl(handle, F_GETFD) >= 0;
#endif
}

static bool handoff_write_contract(struct directory *source, const char *root) {
  const char *leaf = "handoff-paper";
  const unsigned char content[] = "complete";
  char child_path[PATH_UNITS], source_path[PATH_UNITS], final_path[PATH_UNITS];
  if (snprintf(child_path, sizeof(child_path), "%s/handoff", root) >= PATH_UNITS ||
      snprintf(source_path, sizeof(source_path), "%s/%s", root, leaf) >= PATH_UNITS ||
      snprintf(final_path, sizeof(final_path), "%s/%s", child_path, leaf) >= PATH_UNITS) return false;
  struct directory_error error = {0};
  struct directory *destination = directory_open(child_path, true, &error);
  if (!destination) return false;
  size_t size = sizeof(content) - 1;
  bool valid = directory_create(source, leaf, content, size, &error);
  if (valid) {
    zero_next_write = true;
    valid = !directory_copy(source, destination, leaf, size, &error) && !zero_next_write &&
      !strcmp(error.code, "ERR_LEASE_NATIVE") &&
#ifdef _WIN32
      error.system == ERROR_WRITE_FAULT;
#else
      error.system == EIO;
#endif
    zero_next_write = false;
    valid = valid && directory_copy(source, destination, leaf, size, &error);
    unsigned char observed[sizeof(content)];
    size_t received = 0;
    bool missing = false;
    valid = valid && directory_read(destination, leaf, observed, size, &received, &missing, &error) &&
      !missing && received == size && !memcmp(observed, content, size);
  }
  if (directory_close(destination)) valid = false;
  if (remove(source_path) || remove(final_path)) valid = false;
#ifdef _WIN32
  if (!RemoveDirectoryA(child_path)) valid = false;
#else
  DIR *entries = opendir(child_path);
  if (!entries) return false;
  struct dirent *entry;
  while ((entry = readdir(entries))) {
    if (!strncmp(entry->d_name, ".scholarseed-copy-", sizeof(".scholarseed-copy-") - 1) &&
        unlinkat(dirfd(entries), entry->d_name, 0)) valid = false;
  }
  if (closedir(entries) || rmdir(child_path)) valid = false;
#endif
  return valid;
}

/* Real reclaim syscalls; only close receipts are injected. The executable
   proves retention first, then explicitly closes its own captured test handles. */
static bool reclamation_contract(size_t failed) {
  const char *temporary = getenv("TMPDIR");
  if (!temporary) temporary = getenv("TEMP");
  if (!temporary) return false;
  char root[PATH_UNITS], identity[IDENTITY_BYTES], names[RECLAIM_SLOTS][LEAF_BYTES + 1];
#ifdef _WIN32
  unsigned long pid = (unsigned long)GetCurrentProcessId();
#else
  unsigned long pid = (unsigned long)getpid();
#endif
  size_t temporary_length = strlen(temporary);
  while (temporary_length && (temporary[temporary_length - 1] == '/' || temporary[temporary_length - 1] == '\\')) temporary_length--;
  int length = snprintf(root, sizeof(root), "%.*s/reclamation-close-%lu", (int)temporary_length, temporary, pid);
  if (length < 0 || (size_t)length >= sizeof(root)) return false;
#ifdef _WIN32
  // Native creation applies the same protected DACL as production pins.
  // Do not accept or alter a directory from an earlier test process.
  if (GetFileAttributesA(root) != INVALID_FILE_ATTRIBUTES || GetLastError() != ERROR_FILE_NOT_FOUND) return false;
#else
  if (mkdir(root, 0700) != 0) return false;
  char resolved[PATH_UNITS];
  if (!realpath(root, resolved)) return false;
  strcpy(root, resolved);
#endif
  struct directory_error error = {0};
  struct directory *pin = directory_open(root,
#ifdef _WIN32
      true,
#else
      false,
#endif
      &error);
  if (!pin) return false;
  if (!failed && !handoff_write_contract(pin, root)) return false;
  strcpy(identity, directory_identity(pin));
  for (char *cursor = identity; *cursor; cursor++) if (*cursor == ':') *cursor = '-';
  fail_at = 0;
  for (size_t i = 0; i < RECLAIM_SLOTS; i++) {
    snprintf(names[i], sizeof(names[i]), "%s%s", identity, reclaim_suffixes[i]);
    file_handle slot = directory_file(pin, names[i], &error);
    if (slot == INVALID_FILE || close_handle(slot)) return false;
  }
  calls = captured_count = 0;
  fail_at = failed;
  capture_locks = true;
  struct directory_reclamation result;
  bool collected = directory_reclaim(pin, identity, &result, &error);
  capture_locks = false;
  size_t expected_calls = failed ? failed : RECLAIM_SLOTS + 1;
  bool valid = collected == !failed && calls == expected_calls &&
      (!failed || (error.code && !strcmp(error.code, "ERR_LEASE_RELEASE"))) &&
      captured_count == (failed == 1 ? 1 : RECLAIM_SLOTS + 1);
  fail_at = 0;
  if (failed > 1 && failed < RECLAIM_SLOTS + 1) {
    // The permanent guard must still hold after any sibling close uncertainty.
    file_handle probe = INVALID_FILE;
    enum reclaim_slot state = reclaim_open(pin, names[RECLAIM_GUARD], false, &probe, &error);
    valid = valid && state == RECLAIM_BUSY && handle_alive(captured_locks[1]);
    if (probe != INVALID_FILE && close_handle(probe)) valid = false;
  }
  // Captured descriptor values may repeat because admission reuses the closed
  // probe descriptor. Close each still-live value exactly once, after proof.
  for (size_t i = 0; i < captured_count; i++) {
    bool seen = false;
    for (size_t prior = 0; prior < i; prior++)
      if (captured_locks[prior] == captured_locks[i]) seen = true;
    if (!seen && handle_alive(captured_locks[i]) && close_handle(captured_locks[i])) valid = false;
  }
  if (directory_close(pin)) valid = false;
  for (size_t i = 0; i < RECLAIM_SLOTS; i++) {
    char filename[PATH_UNITS];
    snprintf(filename, sizeof(filename), "%s/%s", root, names[i]);
#ifdef _WIN32
    if (!DeleteFileA(filename) && GetLastError() != ERROR_FILE_NOT_FOUND) valid = false;
#else
    if (unlink(filename) && errno != ENOENT) valid = false;
#endif
  }
#ifdef _WIN32
  if (!RemoveDirectoryA(root)) valid = false;
#else
  if (rmdir(root)) valid = false;
#endif
  calls = 0;
  printf("reclamation close boundary %zu: %s\n", failed, valid ? "passed" : "failed");
  return valid;
}

int main(int argc, char **argv) {
#ifdef _WIN32
  if (!owner_rights_contract()) return 91;
  if (!data_access_contract()) return 92;
  calls = 0;
#endif
#ifndef _WIN32
  const struct { uid_t owner; gid_t group; mode_t mode; bool ancestor; bool accepted; } cases[] = {
    {0, 80, 0775, true, true},
    {0, 80, 0775, false, false},
    {0, 20, 0775, true, false},
    {0, 80, 0777, true, false},
    {501, 80, 0775, true, false},
    {999, 80, 0775, true, false},
    {0, 80, 0755, false, true},
    {0, 0, 01777, true, true},
    {0, 0, 01777, false, false},
  };
  for (size_t i = 0; i < sizeof(cases) / sizeof(cases[0]); i++) {
    if (darwin_directory_mode_trusted(cases[i].owner, cases[i].group, cases[i].mode,
                                     cases[i].ancestor, 501) != cases[i].accepted) return 90;
  }
#endif
  if (!leaf_name("model_profiles.json")) return 6;
  const char *invalid[] = {"", ".", "..", "../escape", "a/b", "a\\b", "a:stream", "trailing."};
  for (size_t i = 0; i < sizeof(invalid) / sizeof(invalid[0]); i++) {
    if (leaf_name(invalid[i])) return 7;
  }
  if (argc != 2) return 2;
  size_t requested = (size_t)strtoul(argv[1], NULL, 10);
#ifndef _WIN32
  if (!requested && !interrupted_workspace_contract()) return 93;
  if (!requested && !persistent_identity_contract()) return 94;
  calls = 0;
#endif
  if (requested > TOTAL_HANDLES) return 2;
  if (!reclamation_contract(requested > RECLAIM_SLOTS + 1 ? RECLAIM_SLOTS + 1 : requested)) return 92;
  fail_at = requested;
  struct directory *value = chain();
  value->physical = chain();
  value->logical = chain();
  collect(value);
  uint32_t result = directory_close(value);
  size_t expected = fail_at ? fail_at : total;
  if ((result != 0) != (fail_at != 0) || calls != expected) {
    fprintf(stderr, "unexpected close result: error=%u attempts=%zu expected=%zu\n", result, calls, expected);
    return 4;
  }
  for (size_t i = 0; i < total; i++) {
#ifdef _WIN32
    DWORD flags;
    bool valid = GetHandleInformation(ordered[i], &flags) != 0;
#else
    bool valid = fcntl(ordered[i], F_GETFD) >= 0;
#endif
    // The injected failure happens after a successful actual close.
    if (valid != (i >= expected)) return 5;
  }
  printf("close boundary %zu: retained %zu handles\n", fail_at, total - expected);
  return 0;
}
