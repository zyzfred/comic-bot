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
#include <sys/stat.h>
#include <sys/stdio.h>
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
  PROBLEM_CONFLICT = 7
};

struct file_snapshot {
  dev_t device;
  ino_t inode;
  off_t size;
  struct timespec modified_at;
  struct timespec changed_at;
  nlink_t links;
};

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
