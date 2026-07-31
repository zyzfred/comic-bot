#define _DARWIN_C_SOURCE 1
#define _POSIX_C_SOURCE 200809L

#include <errno.h>
#include <fcntl.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdio.h>
#include <string.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>

#ifndef O_DIRECTORY
#define O_DIRECTORY 0
#endif

#ifndef O_CLOEXEC
#define O_CLOEXEC 0
#endif

#ifndef RECOVERY_DELAY_NANOSECONDS
#define RECOVERY_DELAY_NANOSECONDS 0L
#endif

#ifndef SESSION_OUTPUT_CHILD_DELAY_NANOSECONDS
#define SESSION_OUTPUT_CHILD_DELAY_NANOSECONDS 0L
#endif

static int open_private_directory(int parent, const char *name) {
  if (mkdirat(parent, name, 0700) != 0 && errno != EEXIST) return -1;
  return openat(parent, name,
                O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
}

static bool write_all(int descriptor, const char *contents, size_t length) {
  size_t offset = 0;
  while (offset < length) {
    const ssize_t written = write(descriptor, contents + offset,
                                  length - offset);
    if (written < 0 && errno == EINTR) continue;
    if (written <= 0) return false;
    offset += (size_t)written;
  }
  return true;
}

int main(int argc, char **argv) {
  if (argc == 2 &&
      strcmp(argv[1], "batch-diagnostic-begin-session") == 0) {
    const struct timespec delay = {
        .tv_sec = 0,
        .tv_nsec = RECOVERY_DELAY_NANOSECONDS,
    };
    struct timespec remaining = delay;
    while ((remaining.tv_sec > 0 || remaining.tv_nsec > 0) &&
           nanosleep(&remaining, &remaining) != 0 && errno == EINTR) {
    }
    if (SESSION_OUTPUT_CHILD_DELAY_NANOSECONDS > 0) {
      const pid_t output_child = fork();
      if (output_child < 0) return 2;
      if (output_child > 0) return 0;
      const struct timespec output_delay = {
          .tv_sec = 0,
          .tv_nsec = SESSION_OUTPUT_CHILD_DELAY_NANOSECONDS,
      };
      remaining = output_delay;
      while (nanosleep(&remaining, &remaining) != 0 && errno == EINTR) {
      }
      _exit(write_all(STDOUT_FILENO, "1\n", 2) ? 0 : 2);
    }
    return write_all(STDOUT_FILENO, "1\n", 2) ? 0 : 2;
  }
  if (argc != 6 || strcmp(argv[1], "batch-diagnostic-replace") != 0) {
    return 2;
  }
  char contents[4096];
  size_t length = 0;
  for (;;) {
    const ssize_t count = read(STDIN_FILENO, contents + length,
                               sizeof(contents) - length - 1);
    if (count < 0 && errno == EINTR) continue;
    if (count < 0 ||
        (count > 0 && (size_t)count >= sizeof(contents) - length)) {
      return 3;
    }
    if (count == 0) break;
    length += (size_t)count;
  }
  contents[length] = '\0';

  const int runtime = open_private_directory(3, "runtime");
  const int diagnostics =
      runtime < 0 ? -1 : open_private_directory(runtime, "diagnostics");
  if (diagnostics < 0) {
    if (runtime >= 0) (void)close(runtime);
    return 4;
  }
  if (strstr(contents, "agent_run_first") != NULL) {
    const struct timespec delay = {.tv_sec = 0, .tv_nsec = 200000000L};
    struct timespec remaining = delay;
    while (nanosleep(&remaining, &remaining) != 0 && errno == EINTR) {
    }
  }
  const int destination = openat(
      diagnostics, "latest-batch-agent-failure.v1.json",
      O_WRONLY | O_CREAT | O_TRUNC | O_NOFOLLOW | O_CLOEXEC, 0600);
  const bool succeeded =
      destination >= 0 && write_all(destination, contents, length) &&
      fchmod(destination, 0600) == 0 && fsync(destination) == 0 &&
      fsync(diagnostics) == 0;
  if (destination >= 0) (void)close(destination);
  (void)close(diagnostics);
  (void)close(runtime);
  return succeeded ? 0 : 5;
}
