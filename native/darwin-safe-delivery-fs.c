#define _DARWIN_C_SOURCE 1

#include <CommonCrypto/CommonDigest.h>
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/file.h>
#include <sys/stat.h>
#include <sys/stdio.h>
#include <sys/xattr.h>
#include <unistd.h>

#ifndef O_DIRECTORY
#define O_DIRECTORY 0
#endif

#ifndef O_CLOEXEC
#define O_CLOEXEC 0
#endif

enum problem_kind {
  PROBLEM_REQUEST = 2,
  PROBLEM_SOURCE = 3,
  PROBLEM_CONTENT = 4,
  PROBLEM_DESTINATION = 5,
  PROBLEM_RESOURCE = 6,
  PROBLEM_CONFLICT = 7,
  PROBLEM_RECOVERY = 8
};

struct file_snapshot {
  dev_t device;
  ino_t inode;
  off_t size;
  struct timespec modified_at;
  struct timespec changed_at;
  nlink_t links;
};

struct project_migration_identity {
  uint64_t device;
  uint64_t inode;
  uint64_t bytes;
  const char *sha256;
};

struct project_migration_commit_record {
  char previous_sha256[65];
  char published_sha256[65];
  char backup_name[128];
  char stage_name[128];
  char rollback_name[128];
};

struct batch_diagnostic_order {
  uint64_t session_generation;
  uint64_t sequence;
};

static const uint64_t maximum_project_migration_bytes =
    64ULL * 1024ULL * 1024ULL;
static const uint64_t maximum_batch_diagnostic_bytes = 2048ULL;
static const char batch_diagnostic_pending_name[] =
    ".latest-batch-agent-failure.pending-v1";
static const char batch_diagnostic_destination_name[] =
    "latest-batch-agent-failure.v1.json";
static const char batch_diagnostic_session_a_name[] =
    ".batch-diagnostic-session-a.v1";
static const char batch_diagnostic_session_b_name[] =
    ".batch-diagnostic-session-b.v1";
static const char batch_diagnostic_session_pending_name[] =
    ".batch-diagnostic-session.pending-v1";
static const char batch_diagnostic_order_attribute[] =
    "com.staticcomic.batch-diagnostic-order-v1";

static int fail(enum problem_kind problem) {
  const char *label = "destination";
  switch (problem) {
    case PROBLEM_REQUEST:
      label = "request";
      break;
    case PROBLEM_SOURCE:
      label = "source";
      break;
    case PROBLEM_CONTENT:
      label = "content";
      break;
    case PROBLEM_RESOURCE:
      label = "resource";
      break;
    case PROBLEM_CONFLICT:
      label = "conflict";
      break;
    case PROBLEM_RECOVERY:
      label = "recovery";
      break;
    case PROBLEM_DESTINATION:
      break;
  }
  (void)fprintf(stderr, "problem:%s\n", label);
  return (int)problem;
}

static bool parse_u64(const char *text, uint64_t *value) {
  if (text == NULL || *text == '\0') return false;
  errno = 0;
  char *end = NULL;
  unsigned long long parsed = strtoull(text, &end, 10);
  if (errno != 0 || end == text || *end != '\0') return false;
  *value = (uint64_t)parsed;
  return true;
}

static bool parse_decimal_u64(const char *text, uint64_t *value) {
  if (text == NULL || *text == '\0') return false;
  for (const char *cursor = text; *cursor != '\0'; cursor += 1) {
    if (*cursor < '0' || *cursor > '9') return false;
  }
  return parse_u64(text, value);
}

static bool is_hex_lower(char value) {
  return (value >= '0' && value <= '9') ||
         (value >= 'a' && value <= 'f');
}

static bool valid_sha256(const char *value) {
  if (value == NULL || strlen(value) != 64) return false;
  for (size_t index = 0; index < 64; index += 1) {
    if (!is_hex_lower(value[index])) return false;
  }
  return true;
}

static bool valid_relative_path(const char *value) {
  if (value == NULL || *value == '\0' || value[0] == '/' ||
      strlen(value) > 1024) {
    return false;
  }
  const char *segment = value;
  for (const char *cursor = value;; cursor += 1) {
    const unsigned char byte = (unsigned char)*cursor;
    if ((byte > 0 && byte < 0x20) || byte == 0x7f || byte == '\\') {
      return false;
    }
    if (*cursor == '/' || *cursor == '\0') {
      const size_t length = (size_t)(cursor - segment);
      if (length == 0 || (length == 1 && segment[0] == '.') ||
          (length == 2 && segment[0] == '.' && segment[1] == '.')) {
        return false;
      }
      if (*cursor == '\0') return true;
      segment = cursor + 1;
    }
  }
}

static bool valid_single_name(const char *value) {
  return valid_relative_path(value) && strchr(value, '/') == NULL &&
         value[0] != '.';
}

static bool valid_stage_name(const char *value) {
  static const char prefix[] = ".delivery-bundle-stage-";
  if (value == NULL || strncmp(value, prefix, sizeof(prefix) - 1) != 0) {
    return false;
  }
  const char *uuid = value + sizeof(prefix) - 1;
  if (strlen(uuid) != 36 || uuid[8] != '-' || uuid[13] != '-' ||
      uuid[18] != '-' || uuid[23] != '-' || uuid[14] != '4' ||
      strchr("89ab", uuid[19]) == NULL) {
    return false;
  }
  for (size_t index = 0; index < 36; index += 1) {
    if (index == 8 || index == 13 || index == 18 || index == 23) continue;
    if (!is_hex_lower(uuid[index])) return false;
  }
  return true;
}

static bool valid_retained_name(const char *value) {
  static const char stage_prefix[] = ".delivery-bundle-stage-";
  static const char retained_prefix[] = ".delivery-bundle-retained-";
  if (value == NULL ||
      strncmp(value, retained_prefix, sizeof(retained_prefix) - 1) != 0) {
    return false;
  }
  char stage_name[sizeof(stage_prefix) + 36];
  const int written = snprintf(
      stage_name, sizeof(stage_name), "%s%s", stage_prefix,
      value + sizeof(retained_prefix) - 1);
  return written > 0 && (size_t)written < sizeof(stage_name) &&
         valid_stage_name(stage_name);
}

static bool valid_uuid_v4(const char *value) {
  if (value == NULL || strlen(value) != 36 || value[8] != '-' ||
      value[13] != '-' || value[18] != '-' || value[23] != '-' ||
      value[14] != '4' || strchr("89ab", value[19]) == NULL) {
    return false;
  }
  for (size_t index = 0; index < 36; index += 1) {
    if (index == 8 || index == 13 || index == 18 || index == 23) continue;
    if (!is_hex_lower(value[index])) return false;
  }
  return true;
}

static bool valid_project_backup_name(const char *value) {
  static const char prefix[] = "project.json.backup-v1-";
  return value != NULL &&
         strncmp(value, prefix, sizeof(prefix) - 1) == 0 &&
         valid_sha256(value + sizeof(prefix) - 1);
}

static bool valid_project_stage_name(const char *value) {
  static const char prefix[] = ".project.json.migration-v1-v2-";
  return value != NULL &&
         strncmp(value, prefix, sizeof(prefix) - 1) == 0 &&
         valid_uuid_v4(value + sizeof(prefix) - 1);
}

static bool valid_project_rollback_name(const char *value) {
  static const char prefix[] = ".project.json.migration-v1-v2-rollback-";
  return value != NULL &&
         strncmp(value, prefix, sizeof(prefix) - 1) == 0 &&
         valid_uuid_v4(value + sizeof(prefix) - 1);
}

static bool valid_project_committed_name(const char *value) {
  static const char prefix[] = ".project.json.migration-v1-v2-committed-";
  return value != NULL &&
         strncmp(value, prefix, sizeof(prefix) - 1) == 0 &&
         valid_uuid_v4(value + sizeof(prefix) - 1);
}

static bool valid_project_migration_name(const char *value) {
  return valid_project_backup_name(value) || valid_project_stage_name(value) ||
         valid_project_rollback_name(value) ||
         valid_project_committed_name(value);
}

static bool reserved_project_migration_evidence_name(const char *value) {
  static const char prefix[] = ".project.json.migration-v1-v2-";
  return value != NULL && strncmp(value, prefix, sizeof(prefix) - 1) == 0;
}

static bool parse_project_migration_identity(
    char **argv, int offset, struct project_migration_identity *identity) {
  if (!parse_decimal_u64(argv[offset], &identity->device) ||
      !parse_decimal_u64(argv[offset + 1], &identity->inode) ||
      !parse_decimal_u64(argv[offset + 2], &identity->bytes) ||
      identity->inode == 0 ||
      identity->bytes > maximum_project_migration_bytes ||
      !valid_sha256(argv[offset + 3])) {
    return false;
  }
  identity->sha256 = argv[offset + 3];
  return true;
}

static bool directory_fd_is_valid(int descriptor, dev_t *device) {
  struct stat metadata;
  if (fstat(descriptor, &metadata) != 0 || !S_ISDIR(metadata.st_mode)) {
    return false;
  }
  if (device != NULL) *device = metadata.st_dev;
  return true;
}

static bool same_identity(const struct stat *metadata, uint64_t device,
                          uint64_t inode) {
  return (uint64_t)metadata->st_dev == device &&
         (uint64_t)metadata->st_ino == inode;
}

static struct file_snapshot snapshot(const struct stat *metadata) {
  struct file_snapshot result;
  result.device = metadata->st_dev;
  result.inode = metadata->st_ino;
  result.size = metadata->st_size;
  result.modified_at = metadata->st_mtimespec;
  result.changed_at = metadata->st_ctimespec;
  result.links = metadata->st_nlink;
  return result;
}

static bool matches_snapshot(const struct stat *metadata,
                             const struct file_snapshot *expected) {
  return S_ISREG(metadata->st_mode) && metadata->st_dev == expected->device &&
         metadata->st_ino == expected->inode &&
         metadata->st_size == expected->size &&
         metadata->st_mtimespec.tv_sec == expected->modified_at.tv_sec &&
         metadata->st_mtimespec.tv_nsec == expected->modified_at.tv_nsec &&
         metadata->st_ctimespec.tv_sec == expected->changed_at.tv_sec &&
         metadata->st_ctimespec.tv_nsec == expected->changed_at.tv_nsec &&
         metadata->st_nlink == expected->links;
}

static int open_stage(int delivery_fd, const char *stage_name,
                      uint64_t expected_device, uint64_t expected_inode) {
  int stage_fd = openat(delivery_fd, stage_name,
                        O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
  if (stage_fd < 0) return -1;
  struct stat metadata;
  if (fstat(stage_fd, &metadata) != 0 || !S_ISDIR(metadata.st_mode) ||
      !same_identity(&metadata, expected_device, expected_inode)) {
    (void)close(stage_fd);
    return -1;
  }
  return stage_fd;
}

static int open_relative_regular_file(int root_fd, const char *relative_path,
                                      dev_t root_device) {
  char *copy = strdup(relative_path);
  if (copy == NULL) return -1;
  int directory_fd = dup(root_fd);
  if (directory_fd < 0) {
    free(copy);
    return -1;
  }
  char *cursor = copy;
  char *slash = NULL;
  while ((slash = strchr(cursor, '/')) != NULL) {
    *slash = '\0';
    int next = openat(directory_fd, cursor,
                      O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
    (void)close(directory_fd);
    if (next < 0) {
      free(copy);
      return -1;
    }
    struct stat metadata;
    if (fstat(next, &metadata) != 0 || !S_ISDIR(metadata.st_mode) ||
        metadata.st_dev != root_device) {
      (void)close(next);
      free(copy);
      return -1;
    }
    directory_fd = next;
    cursor = slash + 1;
  }
  int result = openat(directory_fd, cursor,
                      O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC);
  (void)close(directory_fd);
  free(copy);
  return result;
}

static int open_destination_file(
    int stage_fd, const char *relative_path, dev_t stage_device,
    const uint64_t *expected_devices, const uint64_t *expected_inodes,
    size_t expected_directory_count, int *parent_fd, char **leaf_name,
    uint64_t *observed_devices, uint64_t *observed_inodes,
    size_t *observed_directory_count) {
  char *copy = strdup(relative_path);
  if (copy == NULL) return -1;
  int directory_fd = dup(stage_fd);
  if (directory_fd < 0) {
    free(copy);
    return -1;
  }
  char *cursor = copy;
  char *slash = NULL;
  size_t directory_index = 0;
  while ((slash = strchr(cursor, '/')) != NULL) {
    *slash = '\0';
    struct stat created_metadata;
    const bool known_directory =
        directory_index < expected_directory_count;
    if (!known_directory) {
      if (mkdirat(directory_fd, cursor, 0700) != 0 ||
          fstatat(directory_fd, cursor, &created_metadata,
                  AT_SYMLINK_NOFOLLOW) != 0 ||
          !S_ISDIR(created_metadata.st_mode) ||
          created_metadata.st_dev != stage_device) {
        (void)close(directory_fd);
        free(copy);
        return -1;
      }
    }
    int next = openat(directory_fd, cursor,
                      O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
    if (next < 0) {
      (void)close(directory_fd);
      free(copy);
      return -1;
    }
    struct stat metadata;
    if (fstat(next, &metadata) != 0 || !S_ISDIR(metadata.st_mode) ||
        metadata.st_dev != stage_device ||
        (known_directory &&
         (!same_identity(&metadata, expected_devices[directory_index],
                         expected_inodes[directory_index]))) ||
        (!known_directory &&
         (metadata.st_dev != created_metadata.st_dev ||
          metadata.st_ino != created_metadata.st_ino))) {
      (void)close(next);
      (void)close(directory_fd);
      free(copy);
      return -1;
    }
    if (!known_directory && (fsync(next) != 0 || fsync(directory_fd) != 0)) {
      (void)close(next);
      (void)close(directory_fd);
      free(copy);
      return -1;
    }
    (void)close(directory_fd);
    observed_devices[directory_index] = (uint64_t)metadata.st_dev;
    observed_inodes[directory_index] = (uint64_t)metadata.st_ino;
    directory_index += 1;
    directory_fd = next;
    cursor = slash + 1;
  }
  if (directory_index < expected_directory_count) {
    (void)close(directory_fd);
    free(copy);
    return -1;
  }
  int result = openat(directory_fd, cursor,
                      O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC,
                      0600);
  if (result < 0) {
    (void)close(directory_fd);
    free(copy);
    return -1;
  }
  *leaf_name = strdup(cursor);
  if (*leaf_name == NULL) {
    (void)close(result);
    (void)unlinkat(directory_fd, cursor, 0);
    (void)close(directory_fd);
    free(copy);
    return -1;
  }
  *parent_fd = directory_fd;
  *observed_directory_count = directory_index;
  free(copy);
  return result;
}

static void digest_hex(const unsigned char digest[CC_SHA256_DIGEST_LENGTH],
                       char output[65]) {
  static const char alphabet[] = "0123456789abcdef";
  for (size_t index = 0; index < CC_SHA256_DIGEST_LENGTH; index += 1) {
    output[index * 2] = alphabet[digest[index] >> 4];
    output[index * 2 + 1] = alphabet[digest[index] & 0x0f];
  }
  output[64] = '\0';
}

static int copy_stream(int source_fd, int destination_fd,
                       uint64_t expected_bytes, const char *expected_sha256) {
  unsigned char buffer[1024 * 1024];
  uint64_t total = 0;
  CC_SHA256_CTX digest;
  (void)CC_SHA256_Init(&digest);
  for (;;) {
    ssize_t count = read(source_fd, buffer, sizeof(buffer));
    if (count < 0) {
      if (errno == EINTR) continue;
      return PROBLEM_SOURCE;
    }
    if (count == 0) break;
    if ((uint64_t)count > expected_bytes - total) return PROBLEM_CONTENT;
    (void)CC_SHA256_Update(&digest, buffer, (CC_LONG)count);
    ssize_t offset = 0;
    while (offset < count) {
      ssize_t written = write(destination_fd, buffer + offset,
                              (size_t)(count - offset));
      if (written < 0 && errno == EINTR) continue;
      if (written <= 0) return PROBLEM_DESTINATION;
      offset += written;
    }
    total += (uint64_t)count;
  }
  unsigned char result[CC_SHA256_DIGEST_LENGTH];
  char hex[65];
  (void)CC_SHA256_Final(result, &digest);
  digest_hex(result, hex);
  if (total != expected_bytes || strcmp(hex, expected_sha256) != 0) {
    return PROBLEM_CONTENT;
  }
  return 0;
}

static ssize_t read_retry(int descriptor, void *buffer, size_t length) {
  for (;;) {
    const ssize_t count = read(descriptor, buffer, length);
    if (count < 0 && errno == EINTR) continue;
    return count;
  }
}

static int verify_project_migration_fd(
    int descriptor, dev_t root_device,
    const struct project_migration_identity *expected,
    struct file_snapshot *verified_snapshot) {
  struct stat before;
  if (fstat(descriptor, &before) != 0 || !S_ISREG(before.st_mode) ||
      before.st_nlink != 1 || before.st_dev != root_device ||
      before.st_size < 0 || (uint64_t)before.st_dev != expected->device ||
      (uint64_t)before.st_ino != expected->inode ||
      (uint64_t)before.st_size != expected->bytes) {
    return PROBLEM_CONFLICT;
  }
  const struct file_snapshot before_snapshot = snapshot(&before);
  if (lseek(descriptor, 0, SEEK_SET) < 0) return PROBLEM_DESTINATION;

  unsigned char buffer[1024 * 1024];
  uint64_t total = 0;
  CC_SHA256_CTX digest;
  (void)CC_SHA256_Init(&digest);
  while (total < expected->bytes) {
    const uint64_t remaining = expected->bytes - total;
    const size_t requested =
        remaining < sizeof(buffer) ? (size_t)remaining : sizeof(buffer);
    const ssize_t count = read_retry(descriptor, buffer, requested);
    if (count <= 0) return PROBLEM_CONTENT;
    total += (uint64_t)count;
    (void)CC_SHA256_Update(&digest, buffer, (CC_LONG)count);
  }
  unsigned char extra;
  if (read_retry(descriptor, &extra, 1) != 0) return PROBLEM_CONTENT;

  unsigned char digest_bytes[CC_SHA256_DIGEST_LENGTH];
  char digest_text[65];
  (void)CC_SHA256_Final(digest_bytes, &digest);
  digest_hex(digest_bytes, digest_text);
  if (total != expected->bytes || strcmp(digest_text, expected->sha256) != 0) {
    return PROBLEM_CONTENT;
  }

  struct stat after;
  if (fstat(descriptor, &after) != 0 ||
      !matches_snapshot(&after, &before_snapshot)) {
    return PROBLEM_CONFLICT;
  }
  if (lseek(descriptor, 0, SEEK_SET) < 0) return PROBLEM_DESTINATION;
  if (verified_snapshot != NULL) *verified_snapshot = before_snapshot;
  return 0;
}

static int open_verified_project_migration_file(
    int root_fd, dev_t root_device, const char *name,
    const struct project_migration_identity *expected, int *descriptor) {
  int candidate = openat(root_fd, name,
                         O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC);
  if (candidate < 0) return PROBLEM_CONFLICT;
  struct file_snapshot verified;
  int outcome = verify_project_migration_fd(candidate, root_device, expected,
                                             &verified);
  struct stat named;
  if (outcome == 0 &&
      (fstatat(root_fd, name, &named, AT_SYMLINK_NOFOLLOW) != 0 ||
       !matches_snapshot(&named, &verified))) {
    outcome = PROBLEM_CONFLICT;
  }
  if (outcome != 0) {
    (void)close(candidate);
    return outcome;
  }
  *descriptor = candidate;
  return 0;
}

static int verify_held_project_migration_name(
    int root_fd, dev_t root_device, const char *name, int descriptor,
    const struct project_migration_identity *expected) {
  struct file_snapshot verified;
  int outcome = verify_project_migration_fd(descriptor, root_device, expected,
                                             &verified);
  struct stat named;
  if (outcome == 0 &&
      (fstatat(root_fd, name, &named, AT_SYMLINK_NOFOLLOW) != 0 ||
       !matches_snapshot(&named, &verified))) {
    outcome = PROBLEM_CONFLICT;
  }
  return outcome;
}

static int compare_project_migration_stream(
    int input_fd, int existing_fd, uint64_t expected_bytes,
    const char *expected_sha256) {
  if (lseek(existing_fd, 0, SEEK_SET) < 0) return PROBLEM_DESTINATION;
  unsigned char input_buffer[1024 * 1024];
  unsigned char existing_buffer[1024 * 1024];
  uint64_t total = 0;
  CC_SHA256_CTX digest;
  (void)CC_SHA256_Init(&digest);
  while (total < expected_bytes) {
    const uint64_t remaining = expected_bytes - total;
    const size_t requested = remaining < sizeof(input_buffer)
                                 ? (size_t)remaining
                                 : sizeof(input_buffer);
    const ssize_t input_count = read_retry(input_fd, input_buffer, requested);
    if (input_count <= 0) return PROBLEM_CONTENT;
    size_t existing_total = 0;
    while (existing_total < (size_t)input_count) {
      const ssize_t existing_count =
          read_retry(existing_fd, existing_buffer + existing_total,
                     (size_t)input_count - existing_total);
      if (existing_count <= 0) return PROBLEM_CONTENT;
      existing_total += (size_t)existing_count;
    }
    if (memcmp(input_buffer, existing_buffer, (size_t)input_count) != 0) {
      return PROBLEM_CONTENT;
    }
    (void)CC_SHA256_Update(&digest, input_buffer, (CC_LONG)input_count);
    total += (uint64_t)input_count;
  }
  unsigned char input_extra;
  unsigned char existing_extra;
  if (read_retry(input_fd, &input_extra, 1) != 0 ||
      read_retry(existing_fd, &existing_extra, 1) != 0) {
    return PROBLEM_CONTENT;
  }
  unsigned char digest_bytes[CC_SHA256_DIGEST_LENGTH];
  char digest_text[65];
  (void)CC_SHA256_Final(digest_bytes, &digest);
  digest_hex(digest_bytes, digest_text);
  return total == expected_bytes && strcmp(digest_text, expected_sha256) == 0
             ? 0
             : PROBLEM_CONTENT;
}

static int verify_existing_project_migration_backup(
    int root_fd, dev_t root_device, const char *name, int existing_fd,
    int comparison_fd, bool comparison_is_seekable, uint64_t expected_bytes,
    const char *expected_sha256,
    struct project_migration_identity *identity) {
  struct stat before;
  if (fstat(existing_fd, &before) != 0 || !S_ISREG(before.st_mode) ||
      before.st_nlink != 1 || before.st_dev != root_device ||
      before.st_size < 0 || (uint64_t)before.st_size != expected_bytes) {
    return PROBLEM_CONFLICT;
  }
  if (comparison_is_seekable && lseek(comparison_fd, 0, SEEK_SET) < 0) {
    return PROBLEM_SOURCE;
  }
  const struct file_snapshot before_snapshot = snapshot(&before);
  int outcome = compare_project_migration_stream(
      comparison_fd, existing_fd, expected_bytes, expected_sha256);
  struct stat after;
  if (outcome == 0 &&
      (fstat(existing_fd, &after) != 0 ||
       !matches_snapshot(&after, &before_snapshot))) {
    outcome = PROBLEM_CONFLICT;
  }
  identity->device = (uint64_t)before.st_dev;
  identity->inode = (uint64_t)before.st_ino;
  identity->bytes = expected_bytes;
  identity->sha256 = expected_sha256;
  if (outcome == 0 && fsync(existing_fd) != 0) {
    outcome = PROBLEM_DESTINATION;
  }
  if (outcome == 0) {
    outcome = verify_held_project_migration_name(
        root_fd, root_device, name, existing_fd, identity);
  }
  if (outcome == 0 && fsync(root_fd) != 0) {
    outcome = PROBLEM_DESTINATION;
  }
  return outcome;
}

static void print_project_migration_identity(
    const struct project_migration_identity *identity) {
  (void)printf("%llu %llu %llu %s\n",
               (unsigned long long)identity->device,
               (unsigned long long)identity->inode,
               (unsigned long long)identity->bytes, identity->sha256);
}

static int create_project_migration_copy(
    int root_fd, dev_t root_device, const char *name, int source_fd,
    const struct project_migration_identity *source_identity,
    struct project_migration_identity *created_identity, int *created_fd) {
  int destination = openat(root_fd, name,
                           O_RDWR | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC,
                           0600);
  if (destination < 0) {
    return errno == EEXIST ? PROBLEM_CONFLICT : PROBLEM_DESTINATION;
  }
  struct stat created_before;
  if (fstat(destination, &created_before) != 0 ||
      !S_ISREG(created_before.st_mode) || created_before.st_nlink != 1 ||
      created_before.st_dev != root_device) {
    (void)fsync(root_fd);
    (void)close(destination);
    return PROBLEM_DESTINATION;
  }
  created_identity->device = (uint64_t)created_before.st_dev;
  created_identity->inode = (uint64_t)created_before.st_ino;
  created_identity->bytes = source_identity->bytes;
  created_identity->sha256 = source_identity->sha256;

  int outcome = lseek(source_fd, 0, SEEK_SET) < 0
                    ? PROBLEM_SOURCE
                    : copy_stream(source_fd, destination, source_identity->bytes,
                                  source_identity->sha256);
  if (outcome == 0 && fsync(destination) != 0) {
    outcome = PROBLEM_DESTINATION;
  }
  if (outcome == 0) {
    outcome = verify_project_migration_fd(destination, root_device,
                                          created_identity, NULL);
  }
  if (outcome == 0) {
    outcome = verify_held_project_migration_name(
        root_fd, root_device, name, destination, created_identity);
  }
  if (outcome != 0) {
    (void)fsync(root_fd);
    (void)close(destination);
    return outcome;
  }
  *created_fd = destination;
  return 0;
}

static int create_project_migration_commit_marker(
    int root_fd, dev_t root_device, const char *name,
    const char *previous_sha256, const char *published_sha256,
    const char *backup_name, const char *stage_name, const char *rollback_name,
    struct project_migration_identity *identity, char identity_sha256[65],
    int *created_fd) {
  char contents[512];
  const int contents_length = snprintf(
      contents, sizeof(contents), "v1-v2 %s %s %s %s %s\n", previous_sha256,
      published_sha256, backup_name, stage_name, rollback_name);
  if (contents_length <= 0 || (size_t)contents_length >= sizeof(contents)) {
    return PROBLEM_REQUEST;
  }
  int descriptor = openat(root_fd, name,
                          O_RDWR | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC,
                          0600);
  if (descriptor < 0) {
    return errno == EEXIST ? PROBLEM_RECOVERY : PROBLEM_DESTINATION;
  }
  struct stat metadata;
  if (fstat(descriptor, &metadata) != 0 || !S_ISREG(metadata.st_mode) ||
      metadata.st_nlink != 1 || metadata.st_dev != root_device ||
      metadata.st_size != 0) {
    (void)fsync(root_fd);
    (void)close(descriptor);
    return PROBLEM_RECOVERY;
  }
  identity->device = (uint64_t)metadata.st_dev;
  identity->inode = (uint64_t)metadata.st_ino;
  identity->bytes = (uint64_t)contents_length;
  unsigned char digest_bytes[CC_SHA256_DIGEST_LENGTH];
  CC_SHA256_CTX digest;
  (void)CC_SHA256_Init(&digest);
  (void)CC_SHA256_Update(&digest, contents, (CC_LONG)contents_length);
  (void)CC_SHA256_Final(digest_bytes, &digest);
  digest_hex(digest_bytes, identity_sha256);
  identity->sha256 = identity_sha256;
  size_t offset = 0;
  int outcome = 0;
  while (offset < (size_t)contents_length) {
    const ssize_t written = write(descriptor, contents + offset,
                                  (size_t)contents_length - offset);
    if (written < 0 && errno == EINTR) continue;
    if (written <= 0) {
      outcome = PROBLEM_DESTINATION;
      break;
    }
    offset += (size_t)written;
  }
  if (outcome == 0 && fsync(descriptor) != 0) {
    outcome = PROBLEM_DESTINATION;
  }
  if (outcome == 0) {
    outcome = verify_held_project_migration_name(
        root_fd, root_device, name, descriptor, identity);
  }
  if (outcome == 0 && fsync(root_fd) != 0) {
    outcome = PROBLEM_DESTINATION;
  }
  if (outcome != 0) {
    (void)close(descriptor);
    return PROBLEM_RECOVERY;
  }
  *created_fd = descriptor;
  return 0;
}

static int command_project_migration_write(int argc, char **argv) {
  uint64_t expected_bytes;
  const bool allow_existing = argc == 8 && strcmp(argv[5], "1") == 0;
  const bool inject_backup_publication_race =
      argc == 8 && strcmp(argv[7], "1") == 0;
  if (argc != 8 ||
      !(valid_project_backup_name(argv[2]) ||
        valid_project_stage_name(argv[2]) ||
        valid_project_rollback_name(argv[2])) ||
      !parse_decimal_u64(argv[3], &expected_bytes) ||
      expected_bytes > maximum_project_migration_bytes ||
      !valid_sha256(argv[4]) ||
      !(allow_existing || strcmp(argv[5], "0") == 0) ||
      (allow_existing && !valid_project_backup_name(argv[2])) ||
      (!allow_existing && valid_project_backup_name(argv[2])) ||
      (allow_existing && !valid_project_rollback_name(argv[6])) ||
      (!allow_existing && strcmp(argv[6], "-") != 0) ||
      !(strcmp(argv[7], "0") == 0 || strcmp(argv[7], "1") == 0) ||
      (inject_backup_publication_race && !allow_existing) ||
      (valid_project_backup_name(argv[2]) &&
       strcmp(argv[2] + strlen("project.json.backup-v1-"), argv[4]) != 0)) {
    return fail(PROBLEM_REQUEST);
  }
  dev_t root_device;
  if (!directory_fd_is_valid(3, &root_device)) {
    return fail(PROBLEM_DESTINATION);
  }

  if (allow_existing) {
    int existing = openat(3, argv[2],
                          O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC);
    if (existing >= 0) {
      struct project_migration_identity existing_identity = {0};
      const int existing_outcome = verify_existing_project_migration_backup(
          3, root_device, argv[2], existing, STDIN_FILENO, false,
          expected_bytes, argv[4], &existing_identity);
      (void)close(existing);
      if (existing_outcome != 0) {
        return fail((enum problem_kind)existing_outcome);
      }
      print_project_migration_identity(&existing_identity);
      return 0;
    }
    if (errno != ENOENT) return fail(PROBLEM_CONFLICT);
  }

  const char *destination_name = allow_existing ? argv[6] : argv[2];
  int destination = openat(3, destination_name,
                           O_RDWR | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC,
                           0600);
  if (destination < 0) {
    return fail(PROBLEM_RECOVERY);
  }

  struct stat created;
  if (fstat(destination, &created) != 0 || !S_ISREG(created.st_mode) ||
      created.st_nlink != 1 || created.st_dev != root_device) {
    (void)fsync(3);
    (void)close(destination);
    return fail(PROBLEM_RECOVERY);
  }
  struct project_migration_identity identity = {
      .device = (uint64_t)created.st_dev,
      .inode = (uint64_t)created.st_ino,
      .bytes = expected_bytes,
      .sha256 = argv[4],
  };
  int outcome = copy_stream(STDIN_FILENO, destination, expected_bytes, argv[4]);
  if (outcome == 0 && fsync(destination) != 0) {
    outcome = PROBLEM_DESTINATION;
  }
  if (outcome == 0) {
    outcome = verify_project_migration_fd(destination, root_device, &identity,
                                          NULL);
  }
  if (outcome == 0) {
    outcome = verify_held_project_migration_name(
        3, root_device, destination_name, destination, &identity);
  }
  if (outcome == 0 && fsync(3) != 0) outcome = PROBLEM_DESTINATION;
  if (outcome != 0) {
    (void)fsync(3);
    (void)close(destination);
    return fail(PROBLEM_RECOVERY);
  }
  if (allow_existing) {
    if (inject_backup_publication_race) {
      struct project_migration_identity raced_identity = {0};
      int raced_fd = -1;
      outcome = create_project_migration_copy(
          3, root_device, argv[2], destination, &identity, &raced_identity,
          &raced_fd);
      if (outcome == 0 && fsync(3) != 0) {
        outcome = PROBLEM_DESTINATION;
      }
      if (raced_fd >= 0) (void)close(raced_fd);
      if (outcome != 0) {
        (void)fsync(3);
        (void)close(destination);
        return fail(PROBLEM_RECOVERY);
      }
    }
    if (renameatx_np(3, destination_name, 3, argv[2], RENAME_EXCL) == 0) {
      outcome = verify_held_project_migration_name(
          3, root_device, argv[2], destination, &identity);
      if (outcome == 0 && fsync(3) != 0) outcome = PROBLEM_DESTINATION;
      if (outcome != 0) {
        (void)close(destination);
        return fail((enum problem_kind)outcome);
      }
    } else if (errno == EEXIST) {
      int existing = openat(3, argv[2],
                            O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC);
      struct project_migration_identity existing_identity = {0};
      outcome =
          existing < 0
              ? PROBLEM_CONFLICT
              : verify_existing_project_migration_backup(
                    3, root_device, argv[2], existing, destination, true,
                    expected_bytes, argv[4], &existing_identity);
      if (existing >= 0) (void)close(existing);
      (void)fsync(3);
      (void)close(destination);
      return fail(PROBLEM_RECOVERY);
    } else {
      (void)fsync(3);
      (void)close(destination);
      return fail(PROBLEM_RECOVERY);
    }
  }

  print_project_migration_identity(&identity);
  (void)close(destination);
  return 0;
}

static int open_project_migration_scan_directory(int root_fd,
                                                 dev_t root_device,
                                                 DIR **directory) {
  int scan_fd = openat(root_fd, ".",
                       O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
  struct stat root_metadata;
  struct stat scan_metadata;
  if (scan_fd < 0 || fstat(root_fd, &root_metadata) != 0 ||
      fstat(scan_fd, &scan_metadata) != 0 ||
      !S_ISDIR(scan_metadata.st_mode) ||
      scan_metadata.st_dev != root_device ||
      scan_metadata.st_dev != root_metadata.st_dev ||
      scan_metadata.st_ino != root_metadata.st_ino) {
    if (scan_fd >= 0) (void)close(scan_fd);
    return PROBLEM_DESTINATION;
  }
  *directory = fdopendir(scan_fd);
  if (*directory == NULL) {
    (void)close(scan_fd);
    return PROBLEM_DESTINATION;
  }
  return 0;
}

static int command_project_migration_assert_no_evidence(int argc,
                                                        char **argv) {
  (void)argv;
  if (argc != 2) return fail(PROBLEM_REQUEST);
  dev_t root_device;
  if (!directory_fd_is_valid(3, &root_device)) {
    return fail(PROBLEM_DESTINATION);
  }
  DIR *directory = NULL;
  int outcome =
      open_project_migration_scan_directory(3, root_device, &directory);
  if (outcome != 0) return fail((enum problem_kind)outcome);
  static const size_t maximum_entries = 4096;
  size_t entries = 0;
  errno = 0;
  for (;;) {
    struct dirent *entry = readdir(directory);
    if (entry == NULL) break;
    if (strcmp(entry->d_name, ".") == 0 || strcmp(entry->d_name, "..") == 0) {
      continue;
    }
    entries += 1;
    if (entries > maximum_entries) {
      outcome = PROBLEM_RESOURCE;
      break;
    }
    if (reserved_project_migration_evidence_name(entry->d_name)) {
      outcome = PROBLEM_RECOVERY;
      break;
    }
  }
  if (outcome == 0 && errno != 0) outcome = PROBLEM_DESTINATION;
  if (closedir(directory) != 0 && outcome == 0) {
    outcome = PROBLEM_DESTINATION;
  }
  return outcome == 0 ? 0 : fail((enum problem_kind)outcome);
}

static int open_project_migration_file_with_sha256(
    int root_fd, dev_t root_device, const char *name,
    const char *expected_sha256, struct project_migration_identity *identity,
    int *descriptor) {
  int candidate = openat(root_fd, name,
                         O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC);
  struct stat metadata;
  if (candidate < 0 || fstat(candidate, &metadata) != 0 ||
      !S_ISREG(metadata.st_mode) || metadata.st_nlink != 1 ||
      metadata.st_dev != root_device || metadata.st_size < 0 ||
      (uint64_t)metadata.st_size > maximum_project_migration_bytes) {
    if (candidate >= 0) (void)close(candidate);
    return PROBLEM_RECOVERY;
  }
  identity->device = (uint64_t)metadata.st_dev;
  identity->inode = (uint64_t)metadata.st_ino;
  identity->bytes = (uint64_t)metadata.st_size;
  identity->sha256 = expected_sha256;
  int outcome = verify_held_project_migration_name(
      root_fd, root_device, name, candidate, identity);
  if (outcome != 0) {
    (void)close(candidate);
    return PROBLEM_RECOVERY;
  }
  *descriptor = candidate;
  return 0;
}

static int read_project_migration_commit_record(
    int root_fd, dev_t root_device, const char *name,
    struct project_migration_commit_record *record,
    struct project_migration_identity *identity, char identity_sha256[65],
    int *descriptor) {
  int candidate = openat(root_fd, name,
                         O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC);
  struct stat before;
  if (candidate < 0 || fstat(candidate, &before) != 0 ||
      !S_ISREG(before.st_mode) || before.st_nlink != 1 ||
      before.st_dev != root_device || before.st_size <= 0 ||
      before.st_size >= 512) {
    if (candidate >= 0) (void)close(candidate);
    return PROBLEM_RECOVERY;
  }
  const struct file_snapshot before_snapshot = snapshot(&before);
  char contents[512];
  size_t total = 0;
  while (total < (size_t)before.st_size) {
    const ssize_t count = read_retry(candidate, contents + total,
                                     (size_t)before.st_size - total);
    if (count <= 0) {
      (void)close(candidate);
      return PROBLEM_RECOVERY;
    }
    total += (size_t)count;
  }
  unsigned char extra;
  struct stat after;
  struct stat named;
  if (read_retry(candidate, &extra, 1) != 0 ||
      fstat(candidate, &after) != 0 ||
      !matches_snapshot(&after, &before_snapshot) ||
      fstatat(root_fd, name, &named, AT_SYMLINK_NOFOLLOW) != 0 ||
      !matches_snapshot(&named, &before_snapshot)) {
    (void)close(candidate);
    return PROBLEM_RECOVERY;
  }
  contents[total] = '\0';
  int consumed = 0;
  const int fields = sscanf(
      contents, "v1-v2 %64s %64s %127s %127s %127s%n",
      record->previous_sha256, record->published_sha256, record->backup_name,
      record->stage_name, record->rollback_name, &consumed);
  char canonical[512];
  const int canonical_length = snprintf(
      canonical, sizeof(canonical), "v1-v2 %s %s %s %s %s\n",
      record->previous_sha256, record->published_sha256, record->backup_name,
      record->stage_name, record->rollback_name);
  if (fields != 5 || consumed < 0 || (size_t)consumed + 1 != total ||
      contents[consumed] != '\n' || !valid_sha256(record->previous_sha256) ||
      !valid_sha256(record->published_sha256) ||
      strcmp(record->previous_sha256, record->published_sha256) == 0 ||
      !valid_project_backup_name(record->backup_name) ||
      strcmp(record->backup_name + strlen("project.json.backup-v1-"),
             record->previous_sha256) != 0 ||
      !valid_project_stage_name(record->stage_name) ||
      !valid_project_rollback_name(record->rollback_name) ||
      canonical_length <= 0 || (size_t)canonical_length != total ||
      memcmp(canonical, contents, total) != 0) {
    (void)close(candidate);
    return PROBLEM_RECOVERY;
  }
  unsigned char digest_bytes[CC_SHA256_DIGEST_LENGTH];
  CC_SHA256_CTX digest;
  (void)CC_SHA256_Init(&digest);
  (void)CC_SHA256_Update(&digest, contents, (CC_LONG)total);
  (void)CC_SHA256_Final(digest_bytes, &digest);
  digest_hex(digest_bytes, identity_sha256);
  identity->device = (uint64_t)before.st_dev;
  identity->inode = (uint64_t)before.st_ino;
  identity->bytes = (uint64_t)total;
  identity->sha256 = identity_sha256;
  *descriptor = candidate;
  return 0;
}

static int command_project_migration_assert_committed_evidence(
    int argc, char **argv) {
  (void)argv;
  if (argc != 2) return fail(PROBLEM_REQUEST);
  dev_t root_device;
  if (!directory_fd_is_valid(3, &root_device)) {
    return fail(PROBLEM_DESTINATION);
  }
  DIR *directory = NULL;
  int outcome =
      open_project_migration_scan_directory(3, root_device, &directory);
  if (outcome != 0) return fail((enum problem_kind)outcome);
  static const size_t maximum_entries = 4096;
  size_t entries = 0;
  size_t evidence_count = 0;
  size_t committed_count = 0;
  char committed_name[128] = {0};
  errno = 0;
  for (;;) {
    struct dirent *entry = readdir(directory);
    if (entry == NULL) break;
    if (strcmp(entry->d_name, ".") == 0 || strcmp(entry->d_name, "..") == 0) {
      continue;
    }
    entries += 1;
    if (entries > maximum_entries) {
      outcome = PROBLEM_RESOURCE;
      break;
    }
    if (!reserved_project_migration_evidence_name(entry->d_name)) continue;
    evidence_count += 1;
    if (valid_project_committed_name(entry->d_name)) {
      committed_count += 1;
      if (committed_count == 1) {
        (void)snprintf(committed_name, sizeof(committed_name), "%s",
                       entry->d_name);
      }
    }
  }
  if (outcome == 0 && errno != 0) outcome = PROBLEM_DESTINATION;
  if (closedir(directory) != 0 && outcome == 0) {
    outcome = PROBLEM_DESTINATION;
  }
  if (outcome != 0) return fail((enum problem_kind)outcome);
  if (evidence_count == 0) return 0;
  if (evidence_count != 3 || committed_count != 1) {
    return fail(PROBLEM_RECOVERY);
  }

  struct project_migration_commit_record record;
  struct project_migration_identity marker_identity;
  struct project_migration_identity backup_identity;
  struct project_migration_identity stage_identity;
  struct project_migration_identity rollback_identity;
  char marker_sha256[65];
  int marker_fd = -1;
  int backup_fd = -1;
  int stage_fd = -1;
  int rollback_fd = -1;
  outcome = read_project_migration_commit_record(
      3, root_device, committed_name, &record, &marker_identity,
      marker_sha256, &marker_fd);
  if (outcome == 0) {
    outcome = open_project_migration_file_with_sha256(
        3, root_device, record.backup_name, record.previous_sha256,
        &backup_identity, &backup_fd);
  }
  if (outcome == 0) {
    outcome = open_project_migration_file_with_sha256(
        3, root_device, record.stage_name, record.previous_sha256,
        &stage_identity, &stage_fd);
  }
  if (outcome == 0) {
    outcome = open_project_migration_file_with_sha256(
        3, root_device, record.rollback_name, record.previous_sha256,
        &rollback_identity, &rollback_fd);
  }
  if (outcome == 0 &&
      (fsync(marker_fd) != 0 || fsync(backup_fd) != 0 || fsync(stage_fd) != 0 ||
       fsync(rollback_fd) != 0 || fsync(3) != 0)) {
    outcome = PROBLEM_RECOVERY;
  }
  if (outcome == 0) {
    outcome = verify_held_project_migration_name(
        3, root_device, committed_name, marker_fd, &marker_identity);
  }
  if (outcome == 0) {
    outcome = verify_held_project_migration_name(
        3, root_device, record.backup_name, backup_fd, &backup_identity);
  }
  if (outcome == 0) {
    outcome = verify_held_project_migration_name(
        3, root_device, record.stage_name, stage_fd, &stage_identity);
  }
  if (outcome == 0) {
    outcome = verify_held_project_migration_name(
        3, root_device, record.rollback_name, rollback_fd,
        &rollback_identity);
  }
  if (marker_fd >= 0) (void)close(marker_fd);
  if (backup_fd >= 0) (void)close(backup_fd);
  if (stage_fd >= 0) (void)close(stage_fd);
  if (rollback_fd >= 0) (void)close(rollback_fd);
  return outcome == 0 ? 0 : fail(PROBLEM_RECOVERY);
}

static int command_project_migration_verify(int argc, char **argv) {
  struct project_migration_identity expected;
  if (argc != 7 || !valid_project_migration_name(argv[2]) ||
      !parse_project_migration_identity(argv, 3, &expected) ||
      (valid_project_backup_name(argv[2]) &&
       strcmp(argv[2] + strlen("project.json.backup-v1-"), expected.sha256) !=
           0)) {
    return fail(PROBLEM_REQUEST);
  }
  dev_t root_device;
  if (!directory_fd_is_valid(3, &root_device)) {
    return fail(PROBLEM_DESTINATION);
  }
  int descriptor = -1;
  int outcome = open_verified_project_migration_file(
      3, root_device, argv[2], &expected, &descriptor);
  if (outcome == 0 && fsync(descriptor) != 0) {
    outcome = PROBLEM_DESTINATION;
  }
  if (outcome == 0) {
    outcome = verify_held_project_migration_name(
        3, root_device, argv[2], descriptor, &expected);
  }
  if (outcome == 0 && fsync(3) != 0) outcome = PROBLEM_DESTINATION;
  if (descriptor >= 0) (void)close(descriptor);
  if (outcome != 0) return fail((enum problem_kind)outcome);
  print_project_migration_identity(&expected);
  return 0;
}

static int rollback_project_migration_replace(
    int root_fd, dev_t root_device, const char *stage_name, int project_fd,
    const struct project_migration_identity *project_identity,
    const char *rollback_name, int rollback_fd,
    const struct project_migration_identity *rollback_identity) {
  int outcome;
  const int original_at_stage = verify_held_project_migration_name(
      root_fd, root_device, stage_name, project_fd, project_identity);
  if (original_at_stage == 0) {
    if (renameatx_np(root_fd, stage_name, root_fd, "project.json",
                     RENAME_SWAP) != 0) {
      return PROBLEM_DESTINATION;
    }
    outcome = verify_held_project_migration_name(
        root_fd, root_device, "project.json", project_fd, project_identity);
    if (outcome == 0) {
      if (outcome == 0 && fsync(project_fd) != 0) {
        outcome = PROBLEM_DESTINATION;
      }
      if (outcome == 0 && fsync(root_fd) != 0) {
        outcome = PROBLEM_DESTINATION;
      }
      if (outcome == 0) {
        outcome = verify_held_project_migration_name(
            root_fd, root_device, "project.json", project_fd,
            project_identity);
      }
      return outcome;
    }
  }

  /*
   * The original pathname was lost or changed during publication/rollback.
   * Restore from the separately fsynced copy and retain any unrecognised
   * displaced object under its reserved evidence name.
   */
  outcome = verify_held_project_migration_name(
      root_fd, root_device, rollback_name, rollback_fd, rollback_identity);
  if (outcome != 0) return PROBLEM_CONFLICT;
  if (renameatx_np(root_fd, rollback_name, root_fd, "project.json",
                   RENAME_SWAP) != 0) {
    return PROBLEM_DESTINATION;
  }
  outcome = verify_held_project_migration_name(
      root_fd, root_device, "project.json", rollback_fd, rollback_identity);
  if (outcome == 0 && fsync(rollback_fd) != 0) {
    outcome = PROBLEM_DESTINATION;
  }
  if (outcome == 0 && fsync(root_fd) != 0) outcome = PROBLEM_DESTINATION;
  if (outcome == 0) {
    outcome = verify_held_project_migration_name(
        root_fd, root_device, "project.json", rollback_fd, rollback_identity);
  }
  return outcome;
}

static int command_project_migration_replace(int argc, char **argv) {
  struct project_migration_identity stage_identity;
  struct project_migration_identity project_identity;
  struct project_migration_identity backup_identity;
  if (argc != 22 || !valid_project_stage_name(argv[2]) ||
      !parse_project_migration_identity(argv, 3, &stage_identity) ||
      !parse_project_migration_identity(argv, 7, &project_identity) ||
      !valid_project_backup_name(argv[11]) ||
      !parse_project_migration_identity(argv, 12, &backup_identity) ||
      strcmp(argv[11] + strlen("project.json.backup-v1-"),
             backup_identity.sha256) != 0 ||
      !valid_project_rollback_name(argv[16]) ||
      !(strcmp(argv[17], "0") == 0 || strcmp(argv[17], "1") == 0) ||
      !(strcmp(argv[18], "0") == 0 || strcmp(argv[18], "1") == 0) ||
      !(strcmp(argv[19], "0") == 0 || strcmp(argv[19], "1") == 0) ||
      !valid_project_committed_name(argv[20]) ||
      !(strcmp(argv[21], "0") == 0 || strcmp(argv[21], "1") == 0) ||
      (strcmp(argv[18], "1") == 0 && strcmp(argv[17], "0") == 0 &&
       strcmp(argv[19], "0") == 0) ||
      strcmp(argv[2], argv[16]) == 0 || strcmp(argv[2], argv[20]) == 0 ||
      strcmp(argv[16], argv[20]) == 0) {
    return fail(PROBLEM_REQUEST);
  }
  const bool inject_post_replace_failure = strcmp(argv[17], "1") == 0;
  const bool inject_rollback_failure = strcmp(argv[18], "1") == 0;
  const bool inject_stage_name_substitution = strcmp(argv[19], "1") == 0;
  const bool inject_post_commit_marker_substitution =
      strcmp(argv[21], "1") == 0;
  dev_t root_device;
  if (!directory_fd_is_valid(3, &root_device) ||
      (uint64_t)root_device != stage_identity.device ||
      (uint64_t)root_device != project_identity.device ||
      (uint64_t)root_device != backup_identity.device ||
      stage_identity.inode == project_identity.inode ||
      stage_identity.inode == backup_identity.inode ||
      project_identity.inode == backup_identity.inode ||
      backup_identity.bytes != project_identity.bytes ||
      strcmp(backup_identity.sha256, project_identity.sha256) != 0 ||
      strcmp(stage_identity.sha256, project_identity.sha256) == 0) {
    return fail(PROBLEM_RECOVERY);
  }

  int stage_fd = -1;
  int project_fd = -1;
  int backup_fd = -1;
  int rollback_fd = -1;
  int committed_fd = -1;
  struct project_migration_identity rollback_identity = {0};
  struct project_migration_identity committed_identity = {0};
  char committed_sha256[65] = {0};
  int outcome = open_verified_project_migration_file(
      3, root_device, argv[2], &stage_identity, &stage_fd);
  if (outcome == 0) {
    outcome = open_verified_project_migration_file(
        3, root_device, "project.json", &project_identity, &project_fd);
  }
  if (outcome == 0) {
    outcome = open_verified_project_migration_file(
        3, root_device, argv[11], &backup_identity, &backup_fd);
  }
  if (outcome == 0) {
    outcome = create_project_migration_copy(
        3, root_device, argv[16], project_fd, &project_identity,
        &rollback_identity, &rollback_fd);
  }
  if (outcome == 0 &&
      (fsync(stage_fd) != 0 || fsync(project_fd) != 0 ||
       fsync(backup_fd) != 0 || fsync(rollback_fd) != 0 || fsync(3) != 0)) {
    outcome = PROBLEM_DESTINATION;
  }
  if (outcome == 0) {
    outcome = verify_held_project_migration_name(
        3, root_device, argv[2], stage_fd, &stage_identity);
  }
  if (outcome == 0) {
    outcome = verify_held_project_migration_name(
        3, root_device, "project.json", project_fd, &project_identity);
  }
  if (outcome == 0) {
    outcome = verify_held_project_migration_name(
        3, root_device, argv[11], backup_fd, &backup_identity);
  }
  if (outcome == 0) {
    outcome = verify_held_project_migration_name(
        3, root_device, argv[16], rollback_fd, &rollback_identity);
  }

  bool swapped = false;
  if (outcome == 0 && inject_stage_name_substitution &&
      renameatx_np(3, argv[2], 3, argv[16], RENAME_SWAP) != 0) {
    outcome = PROBLEM_DESTINATION;
  }
  if (outcome == 0) {
    if (renameatx_np(3, argv[2], 3, "project.json", RENAME_SWAP) != 0) {
      outcome = PROBLEM_DESTINATION;
    } else {
      swapped = true;
    }
  }
  if (outcome == 0) {
    outcome = verify_held_project_migration_name(
        3, root_device, "project.json", stage_fd, &stage_identity);
  }
  if (outcome == 0) {
    outcome = verify_held_project_migration_name(
        3, root_device, argv[2], project_fd, &project_identity);
  }
  if (outcome == 0) {
    outcome = verify_held_project_migration_name(
        3, root_device, argv[11], backup_fd, &backup_identity);
  }
  if (outcome == 0) {
    outcome = verify_held_project_migration_name(
        3, root_device, argv[16], rollback_fd, &rollback_identity);
  }
  if (outcome == 0 &&
      (fsync(stage_fd) != 0 || fsync(project_fd) != 0 ||
       fsync(backup_fd) != 0 || fsync(rollback_fd) != 0 || fsync(3) != 0)) {
    outcome = PROBLEM_DESTINATION;
  }
  if (outcome == 0) {
    outcome = verify_held_project_migration_name(
        3, root_device, "project.json", stage_fd, &stage_identity);
  }
  if (outcome == 0) {
    outcome = verify_held_project_migration_name(
        3, root_device, argv[2], project_fd, &project_identity);
  }
  if (outcome == 0) {
    outcome = verify_held_project_migration_name(
        3, root_device, argv[11], backup_fd, &backup_identity);
  }
  if (outcome == 0) {
    outcome = verify_held_project_migration_name(
        3, root_device, argv[16], rollback_fd, &rollback_identity);
  }
  if (outcome == 0 && inject_post_replace_failure) {
    outcome = PROBLEM_DESTINATION;
  }
  if (swapped && outcome == 0) {
    outcome = create_project_migration_commit_marker(
        3, root_device, argv[20], project_identity.sha256,
        stage_identity.sha256, argv[11], argv[2], argv[16],
        &committed_identity, committed_sha256, &committed_fd);
  }
  if (outcome == 0) {
    outcome = verify_held_project_migration_name(
        3, root_device, "project.json", stage_fd, &stage_identity);
  }
  if (outcome == 0) {
    outcome = verify_held_project_migration_name(
        3, root_device, argv[2], project_fd, &project_identity);
  }
  if (outcome == 0) {
    outcome = verify_held_project_migration_name(
        3, root_device, argv[11], backup_fd, &backup_identity);
  }
  if (outcome == 0) {
    outcome = verify_held_project_migration_name(
        3, root_device, argv[16], rollback_fd, &rollback_identity);
  }
  if (outcome == 0) {
    outcome = verify_held_project_migration_name(
        3, root_device, argv[20], committed_fd, &committed_identity);
  }
  if (outcome == 0 &&
      (fsync(stage_fd) != 0 || fsync(project_fd) != 0 ||
       fsync(backup_fd) != 0 || fsync(rollback_fd) != 0 ||
       fsync(committed_fd) != 0 || fsync(3) != 0)) {
    outcome = PROBLEM_DESTINATION;
  }
  if (outcome == 0 && inject_post_commit_marker_substitution &&
      renameatx_np(3, argv[20], 3, argv[2], RENAME_SWAP) != 0) {
    outcome = PROBLEM_DESTINATION;
  }
  if (outcome == 0) {
    outcome = verify_held_project_migration_name(
        3, root_device, "project.json", stage_fd, &stage_identity);
  }
  if (outcome == 0) {
    outcome = verify_held_project_migration_name(
        3, root_device, argv[2], project_fd, &project_identity);
  }
  if (outcome == 0) {
    outcome = verify_held_project_migration_name(
        3, root_device, argv[11], backup_fd, &backup_identity);
  }
  if (outcome == 0) {
    outcome = verify_held_project_migration_name(
        3, root_device, argv[16], rollback_fd, &rollback_identity);
  }
  if (outcome == 0) {
    outcome = verify_held_project_migration_name(
        3, root_device, argv[20], committed_fd, &committed_identity);
  }

  if (swapped && outcome != 0) {
    int rollback_outcome =
        inject_rollback_failure
            ? PROBLEM_RECOVERY
            : rollback_project_migration_replace(
                  3, root_device, argv[2], project_fd, &project_identity,
                  argv[16], rollback_fd, &rollback_identity);
    if (rollback_outcome == 0) {
      rollback_outcome = verify_held_project_migration_name(
          3, root_device, argv[11], backup_fd, &backup_identity);
    }
    if (stage_fd >= 0) (void)close(stage_fd);
    if (project_fd >= 0) (void)close(project_fd);
    if (backup_fd >= 0) (void)close(backup_fd);
    if (rollback_fd >= 0) (void)close(rollback_fd);
    if (committed_fd >= 0) (void)close(committed_fd);
    return fail(PROBLEM_RECOVERY);
  }

  if (!swapped) {
    (void)fsync(3);
    if (stage_fd >= 0) (void)close(stage_fd);
    if (project_fd >= 0) (void)close(project_fd);
    if (backup_fd >= 0) (void)close(backup_fd);
    if (rollback_fd >= 0) (void)close(rollback_fd);
    if (committed_fd >= 0) (void)close(committed_fd);
    return fail(PROBLEM_RECOVERY);
  }

  /* The verified fsync above is the publication commit point. */

  if (stage_fd >= 0) (void)close(stage_fd);
  if (project_fd >= 0) (void)close(project_fd);
  if (backup_fd >= 0) (void)close(backup_fd);
  if (rollback_fd >= 0) (void)close(rollback_fd);
  if (committed_fd >= 0) (void)close(committed_fd);
  print_project_migration_identity(&stage_identity);
  return 0;
}

static int open_private_child_directory(int parent_fd, dev_t root_device,
                                        const char *name, int *child_fd) {
  bool created = false;
  if (mkdirat(parent_fd, name, 0700) == 0) {
    created = true;
  } else if (errno != EEXIST) {
    return PROBLEM_DESTINATION;
  }
  int descriptor = openat(parent_fd, name,
                          O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
  struct stat metadata;
  if (descriptor < 0 || fstat(descriptor, &metadata) != 0 ||
      !S_ISDIR(metadata.st_mode) || metadata.st_dev != root_device ||
      fchmod(descriptor, 0700) != 0 || fsync(descriptor) != 0 ||
      (created && fsync(parent_fd) != 0)) {
    if (descriptor >= 0) (void)close(descriptor);
    return PROBLEM_DESTINATION;
  }
  *child_fd = descriptor;
  return 0;
}

static int open_batch_diagnostic_directory(int root_fd, dev_t root_device,
                                           int *runtime_fd,
                                           int *diagnostic_fd) {
  int outcome = open_private_child_directory(
      root_fd, root_device, "runtime", runtime_fd);
  if (outcome == 0) {
    outcome = open_private_child_directory(
        *runtime_fd, root_device, "diagnostics", diagnostic_fd);
  }
  if (outcome == 0 && flock(*diagnostic_fd, LOCK_EX) != 0) {
    outcome = PROBLEM_DESTINATION;
  }
  return outcome;
}

static int sanitize_batch_diagnostic_pending_name(
    int diagnostic_fd, dev_t root_device, const char *name) {
  struct stat named;
  if (fstatat(diagnostic_fd, name, &named, AT_SYMLINK_NOFOLLOW) != 0) {
    return errno == ENOENT ? 0 : PROBLEM_DESTINATION;
  }
  if (S_ISLNK(named.st_mode) ||
      (S_ISREG(named.st_mode) && named.st_dev == root_device &&
       named.st_nlink != 1)) {
    return unlinkat(diagnostic_fd, name, 0) == 0 &&
                   fsync(diagnostic_fd) == 0
               ? 0
               : PROBLEM_RECOVERY;
  }
  if (!S_ISREG(named.st_mode) || named.st_dev != root_device) {
    return PROBLEM_CONFLICT;
  }
  int descriptor = openat(diagnostic_fd, name,
                          O_RDWR | O_NOFOLLOW | O_CLOEXEC);
  struct stat held;
  int outcome = 0;
  if (descriptor < 0 || fstat(descriptor, &held) != 0 ||
      !S_ISREG(held.st_mode) || held.st_nlink != 1 ||
      held.st_dev != named.st_dev || held.st_ino != named.st_ino ||
      ftruncate(descriptor, 0) != 0 || fsync(descriptor) != 0) {
    outcome = PROBLEM_RECOVERY;
  }
  struct stat current;
  if (outcome == 0 &&
      (fstatat(diagnostic_fd, name, &current, AT_SYMLINK_NOFOLLOW) != 0 ||
       !S_ISREG(current.st_mode) || current.st_dev != held.st_dev ||
       current.st_ino != held.st_ino ||
       unlinkat(diagnostic_fd, name, 0) != 0 || fsync(diagnostic_fd) != 0)) {
    outcome = PROBLEM_RECOVERY;
  }
  if (descriptor >= 0) (void)close(descriptor);
  return outcome;
}

static bool write_all_bytes(int descriptor, const char *contents,
                            size_t length) {
  size_t offset = 0;
  while (offset < length) {
    const ssize_t count = write(descriptor, contents + offset,
                                length - offset);
    if (count < 0 && errno == EINTR) continue;
    if (count <= 0) return false;
    offset += (size_t)count;
  }
  return true;
}

static int inspect_batch_diagnostic_session_slot(
    int diagnostic_fd, dev_t root_device, const char *name, bool *exists,
    uint64_t *generation) {
  struct stat named;
  if (fstatat(diagnostic_fd, name, &named, AT_SYMLINK_NOFOLLOW) != 0) {
    if (errno == ENOENT) {
      *exists = false;
      *generation = 0;
      return 0;
    }
    return PROBLEM_DESTINATION;
  }
  if (!S_ISREG(named.st_mode) || named.st_nlink != 1 ||
      named.st_dev != root_device || named.st_size <= 0 ||
      named.st_size > 20) {
    return PROBLEM_CONFLICT;
  }
  int descriptor = openat(diagnostic_fd, name,
                          O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC);
  struct stat held;
  char contents[21];
  const ssize_t count =
      descriptor < 0 ? -1 : read_retry(descriptor, contents, sizeof(contents) - 1);
  unsigned char extra;
  const ssize_t extra_count =
      count < 0 ? -1 : read_retry(descriptor, &extra, 1);
  struct stat after;
  struct stat current;
  int outcome = 0;
  if (descriptor < 0 || fstat(descriptor, &held) != 0 ||
      !S_ISREG(held.st_mode) || held.st_nlink != 1 ||
      held.st_dev != named.st_dev || held.st_ino != named.st_ino ||
      count != named.st_size || extra_count != 0 || fstat(descriptor, &after) != 0 ||
      after.st_dev != held.st_dev || after.st_ino != held.st_ino ||
      after.st_size != held.st_size || after.st_nlink != held.st_nlink ||
      fstatat(diagnostic_fd, name, &current, AT_SYMLINK_NOFOLLOW) != 0 ||
      current.st_dev != held.st_dev || current.st_ino != held.st_ino) {
    outcome = PROBLEM_CONFLICT;
  } else {
    contents[count] = '\0';
    if (!parse_decimal_u64(contents, generation) || *generation == 0) {
      outcome = PROBLEM_CONFLICT;
    }
  }
  if (descriptor >= 0) (void)close(descriptor);
  if (outcome == 0) *exists = true;
  return outcome;
}

static int sanitize_failed_batch_diagnostic_stage(
    int diagnostic_fd, int stage_fd, const struct stat *created,
    const char *published_name) {
  if (stage_fd < 0) return 0;
  int outcome = 0;
  if (ftruncate(stage_fd, 0) != 0 || fsync(stage_fd) != 0) {
    outcome = PROBLEM_RECOVERY;
  }
  if (created->st_ino != 0) {
    struct stat named;
    const int named_result = fstatat(
        diagnostic_fd, published_name, &named, AT_SYMLINK_NOFOLLOW);
    if (named_result == 0 &&
        (!S_ISREG(named.st_mode) || named.st_dev != created->st_dev ||
         named.st_ino != created->st_ino ||
         unlinkat(diagnostic_fd, published_name, 0) != 0)) {
      outcome = PROBLEM_RECOVERY;
    } else if (named_result != 0 && errno != ENOENT) {
      outcome = PROBLEM_RECOVERY;
    }
  }
  if (fsync(diagnostic_fd) != 0) outcome = PROBLEM_RECOVERY;
  return outcome;
}

static int reserve_batch_diagnostic_session(
    int diagnostic_fd, dev_t root_device, uint64_t *generation) {
  bool a_exists = false;
  bool b_exists = false;
  uint64_t a_generation = 0;
  uint64_t b_generation = 0;
  int outcome = inspect_batch_diagnostic_session_slot(
      diagnostic_fd, root_device, batch_diagnostic_session_a_name,
      &a_exists, &a_generation);
  if (outcome == 0) {
    outcome = inspect_batch_diagnostic_session_slot(
        diagnostic_fd, root_device, batch_diagnostic_session_b_name,
        &b_exists, &b_generation);
  }
  const uint64_t maximum =
      a_generation > b_generation ? a_generation : b_generation;
  if (outcome == 0 && maximum == UINT64_MAX) outcome = PROBLEM_RESOURCE;
  if (outcome != 0) return outcome;
  const uint64_t next = maximum + 1;
  const char *target = !a_exists
                           ? batch_diagnostic_session_a_name
                           : !b_exists
                                 ? batch_diagnostic_session_b_name
                                 : a_generation <= b_generation
                                       ? batch_diagnostic_session_a_name
                                       : batch_diagnostic_session_b_name;
  outcome = sanitize_batch_diagnostic_pending_name(
      diagnostic_fd, root_device, batch_diagnostic_session_pending_name);
  int stage_fd = -1;
  bool published = false;
  struct stat created = {0};
  if (outcome == 0) {
    stage_fd = openat(diagnostic_fd, batch_diagnostic_session_pending_name,
                      O_RDWR | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC,
                      0600);
    if (stage_fd < 0 || fstat(stage_fd, &created) != 0 ||
        !S_ISREG(created.st_mode) || created.st_nlink != 1 ||
        created.st_dev != root_device) {
      outcome = PROBLEM_CONFLICT;
    }
  }
  char contents[21];
  const int length = snprintf(contents, sizeof(contents), "%llu",
                              (unsigned long long)next);
  if (outcome == 0 &&
      (length <= 0 || (size_t)length >= sizeof(contents) ||
       !write_all_bytes(stage_fd, contents, (size_t)length) ||
       fchmod(stage_fd, 0600) != 0 || fsync(stage_fd) != 0)) {
    outcome = PROBLEM_DESTINATION;
  }
  struct stat completed;
  if (outcome == 0 &&
      (fstat(stage_fd, &completed) != 0 || !S_ISREG(completed.st_mode) ||
       completed.st_nlink != 1 || completed.st_dev != created.st_dev ||
       completed.st_ino != created.st_ino || completed.st_size != length)) {
    outcome = PROBLEM_DESTINATION;
  }
  if (outcome == 0 &&
      renameat(diagnostic_fd, batch_diagnostic_session_pending_name,
               diagnostic_fd, target) != 0) {
    outcome = PROBLEM_DESTINATION;
  } else if (outcome == 0) {
    published = true;
  }
  bool verified_exists = false;
  uint64_t verified_generation = 0;
  if (outcome == 0 &&
      (inspect_batch_diagnostic_session_slot(
           diagnostic_fd, root_device, target, &verified_exists,
           &verified_generation) != 0 ||
       !verified_exists || verified_generation != next ||
       fsync(diagnostic_fd) != 0)) {
    outcome = PROBLEM_DESTINATION;
  }
  if (outcome != 0) {
    const int cleanup = sanitize_failed_batch_diagnostic_stage(
        diagnostic_fd, stage_fd, &created,
        published ? target : batch_diagnostic_session_pending_name);
    if (cleanup != 0) outcome = cleanup;
  }
  if (stage_fd >= 0) (void)close(stage_fd);
  if (outcome == 0) *generation = next;
  return outcome;
}

static int current_batch_diagnostic_session_generation(
    int diagnostic_fd, dev_t root_device, uint64_t *generation) {
  bool a_exists = false;
  bool b_exists = false;
  uint64_t a_generation = 0;
  uint64_t b_generation = 0;
  int outcome = inspect_batch_diagnostic_session_slot(
      diagnostic_fd, root_device, batch_diagnostic_session_a_name,
      &a_exists, &a_generation);
  if (outcome == 0) {
    outcome = inspect_batch_diagnostic_session_slot(
        diagnostic_fd, root_device, batch_diagnostic_session_b_name,
        &b_exists, &b_generation);
  }
  if (outcome != 0) return outcome;
  if (!a_exists && !b_exists) return PROBLEM_CONFLICT;
  *generation = a_generation > b_generation ? a_generation : b_generation;
  return 0;
}

static int compare_batch_diagnostic_order(
    const struct batch_diagnostic_order *left,
    const struct batch_diagnostic_order *right) {
  if (left->session_generation < right->session_generation) return -1;
  if (left->session_generation > right->session_generation) return 1;
  if (left->sequence < right->sequence) return -1;
  if (left->sequence > right->sequence) return 1;
  return 0;
}

static bool set_batch_diagnostic_order(
    int descriptor, const struct batch_diagnostic_order *order) {
  char value[64];
  const int length = snprintf(
      value, sizeof(value), "%llu:%llu",
      (unsigned long long)order->session_generation,
      (unsigned long long)order->sequence);
  return length > 0 && (size_t)length < sizeof(value) &&
         fsetxattr(descriptor, batch_diagnostic_order_attribute, value,
                   (size_t)length, 0, 0) == 0;
}

static bool read_batch_diagnostic_order(
    int descriptor, struct batch_diagnostic_order *order) {
  char value[64];
  const ssize_t length = fgetxattr(
      descriptor, batch_diagnostic_order_attribute, value,
      sizeof(value) - 1, 0, 0);
  if (length <= 0 || (size_t)length >= sizeof(value)) return false;
  value[length] = '\0';
  char *separator = strchr(value, ':');
  if (separator == NULL || separator == value || separator[1] == '\0' ||
      strchr(separator + 1, ':') != NULL) {
    return false;
  }
  *separator = '\0';
  return parse_decimal_u64(value, &order->session_generation) &&
         order->session_generation > 0 &&
         parse_decimal_u64(separator + 1, &order->sequence) &&
         order->sequence > 0;
}

static int inspect_batch_diagnostic_destination(
    int diagnostic_fd, dev_t root_device, bool *exists,
    struct batch_diagnostic_order *order, struct stat *metadata) {
  struct stat named;
  if (fstatat(diagnostic_fd, batch_diagnostic_destination_name, &named,
              AT_SYMLINK_NOFOLLOW) != 0) {
    if (errno == ENOENT) {
      *exists = false;
      order->session_generation = 0;
      order->sequence = 0;
      return 0;
    }
    return PROBLEM_DESTINATION;
  }
  if (!S_ISREG(named.st_mode) || named.st_nlink != 1 ||
      named.st_dev != root_device) {
    return PROBLEM_CONFLICT;
  }
  int descriptor = openat(diagnostic_fd, batch_diagnostic_destination_name,
                          O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC);
  struct stat held;
  struct stat current;
  int outcome = 0;
  if (descriptor < 0 || fstat(descriptor, &held) != 0 ||
      !S_ISREG(held.st_mode) || held.st_nlink != 1 ||
      held.st_dev != named.st_dev || held.st_ino != named.st_ino ||
      !read_batch_diagnostic_order(descriptor, order) ||
      fstatat(diagnostic_fd, batch_diagnostic_destination_name, &current,
              AT_SYMLINK_NOFOLLOW) != 0 ||
      current.st_dev != held.st_dev || current.st_ino != held.st_ino ||
      current.st_size != held.st_size || current.st_nlink != held.st_nlink) {
    outcome = PROBLEM_CONFLICT;
  }
  if (descriptor >= 0) (void)close(descriptor);
  if (outcome == 0) {
    *exists = true;
    if (metadata != NULL) *metadata = held;
  }
  return outcome;
}

static int command_batch_diagnostic_begin_session(int argc, char **argv) {
  (void)argv;
  if (argc != 2) return fail(PROBLEM_REQUEST);
  dev_t root_device;
  if (!directory_fd_is_valid(3, &root_device)) {
    return fail(PROBLEM_DESTINATION);
  }
  int runtime_fd = -1;
  int diagnostic_fd = -1;
  uint64_t generation = 0;
  int outcome = open_batch_diagnostic_directory(
      3, root_device, &runtime_fd, &diagnostic_fd);
  if (outcome == 0) {
    outcome = sanitize_batch_diagnostic_pending_name(
        diagnostic_fd, root_device, batch_diagnostic_pending_name);
  }
  if (outcome == 0) {
    outcome = reserve_batch_diagnostic_session(
        diagnostic_fd, root_device, &generation);
  }
  if (diagnostic_fd >= 0) (void)close(diagnostic_fd);
  if (runtime_fd >= 0) (void)close(runtime_fd);
  if (outcome != 0) return fail((enum problem_kind)outcome);
  if (printf("%llu\n", (unsigned long long)generation) < 0 ||
      fflush(stdout) != 0) {
    return fail(PROBLEM_DESTINATION);
  }
  return 0;
}

static int command_batch_diagnostic_replace(int argc, char **argv) {
  uint64_t expected_bytes;
  struct batch_diagnostic_order requested_order;
  if (argc != 6 || !parse_decimal_u64(argv[2], &expected_bytes) ||
      expected_bytes > maximum_batch_diagnostic_bytes ||
      !valid_sha256(argv[3]) ||
      !parse_decimal_u64(argv[4], &requested_order.session_generation) ||
      requested_order.session_generation == 0 ||
      !parse_decimal_u64(argv[5], &requested_order.sequence) ||
      requested_order.sequence == 0) {
    return fail(PROBLEM_REQUEST);
  }
  dev_t root_device;
  if (!directory_fd_is_valid(3, &root_device)) {
    return fail(PROBLEM_DESTINATION);
  }

  int runtime_fd = -1;
  int diagnostic_fd = -1;
  int stage_fd = -1;
  bool published = false;
  struct stat created = {0};
  int outcome = open_batch_diagnostic_directory(
      3, root_device, &runtime_fd, &diagnostic_fd);
  if (outcome == 0) {
    outcome = sanitize_batch_diagnostic_pending_name(
        diagnostic_fd, root_device, batch_diagnostic_pending_name);
  }
  uint64_t current_generation = 0;
  if (outcome == 0) {
    outcome = current_batch_diagnostic_session_generation(
        diagnostic_fd, root_device, &current_generation);
  }
  if (outcome == 0 &&
      requested_order.session_generation > current_generation) {
    outcome = PROBLEM_CONFLICT;
  }
  bool existing = false;
  struct batch_diagnostic_order existing_order = {0};
  struct stat existing_metadata;
  if (outcome == 0) {
    outcome = inspect_batch_diagnostic_destination(
        diagnostic_fd, root_device, &existing, &existing_order,
        &existing_metadata);
  }
  if (outcome == 0) {
    stage_fd = openat(diagnostic_fd, batch_diagnostic_pending_name,
                      O_RDWR | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC,
                      0600);
    if (stage_fd < 0 || fstat(stage_fd, &created) != 0 ||
        !S_ISREG(created.st_mode) || created.st_nlink != 1 ||
        created.st_dev != root_device) {
      outcome = PROBLEM_CONFLICT;
    }
  }
  if (outcome == 0) {
    outcome = copy_stream(STDIN_FILENO, stage_fd, expected_bytes, argv[3]);
  }
  struct stat completed;
  if (outcome == 0 &&
      (fchmod(stage_fd, 0600) != 0 ||
       !set_batch_diagnostic_order(stage_fd, &requested_order) ||
       fsync(stage_fd) != 0 || fstat(stage_fd, &completed) != 0 ||
       !S_ISREG(completed.st_mode) || completed.st_nlink != 1 ||
       completed.st_dev != created.st_dev ||
       completed.st_ino != created.st_ino || completed.st_size < 0 ||
       (uint64_t)completed.st_size != expected_bytes)) {
    outcome = PROBLEM_DESTINATION;
  }
  if (outcome == 0) {
    outcome = inspect_batch_diagnostic_destination(
        diagnostic_fd, root_device, &existing, &existing_order,
        &existing_metadata);
  }
  if (outcome == 0 && existing &&
      compare_batch_diagnostic_order(&existing_order, &requested_order) >= 0) {
    const int cleanup = sanitize_failed_batch_diagnostic_stage(
        diagnostic_fd, stage_fd, &created, batch_diagnostic_pending_name);
    (void)close(stage_fd);
    (void)close(diagnostic_fd);
    (void)close(runtime_fd);
    return cleanup == 0 ? 0 : fail((enum problem_kind)cleanup);
  }
  if (outcome == 0 &&
      renameat(diagnostic_fd, batch_diagnostic_pending_name, diagnostic_fd,
               batch_diagnostic_destination_name) != 0) {
    outcome = PROBLEM_DESTINATION;
  } else if (outcome == 0) {
    published = true;
  }
  bool final_exists = false;
  struct batch_diagnostic_order final_order = {0};
  struct stat final_metadata;
  if (outcome == 0 &&
      (inspect_batch_diagnostic_destination(
           diagnostic_fd, root_device, &final_exists, &final_order,
           &final_metadata) != 0 ||
       !final_exists || final_metadata.st_dev != completed.st_dev ||
       final_metadata.st_ino != completed.st_ino ||
       final_metadata.st_size != completed.st_size ||
       compare_batch_diagnostic_order(&final_order, &requested_order) != 0 ||
       fsync(diagnostic_fd) != 0)) {
    outcome = PROBLEM_DESTINATION;
  }

  if (outcome != 0 && diagnostic_fd >= 0) {
    const int cleanup = sanitize_failed_batch_diagnostic_stage(
        diagnostic_fd, stage_fd, &created,
        published ? batch_diagnostic_destination_name
                  : batch_diagnostic_pending_name);
    if (cleanup != 0) outcome = cleanup;
  }
  if (stage_fd >= 0) (void)close(stage_fd);
  if (diagnostic_fd >= 0) (void)close(diagnostic_fd);
  if (runtime_fd >= 0) (void)close(runtime_fd);
  return outcome == 0 ? 0 : fail((enum problem_kind)outcome);
}

static int command_create_stage(int argc, char **argv) {
  if (argc != 3 || !valid_stage_name(argv[2])) return fail(PROBLEM_REQUEST);
  dev_t delivery_device;
  if (!directory_fd_is_valid(3, &delivery_device)) {
    return fail(PROBLEM_DESTINATION);
  }
  if (mkdirat(3, argv[2], 0700) != 0) {
    return fail(errno == EEXIST ? PROBLEM_CONFLICT : PROBLEM_DESTINATION);
  }
  int stage_fd = openat(3, argv[2],
                        O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
  struct stat metadata;
  if (stage_fd < 0 || fstat(stage_fd, &metadata) != 0 ||
      !S_ISDIR(metadata.st_mode) || metadata.st_dev != delivery_device ||
      fsync(stage_fd) != 0 || fsync(3) != 0) {
    if (stage_fd >= 0) (void)close(stage_fd);
    return fail(PROBLEM_DESTINATION);
  }
  (void)close(stage_fd);
  (void)printf("%llu %llu\n", (unsigned long long)metadata.st_dev,
               (unsigned long long)metadata.st_ino);
  return 0;
}

static int command_copy(int argc, char **argv) {
  uint64_t stage_device;
  uint64_t stage_inode;
  uint64_t expected_bytes;
  uint64_t expected_directory_count_u64;
  if (argc < 10 || !valid_stage_name(argv[2]) ||
      !parse_u64(argv[3], &stage_device) ||
      !parse_u64(argv[4], &stage_inode) ||
      !valid_relative_path(argv[5]) || !valid_relative_path(argv[6]) ||
      !parse_u64(argv[7], &expected_bytes) || !valid_sha256(argv[8]) ||
      !parse_u64(argv[9], &expected_directory_count_u64) ||
      expected_directory_count_u64 > 32 ||
      argc != 10 + (int)(expected_directory_count_u64 * 2)) {
    return fail(PROBLEM_REQUEST);
  }
  const size_t expected_directory_count =
      (size_t)expected_directory_count_u64;
  uint64_t expected_devices[32] = {0};
  uint64_t expected_inodes[32] = {0};
  for (size_t index = 0; index < expected_directory_count; index += 1) {
    if (!parse_u64(argv[10 + index * 2], &expected_devices[index]) ||
        !parse_u64(argv[11 + index * 2], &expected_inodes[index])) {
      return fail(PROBLEM_REQUEST);
    }
  }
  dev_t source_root_device;
  dev_t delivery_device;
  if (!directory_fd_is_valid(3, &source_root_device) ||
      !directory_fd_is_valid(4, &delivery_device) ||
      (uint64_t)delivery_device != stage_device) {
    return fail(PROBLEM_DESTINATION);
  }
  int source_fd = open_relative_regular_file(3, argv[5], source_root_device);
  struct stat source_before;
  if (source_fd < 0 || fstat(source_fd, &source_before) != 0 ||
      !S_ISREG(source_before.st_mode) || source_before.st_nlink != 1 ||
      source_before.st_size < 0 ||
      (uint64_t)source_before.st_size != expected_bytes) {
    if (source_fd >= 0) (void)close(source_fd);
    return fail(PROBLEM_SOURCE);
  }
  const struct file_snapshot source_snapshot = snapshot(&source_before);
  int stage_fd = open_stage(4, argv[2], stage_device, stage_inode);
  if (stage_fd < 0) {
    (void)close(source_fd);
    return fail(PROBLEM_DESTINATION);
  }
  int parent_fd = -1;
  char *leaf_name = NULL;
  uint64_t observed_devices[32] = {0};
  uint64_t observed_inodes[32] = {0};
  size_t observed_directory_count = 0;
  int destination_fd = open_destination_file(
      stage_fd, argv[6], delivery_device, expected_devices, expected_inodes,
      expected_directory_count, &parent_fd, &leaf_name, observed_devices,
      observed_inodes, &observed_directory_count);
  if (destination_fd < 0) {
    (void)close(stage_fd);
    (void)close(source_fd);
    return fail(PROBLEM_DESTINATION);
  }
  int outcome = copy_stream(source_fd, destination_fd, expected_bytes, argv[8]);
  struct stat source_after;
  struct stat destination_after;
  if (outcome == 0 &&
      (fstat(source_fd, &source_after) != 0 ||
       !matches_snapshot(&source_after, &source_snapshot))) {
    outcome = PROBLEM_SOURCE;
  }
  if (outcome == 0 &&
      (fstat(destination_fd, &destination_after) != 0 ||
       !S_ISREG(destination_after.st_mode) || destination_after.st_nlink != 1 ||
       destination_after.st_size < 0 ||
       (uint64_t)destination_after.st_size != expected_bytes ||
       fsync(destination_fd) != 0 || fsync(parent_fd) != 0)) {
    outcome = PROBLEM_DESTINATION;
  }
  (void)close(destination_fd);
  (void)close(source_fd);
  (void)close(stage_fd);
  if (outcome != 0) (void)unlinkat(parent_fd, leaf_name, 0);
  free(leaf_name);
  (void)close(parent_fd);
  if (outcome != 0) return fail((enum problem_kind)outcome);
  for (size_t index = 0; index < observed_directory_count; index += 1) {
    (void)printf("%llu %llu\n",
                 (unsigned long long)observed_devices[index],
                 (unsigned long long)observed_inodes[index]);
  }
  return 0;
}

static int command_write(int argc, char **argv) {
  uint64_t stage_device;
  uint64_t stage_inode;
  uint64_t expected_bytes;
  if (argc != 8 || !valid_stage_name(argv[2]) ||
      !parse_u64(argv[3], &stage_device) ||
      !parse_u64(argv[4], &stage_inode) ||
      !valid_relative_path(argv[5]) ||
      !parse_u64(argv[6], &expected_bytes) || !valid_sha256(argv[7])) {
    return fail(PROBLEM_REQUEST);
  }
  dev_t delivery_device;
  if (!directory_fd_is_valid(3, &delivery_device) ||
      (uint64_t)delivery_device != stage_device) {
    return fail(PROBLEM_DESTINATION);
  }
  int stage_fd = open_stage(3, argv[2], stage_device, stage_inode);
  if (stage_fd < 0) return fail(PROBLEM_DESTINATION);
  int parent_fd = -1;
  char *leaf_name = NULL;
  uint64_t observed_devices[32] = {0};
  uint64_t observed_inodes[32] = {0};
  size_t observed_directory_count = 0;
  int destination_fd = open_destination_file(
      stage_fd, argv[5], delivery_device, NULL, NULL, 0, &parent_fd,
      &leaf_name, observed_devices, observed_inodes,
      &observed_directory_count);
  if (destination_fd < 0) {
    (void)close(stage_fd);
    return fail(PROBLEM_DESTINATION);
  }
  int outcome = copy_stream(STDIN_FILENO, destination_fd, expected_bytes, argv[7]);
  struct stat destination_after;
  if (outcome == 0 &&
      (fstat(destination_fd, &destination_after) != 0 ||
       !S_ISREG(destination_after.st_mode) || destination_after.st_nlink != 1 ||
       destination_after.st_size < 0 ||
       (uint64_t)destination_after.st_size != expected_bytes ||
       fsync(destination_fd) != 0 || fsync(parent_fd) != 0)) {
    outcome = PROBLEM_DESTINATION;
  }
  (void)close(destination_fd);
  (void)close(stage_fd);
  if (outcome != 0) (void)unlinkat(parent_fd, leaf_name, 0);
  free(leaf_name);
  (void)close(parent_fd);
  return outcome == 0 ? 0 : fail((enum problem_kind)outcome);
}

static int command_publish(int argc, char **argv) {
  uint64_t stage_device;
  uint64_t stage_inode;
  if (argc != 6 || !valid_stage_name(argv[2]) ||
      !parse_u64(argv[3], &stage_device) ||
      !parse_u64(argv[4], &stage_inode) || !valid_single_name(argv[5])) {
    return fail(PROBLEM_REQUEST);
  }
  dev_t delivery_device;
  if (!directory_fd_is_valid(3, &delivery_device) ||
      (uint64_t)delivery_device != stage_device) {
    return fail(PROBLEM_DESTINATION);
  }
  int stage_fd = open_stage(3, argv[2], stage_device, stage_inode);
  if (stage_fd < 0) return fail(PROBLEM_DESTINATION);
  if (fsync(stage_fd) != 0) {
    (void)close(stage_fd);
    return fail(PROBLEM_DESTINATION);
  }
  if (renameatx_np(3, argv[2], 3, argv[5], RENAME_EXCL) != 0) {
    (void)close(stage_fd);
    return fail(errno == EEXIST ? PROBLEM_CONFLICT : PROBLEM_DESTINATION);
  }
  struct stat published;
  const bool published_identity_matches =
      fstatat(3, argv[5], &published, AT_SYMLINK_NOFOLLOW) == 0 &&
      S_ISDIR(published.st_mode) &&
      same_identity(&published, stage_device, stage_inode);
  struct stat held;
  const bool held_identity_matches =
      fstat(stage_fd, &held) == 0 && S_ISDIR(held.st_mode) &&
      same_identity(&held, stage_device, stage_inode);
  (void)close(stage_fd);
  if (!published_identity_matches || !held_identity_matches) {
    return fail(PROBLEM_DESTINATION);
  }
  return fsync(3) == 0 ? 0 : fail(PROBLEM_DESTINATION);
}

static int retain_stage(int delivery_fd, const char *stage_name,
                        const char *retained_name, uint64_t expected_device,
                        uint64_t expected_inode) {
  if (!valid_stage_name(stage_name) || !valid_retained_name(retained_name)) {
    return PROBLEM_REQUEST;
  }
  int stage_fd = open_stage(delivery_fd, stage_name, expected_device,
                            expected_inode);
  if (stage_fd < 0) return PROBLEM_DESTINATION;
  if (renameatx_np(delivery_fd, stage_name, delivery_fd, retained_name,
                   RENAME_EXCL) != 0) {
    (void)close(stage_fd);
    return errno == EEXIST ? PROBLEM_CONFLICT : PROBLEM_DESTINATION;
  }
  struct stat retained;
  struct stat held;
  const bool identity_matches =
      fstatat(delivery_fd, retained_name, &retained, AT_SYMLINK_NOFOLLOW) == 0 &&
      S_ISDIR(retained.st_mode) &&
      same_identity(&retained, expected_device, expected_inode) &&
      fstat(stage_fd, &held) == 0 && S_ISDIR(held.st_mode) &&
      same_identity(&held, expected_device, expected_inode);
  (void)close(stage_fd);
  if (!identity_matches || fsync(delivery_fd) != 0) {
    return PROBLEM_DESTINATION;
  }
  return 0;
}

static int command_retain_stage(int argc, char **argv) {
  uint64_t stage_device;
  uint64_t stage_inode;
  if (argc != 6 || !valid_stage_name(argv[2]) ||
      !valid_retained_name(argv[3]) ||
      !parse_u64(argv[4], &stage_device) ||
      !parse_u64(argv[5], &stage_inode)) {
    return fail(PROBLEM_REQUEST);
  }
  dev_t delivery_device;
  if (!directory_fd_is_valid(3, &delivery_device) ||
      (uint64_t)delivery_device != stage_device) {
    return fail(PROBLEM_DESTINATION);
  }
  int outcome = retain_stage(3, argv[2], argv[3], stage_device, stage_inode);
  return outcome == 0 ? 0 : fail((enum problem_kind)outcome);
}

static int command_recover(int argc, char **argv) {
  uint64_t expected_device;
  uint64_t maximum_scan_entries;
  uint64_t maximum_stages;
  uint64_t maximum_tree_entries;
  if (argc != 6 || !parse_u64(argv[2], &expected_device) ||
      !parse_u64(argv[3], &maximum_scan_entries) ||
      !parse_u64(argv[4], &maximum_stages) ||
      !parse_u64(argv[5], &maximum_tree_entries)) {
    return fail(PROBLEM_REQUEST);
  }
  (void)maximum_tree_entries;
  dev_t delivery_device;
  if (!directory_fd_is_valid(3, &delivery_device) ||
      (uint64_t)delivery_device != expected_device) {
    return fail(PROBLEM_DESTINATION);
  }
  int duplicate = dup(3);
  DIR *directory = duplicate < 0 ? NULL : fdopendir(duplicate);
  if (directory == NULL) {
    if (duplicate >= 0) (void)close(duplicate);
    return fail(PROBLEM_DESTINATION);
  }
  uint64_t scanned = 0;
  uint64_t recovered = 0;
  int outcome = 0;
  struct dirent *entry = NULL;
  while ((entry = readdir(directory)) != NULL) {
    if (strcmp(entry->d_name, ".") == 0 || strcmp(entry->d_name, "..") == 0) {
      continue;
    }
    scanned += 1;
    if (scanned > maximum_scan_entries) {
      outcome = PROBLEM_RESOURCE;
      break;
    }
    if (!valid_stage_name(entry->d_name)) continue;
    recovered += 1;
    if (recovered > maximum_stages) {
      outcome = PROBLEM_RESOURCE;
      break;
    }
    struct stat metadata;
    if (fstatat(3, entry->d_name, &metadata, AT_SYMLINK_NOFOLLOW) != 0 ||
        !S_ISDIR(metadata.st_mode) || metadata.st_dev != delivery_device) {
      outcome = PROBLEM_DESTINATION;
      break;
    }
    static const char stage_prefix[] = ".delivery-bundle-stage-";
    char retained_name[sizeof(".delivery-bundle-retained-") + 36];
    const int written = snprintf(
        retained_name, sizeof(retained_name), ".delivery-bundle-retained-%s",
        entry->d_name + sizeof(stage_prefix) - 1);
    if (written <= 0 || (size_t)written >= sizeof(retained_name)) {
      outcome = PROBLEM_DESTINATION;
      break;
    }
    outcome = retain_stage(3, entry->d_name, retained_name,
                           (uint64_t)metadata.st_dev,
                           (uint64_t)metadata.st_ino);
    if (outcome != 0) break;
  }
  (void)closedir(directory);
  if (outcome == 0 && recovered > 0 && fsync(3) != 0) {
    outcome = PROBLEM_DESTINATION;
  }
  return outcome == 0 ? 0 : fail((enum problem_kind)outcome);
}

int main(int argc, char **argv) {
  if (argc < 2) return fail(PROBLEM_REQUEST);
  if (strcmp(argv[1], "project-migration-assert-no-evidence") == 0) {
    return command_project_migration_assert_no_evidence(argc, argv);
  }
  if (strcmp(argv[1], "project-migration-assert-committed-evidence") == 0) {
    return command_project_migration_assert_committed_evidence(argc, argv);
  }
  if (strcmp(argv[1], "project-migration-write") == 0) {
    return command_project_migration_write(argc, argv);
  }
  if (strcmp(argv[1], "project-migration-verify") == 0) {
    return command_project_migration_verify(argc, argv);
  }
  if (strcmp(argv[1], "project-migration-replace") == 0) {
    return command_project_migration_replace(argc, argv);
  }
  if (strcmp(argv[1], "batch-diagnostic-replace") == 0) {
    return command_batch_diagnostic_replace(argc, argv);
  }
  if (strcmp(argv[1], "batch-diagnostic-begin-session") == 0) {
    return command_batch_diagnostic_begin_session(argc, argv);
  }
  if (strcmp(argv[1], "create-stage") == 0) {
    return command_create_stage(argc, argv);
  }
  if (strcmp(argv[1], "copy") == 0) return command_copy(argc, argv);
  if (strcmp(argv[1], "write") == 0) return command_write(argc, argv);
  if (strcmp(argv[1], "publish") == 0) return command_publish(argc, argv);
  if (strcmp(argv[1], "retain-stage") == 0) {
    return command_retain_stage(argc, argv);
  }
  if (strcmp(argv[1], "recover") == 0) return command_recover(argc, argv);
  return fail(PROBLEM_REQUEST);
}
