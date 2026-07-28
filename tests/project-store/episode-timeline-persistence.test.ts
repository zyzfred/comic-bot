import { createHash } from "node:crypto";
import {
  link,
  lstat,
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, test, vi } from "vitest";

import { EpisodeTimelineStore } from "../../src/project-store/episode-timeline-store";
import type {
  CompiledEpisode,
  VerifiedNarrationAlignmentArtifact,
} from "../../src/shared/episode-timeline-contract";

const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryRoots
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

test("Episode, Timeline, and SRT publish as one content-addressed readable generation", async () => {
  const packagePath = await createPackageRoot();
  const store = new EpisodeTimelineStore();

  const [written] = await store.writeCompilation(packagePath, [fixture()]);
  const reopened = await store.readEpisodeBundle(
    packagePath,
    written!.reference,
  );

  expect(reopened).toEqual(written);
  expect(written!.reference).toMatchObject({
    relativePath: expect.stringMatching(
      /^episodes\/episode_persistence_001\/episode\.[a-f0-9]{64}\.json$/u,
    ),
    timelinePath: expect.stringMatching(
      /^episodes\/episode_persistence_001\/timeline\.[a-f0-9]{64}\.json$/u,
    ),
    srtPath: expect.stringMatching(
      /^episodes\/episode_persistence_001\/subtitles\.[a-f0-9]{64}\.srt$/u,
    ),
  });
});

test("Episode reads preserve the single-link regular-file boundary", async () => {
  const packagePath = await createPackageRoot();
  const store = new EpisodeTimelineStore();
  const [written] = await store.writeCompilation(packagePath, [fixture()]);
  await link(
    join(packagePath, written!.reference.relativePath),
    join(packagePath, "episode-hard-link.json"),
  );

  await expect(
    store.readEpisodeBundle(packagePath, written!.reference),
  ).rejects.toMatchObject({ code: "episode_timeline.artifact_invalid" });
});

test("Episode retry converges an interrupted owned stage pair to one link", async () => {
  const packagePath = await createPackageRoot();
  const store = new EpisodeTimelineStore();
  const [written] = await store.writeCompilation(packagePath, [fixture()]);
  const destination = join(packagePath, written!.reference.relativePath);
  const stagePath = artifactStagePath(
    packagePath,
    written!.reference,
    "123e4567-e89b-42d3-a456-426614174000",
  );
  await link(destination, stagePath);
  expect((await lstat(destination, { bigint: true })).nlink).toBe(2n);

  const retryStore = new EpisodeTimelineStore();
  const [retried] = await retryStore.writeCompilation(packagePath, [fixture()]);
  const reopened = await retryStore.readEpisodeBundle(packagePath, retried!.reference);

  expect(reopened).toEqual(written);
  expect((await lstat(destination, { bigint: true })).nlink).toBe(1n);
  await expect(lstat(stagePath)).rejects.toMatchObject({ code: "ENOENT" });
});

test("Episode retry preserves every same-binding stage when the candidate is ambiguous", async () => {
  const packagePath = await createPackageRoot();
  const store = new EpisodeTimelineStore();
  const [written] = await store.writeCompilation(packagePath, [fixture()]);
  const destination = join(packagePath, written!.reference.relativePath);
  const ownedStagePath = artifactStagePath(
    packagePath,
    written!.reference,
    "123e4567-e89b-42d3-a456-426614174010",
  );
  const otherStagePath = artifactStagePath(
    packagePath,
    written!.reference,
    "123e4567-e89b-42d3-a456-426614174011",
  );
  await link(destination, ownedStagePath);
  await writeFile(otherStagePath, await readFile(destination));

  await expect(
    new EpisodeTimelineStore().writeCompilation(packagePath, [fixture()]),
  ).rejects.toMatchObject({ code: "project.recovery_required" });
  expect((await lstat(destination, { bigint: true })).nlink).toBe(2n);
  expect((await lstat(ownedStagePath, { bigint: true })).nlink).toBe(2n);
  expect((await lstat(otherStagePath, { bigint: true })).nlink).toBe(1n);
});

test("Episode retry leaves an incorrectly bound stage pair untouched", async () => {
  const packagePath = await createPackageRoot();
  const store = new EpisodeTimelineStore();
  const [written] = await store.writeCompilation(packagePath, [fixture()]);
  const destination = join(packagePath, written!.reference.relativePath);
  const stagePath = join(
    packagePath,
    `${artifactStagePrefix}${"0".repeat(64)}-` +
      `${written!.reference.episodeSha256}-` +
      "123e4567-e89b-42d3-a456-426614174001",
  );
  await link(destination, stagePath);

  await expect(
    new EpisodeTimelineStore().writeCompilation(packagePath, [fixture()]),
  ).rejects.toMatchObject({ reason: "not_regular" });
  expect((await lstat(destination, { bigint: true })).nlink).toBe(2n);
  expect((await lstat(stagePath, { bigint: true })).nlink).toBe(2n);
});

test("Episode retry fails closed on a reserved stage symlink", async () => {
  const packagePath = await createPackageRoot();
  const store = new EpisodeTimelineStore();
  const [written] = await store.writeCompilation(packagePath, [fixture()]);
  const destination = join(packagePath, written!.reference.relativePath);
  const unownedLink = join(packagePath, "episode-unowned-hard-link.json");
  const stagePath = artifactStagePath(
    packagePath,
    written!.reference,
    "123e4567-e89b-42d3-a456-426614174002",
  );
  await link(destination, unownedLink);
  await symlink(destination, stagePath);

  await expect(
    new EpisodeTimelineStore().writeCompilation(packagePath, [fixture()]),
  ).rejects.toMatchObject({ code: "project.recovery_required" });
  expect((await lstat(destination, { bigint: true })).nlink).toBe(2n);
  expect((await lstat(stagePath)).isSymbolicLink()).toBe(true);
});

test("Episode retry bounds every reserved stage-prefix entry", async () => {
  const packagePath = await createPackageRoot();
  const store = new EpisodeTimelineStore();
  const [written] = await store.writeCompilation(packagePath, [fixture()]);
  const destination = join(packagePath, written!.reference.relativePath);
  const stagePath = artifactStagePath(
    packagePath,
    written!.reference,
    "123e4567-e89b-42d3-a456-426614174003",
  );
  await link(destination, stagePath);
  await Promise.all(
    Array.from({ length: 64 }, (_, index) => {
      const suffix = (index + 1).toString(16).padStart(12, "0");
      return writeFile(
        join(
          packagePath,
          `${artifactStagePrefix}${"1".repeat(64)}-${"2".repeat(64)}-` +
            `123e4567-e89b-42d3-a456-${suffix}`,
        ),
        "bounded-stage-fixture",
        "utf8",
      );
    }),
  );

  await expect(
    new EpisodeTimelineStore().writeCompilation(packagePath, [fixture()]),
  ).rejects.toMatchObject({ code: "project.recovery_required" });
  expect((await lstat(destination, { bigint: true })).nlink).toBe(2n);
  expect((await lstat(stagePath, { bigint: true })).nlink).toBe(2n);
});

test("Episode publication preserves a staged inode that unexpectedly gains three links", async () => {
  const packagePath = await createPackageRoot();
  const extraAlias = join(packagePath, "unexpected-stage-alias.json");
  let stagedPath: string | undefined;
  const store = new EpisodeTimelineStore({
    beforePathOperation: async ({ operation, phase, relativePath }) => {
      if (
        stagedPath !== undefined ||
        operation !== "write" ||
        phase !== "before_publish" ||
        !relativePath.includes("/episode.")
      ) {
        return;
      }
      const [stageName] = (await readdir(packagePath)).filter((name) =>
        name.startsWith(artifactStagePrefix),
      );
      stagedPath = join(packagePath, stageName!);
      await link(stagedPath, join(packagePath, relativePath));
      await link(stagedPath, extraAlias);
    },
  });

  await expect(
    store.writeCompilation(packagePath, [fixture()]),
  ).rejects.toMatchObject({ code: "project.recovery_required" });
  expect(stagedPath).toBeDefined();
  expect((await lstat(stagedPath!, { bigint: true })).nlink).toBe(3n);
  expect((await lstat(extraAlias, { bigint: true })).nlink).toBe(3n);
});

test("Episode storage rejects oversized artifacts before path access", async () => {
  const packagePath = await createPackageRoot();
  const oversizedAlignment: VerifiedNarrationAlignmentArtifact = {
    schemaVersion: 1,
    kind: "verified_narration_alignment_v1",
    sourceId: "source_persistence",
    bindings: {
      analysisSha256: "a".repeat(64),
      spokenTextSha256: "b".repeat(64),
      narrationMasterSha256: "c".repeat(64),
    },
    segments: [
      {
        timingSegmentId: "timing_oversized",
        narrationUnitIds: ["x".repeat(17 * 1024 * 1024)],
        spokenTextSpan: { startCharacter: 0, endCharacter: 1 },
      },
    ],
  };

  await expect(
    new EpisodeTimelineStore().writeAlignment(
      packagePath,
      "source_persistence",
      "d".repeat(64),
      oversizedAlignment,
    ),
  ).rejects.toMatchObject({ code: "episode_timeline.artifact_too_large" });
});

test("Episode storage rejects cross-Project and cross-Master authority", async () => {
  const packagePath = await createPackageRoot();
  const store = new EpisodeTimelineStore();
  const crossProject = fixture();
  crossProject.timeline.projectId = "project_other";

  await expect(
    store.writeCompilation(packagePath, [crossProject]),
  ).rejects.toMatchObject({ code: "episode_timeline.artifact_invalid" });

  const crossMaster = fixture();
  crossMaster.episode.narrationMasterDurationFrames = 12_000;
  crossMaster.episode.sourceEndFrame = 9_000;
  crossMaster.episode.actualDurationFrames = 9_000;
  crossMaster.episode.manualPaddingFrames = 0;
  crossMaster.episode.endBoundaryCandidateId = "boundary_persistence";
  crossMaster.timeline.narrationMaster.durationFrames = 13_000;
  crossMaster.timeline.sourceEndFrame = 9_000;
  crossMaster.timeline.durationFrames = 9_000;
  crossMaster.timeline.manualPaddingFrames = 0;
  crossMaster.timeline.narrationSegments[0]!.endFrame = 9_000;
  crossMaster.timeline.subtitleEvents[0]!.endFrame = 9_000;
  crossMaster.srt = "1\n00:00:00,000 --> 00:05:00,000\n甲。";

  await expect(
    store.writeCompilation(packagePath, [crossMaster]),
  ).rejects.toMatchObject({ code: "episode_timeline.artifact_invalid" });
});

test("a corrupt SRT is regenerated at a new immutable recovery path", async () => {
  const packagePath = await createPackageRoot();
  const store = new EpisodeTimelineStore();
  const [written] = await store.writeCompilation(packagePath, [fixture()]);
  const srtPath = join(packagePath, written!.reference.srtPath);
  await writeFile(srtPath, "损坏的派生字幕", "utf8");

  await expect(
    store.readEpisodeBundle(packagePath, written!.reference),
  ).rejects.toMatchObject({ code: "episode_timeline.srt_corrupt" });
  const repaired = await store.repairDerivedSrt(
    packagePath,
    written!.reference,
  );

  expect(repaired.reference.srtPath).not.toBe(written!.reference.srtPath);
  expect(repaired.reference.srtPath).toMatch(
    /^episodes\/episode_persistence_001\/subtitles\.[a-f0-9]{64}\.recovery-[a-f0-9-]{36}\.srt$/u,
  );
  await expect(readFile(srtPath, "utf8")).resolves.toBe("损坏的派生字幕");
  await expect(
    readFile(join(packagePath, repaired.reference.srtPath), "utf8"),
  ).resolves.toBe(written!.srt);
  expect(repaired.srt).toBe(written!.srt);
});

test("a missing SRT is classified separately from authority artifacts", async () => {
  const packagePath = await createPackageRoot();
  const store = new EpisodeTimelineStore();
  const [written] = await store.writeCompilation(packagePath, [fixture()]);
  await rm(join(packagePath, written!.reference.srtPath));

  await expect(
    store.readEpisodeBundle(packagePath, written!.reference),
  ).rejects.toMatchObject({ code: "episode_timeline.srt_missing" });
});

test("a subtitle revision atomically updates display text, frame boundaries, and derived SRT", async () => {
  const packagePath = await createPackageRoot();
  const store = new EpisodeTimelineStore();
  const [written] = await store.writeCompilation(packagePath, [fixture()]);

  const revised = await store.writeSubtitleRevision(
    packagePath,
    written!,
    "subtitle_1_1",
    "甲！",
    3,
    57,
  );

  expect(revised.reference.episodeSha256).toBe(
    written!.reference.episodeSha256,
  );
  expect(revised.reference.timelineRevision).toBe(2);
  expect(revised.timeline.subtitleEvents[0]).toMatchObject({
    displayText: "甲！",
    startFrame: 3,
    endFrame: 57,
    edited: true,
  });
  expect(revised.srt).toContain(
    "00:00:00,100 --> 00:00:01,900\n甲！",
  );
  await expect(
    store.writeSubtitleRevision(
      packagePath,
      revised,
      "subtitle_1_1",
      "越界",
      0,
      61,
    ),
  ).rejects.toMatchObject({ code: "episode_timeline.semantic_invalid" });

  const multiline = await store.writeSubtitleRevision(
    packagePath,
    revised,
    "subtitle_1_1",
    "第一行\r\n第二行",
    3,
    57,
  );
  expect(multiline.timeline.subtitleEvents[0]!.displayText).toBe(
    "第一行\n第二行",
  );
  await expect(
    store.writeSubtitleRevision(
      packagePath,
      multiline,
      "subtitle_1_1",
      "第一行\n\n第二行",
      3,
      57,
    ),
  ).rejects.toMatchObject({ code: "episode_timeline.semantic_invalid" });
});

test("a subtitle edit fails closed when the Timeline revision is exhausted", async () => {
  const packagePath = await createPackageRoot();
  const store = new EpisodeTimelineStore();
  const compiled = fixture();
  compiled.timeline.revision = Number.MAX_SAFE_INTEGER;
  const [written] = await store.writeCompilation(packagePath, [compiled]);

  await expect(
    store.writeSubtitleRevision(
      packagePath,
      written!,
      "subtitle_1_1",
      "甲！",
      0,
      60,
    ),
  ).rejects.toMatchObject({ code: "episode_timeline.revision_exhausted" });
});

test("a failed generation leaves only unreferenced files for the manifest owner to ignore", async () => {
  const packagePath = await createPackageRoot();
  const store = new EpisodeTimelineStore({
    beforeAccess: ({ operation, relativePath }) => {
      if (operation === "write" && relativePath.includes("/timeline.")) {
        throw new Error("fixture write interruption");
      }
    },
  });

  await expect(store.writeCompilation(packagePath, [fixture()])).rejects.toThrow(
    "fixture write interruption",
  );
});

test("a large Episode generation bounds simultaneous artifact writes", async () => {
  const packagePath = await createPackageRoot();
  let activeWrites = 0;
  let maximumActiveWrites = 0;
  const store = new EpisodeTimelineStore({
    beforeAccess: async ({ operation }) => {
      if (operation !== "write") {
        return;
      }
      activeWrites += 1;
      maximumActiveWrites = Math.max(maximumActiveWrites, activeWrites);
      await Promise.resolve();
      activeWrites -= 1;
    },
  });

  const written = await store.writeCompilation(
    packagePath,
    Array.from({ length: 16 }, (_, index) => fixture(index + 1)),
  );

  expect(written).toHaveLength(16);
  expect(maximumActiveWrites).toBeLessThanOrEqual(4);
});

test("a failed bounded generation waits for in-flight writes before rejecting", async () => {
  const packagePath = await createPackageRoot();
  let releaseWrites!: () => void;
  const writeGate = new Promise<void>((resolve) => {
    releaseWrites = resolve;
  });
  let failureTriggered = false;
  let activeWrites = 0;
  const store = new EpisodeTimelineStore({
    beforeAccess: async ({ operation, relativePath }) => {
      if (operation !== "write") {
        return;
      }
      if (relativePath.includes("episode_persistence_002/episode.")) {
        failureTriggered = true;
        throw new Error("fixture bounded write failure");
      }
      activeWrites += 1;
      await writeGate;
      activeWrites -= 1;
    },
  });

  const operation = store.writeCompilation(
    packagePath,
    Array.from({ length: 8 }, (_, index) => fixture(index + 1)),
  );
  let settled = false;
  void operation.catch(() => {
    settled = true;
  });
  await vi.waitFor(() => expect(failureTriggered).toBe(true));
  await Promise.resolve();
  const settledBeforeRelease = settled;
  releaseWrites();

  await expect(operation).rejects.toThrow("fixture bounded write failure");
  expect(settledBeforeRelease).toBe(false);
  expect(activeWrites).toBe(0);
});

test("Episode storage refuses an existing symbolic-link directory", async () => {
  const packagePath = await createPackageRoot();
  const outside = await mkdtemp(join(tmpdir(), "static-comic-episode-outside-"));
  temporaryRoots.push(outside);
  await symlink(outside, join(packagePath, "episodes/episode_persistence_001"));

  await expect(
    new EpisodeTimelineStore().writeCompilation(packagePath, [fixture()]),
  ).rejects.toMatchObject({ code: "episode_timeline.path_invalid" });
});

test("Episode reads fail closed when an artifact parent is a symbolic link", async () => {
  const packagePath = await createPackageRoot();
  const store = new EpisodeTimelineStore();
  const [written] = await store.writeCompilation(packagePath, [fixture()]);
  const outside = await mkdtemp(join(tmpdir(), "static-comic-episode-outside-"));
  temporaryRoots.push(outside);
  const episodeDirectory = join(packagePath, "episodes/episode_persistence_001");
  const outsideEpisodeDirectory = join(outside, "episode_persistence_001");
  await rename(episodeDirectory, outsideEpisodeDirectory);
  await symlink(outsideEpisodeDirectory, episodeDirectory);

  await expect(
    store.readEpisodeBundle(packagePath, written!.reference),
  ).rejects.toMatchObject({ code: "episode_timeline.path_invalid" });
});

test("Episode reads never return outside content after a post-validation parent swap", async () => {
  const packagePath = await createPackageRoot();
  const writer = new EpisodeTimelineStore();
  const [written] = await writer.writeCompilation(packagePath, [fixture()]);
  const outside = await mkdtemp(join(tmpdir(), "static-comic-episode-outside-"));
  temporaryRoots.push(outside);
  const episodeDirectory = join(packagePath, "episodes/episode_persistence_001");
  const outsideEpisodeDirectory = join(outside, "episode_persistence_001");
  let swapOperation: Promise<void> | undefined;
  const reader = new EpisodeTimelineStore({
    beforePathOperation: async ({ operation, phase }) => {
      if (operation !== "read" || phase !== "before_file_open") {
        return;
      }
      swapOperation ??= (async () => {
        await rename(episodeDirectory, outsideEpisodeDirectory);
        await symlink(outsideEpisodeDirectory, episodeDirectory);
      })();
      await swapOperation;
    },
  });

  await expect(
    reader.readEpisodeBundle(packagePath, written!.reference),
  ).rejects.toMatchObject({ code: "episode_timeline.path_invalid" });
  expect(swapOperation).toBeDefined();
});

test("Episode writes cannot escape when an artifact parent is swapped after validation", async () => {
  const packagePath = await createPackageRoot();
  const outside = await mkdtemp(join(tmpdir(), "static-comic-episode-outside-"));
  temporaryRoots.push(outside);
  let swapped = false;
  const store = new EpisodeTimelineStore({
    beforePathOperation: async ({ operation, phase, relativePath }) => {
      if (
        swapped ||
        operation !== "write" ||
        phase !== "before_file_open" ||
        !relativePath.includes("/episode.")
      ) {
        return;
      }
      const episodeDirectory = join(
        packagePath,
        "episodes/episode_persistence_001",
      );
      await rename(episodeDirectory, join(packagePath, "detached-episode"));
      await symlink(outside, episodeDirectory);
      swapped = true;
    },
  });

  await expect(
    store.writeCompilation(packagePath, [fixture()]),
  ).rejects.toMatchObject({ code: "episode_timeline.path_invalid" });
  expect(swapped).toBe(true);
  await expect(readdir(outside)).resolves.toEqual([]);
});

test("Episode publication leaves no outside file after a parent swap", async () => {
  const packagePath = await createPackageRoot();
  const outside = await mkdtemp(join(tmpdir(), "static-comic-episode-outside-"));
  temporaryRoots.push(outside);
  const outsideEpisodeDirectory = join(outside, "episode_persistence_001");
  let swapped = false;
  const store = new EpisodeTimelineStore({
    beforePathOperation: async ({ operation, phase, relativePath }) => {
      if (
        swapped ||
        operation !== "write" ||
        phase !== "before_publish" ||
        !relativePath.includes("/episode.")
      ) {
        return;
      }
      const episodeDirectory = join(
        packagePath,
        "episodes/episode_persistence_001",
      );
      await rename(episodeDirectory, outsideEpisodeDirectory);
      await symlink(outsideEpisodeDirectory, episodeDirectory);
      swapped = true;
    },
  });

  await expect(
    store.writeCompilation(packagePath, [fixture()]),
  ).rejects.toMatchObject({ code: "episode_timeline.path_invalid" });
  expect(swapped).toBe(true);
  await expect(readdir(outsideEpisodeDirectory)).resolves.toEqual([]);
  expect(
    (await readdir(packagePath)).filter((name) =>
      name.startsWith(".episode-artifact-"),
    ),
  ).toEqual([]);
});

test("a post-link parent swap preserves the uncertain pair for explicit recovery", async () => {
  const packagePath = await createPackageRoot();
  const outside = await mkdtemp(join(tmpdir(), "static-comic-episode-outside-"));
  temporaryRoots.push(outside);
  const episodeDirectory = join(
    packagePath,
    "episodes/episode_persistence_001",
  );
  const detachedEpisodeDirectory = join(outside, "episode_persistence_001");
  let swapped = false;
  const store = new EpisodeTimelineStore({
    beforePathOperation: async ({ operation, phase, relativePath }) => {
      if (
        swapped ||
        operation !== "write" ||
        phase !== "after_publish" ||
        !relativePath.includes("/episode.")
      ) {
        return;
      }
      await rename(episodeDirectory, detachedEpisodeDirectory);
      await symlink(detachedEpisodeDirectory, episodeDirectory);
      swapped = true;
    },
  });

  await expect(
    store.writeCompilation(packagePath, [fixture()]),
  ).rejects.toMatchObject({ code: "project.recovery_required" });
  expect(swapped).toBe(true);
  const [publishedName] = await readdir(detachedEpisodeDirectory);
  const [stageName] = (await readdir(packagePath)).filter((name) =>
    name.startsWith(".episode-artifact-stage-"),
  );
  expect(publishedName).toMatch(/^episode\.[a-f0-9]{64}\.json$/u);
  expect(stageName).toBeDefined();
  const published = await lstat(join(detachedEpisodeDirectory, publishedName!), {
    bigint: true,
  });
  const stage = await lstat(join(packagePath, stageName!), { bigint: true });
  expect({ dev: published.dev, ino: published.ino, nlink: published.nlink }).toEqual(
    { dev: stage.dev, ino: stage.ino, nlink: 2n },
  );
});

test("Episode publication never overwrites an outside artifact after a parent swap", async () => {
  const packagePath = await createPackageRoot();
  const outside = await mkdtemp(join(tmpdir(), "static-comic-episode-outside-"));
  temporaryRoots.push(outside);
  const outsideEpisodeDirectory = join(outside, "episode_persistence_001");
  const sentinel = "外部文件不得被覆盖";
  let outsideArtifactPath: string | undefined;
  const store = new EpisodeTimelineStore({
    beforePathOperation: async ({ operation, phase, relativePath }) => {
      if (
        outsideArtifactPath !== undefined ||
        operation !== "write" ||
        phase !== "before_publish" ||
        !relativePath.includes("/episode.")
      ) {
        return;
      }
      const episodeDirectory = join(
        packagePath,
        "episodes/episode_persistence_001",
      );
      await rename(episodeDirectory, outsideEpisodeDirectory);
      outsideArtifactPath = join(
        outsideEpisodeDirectory,
        relativePath.split("/").at(-1)!,
      );
      await writeFile(outsideArtifactPath, sentinel, "utf8");
      await symlink(outsideEpisodeDirectory, episodeDirectory);
    },
  });

  await expect(
    store.writeCompilation(packagePath, [fixture()]),
  ).rejects.toMatchObject({ code: "episode_timeline.path_invalid" });
  expect(outsideArtifactPath).toBeDefined();
  await expect(readFile(outsideArtifactPath!, "utf8")).resolves.toBe(sentinel);
});

async function createPackageRoot(): Promise<string> {
  const packagePath = await mkdtemp(
    join(tmpdir(), "static-comic-episode-persistence-"),
  );
  temporaryRoots.push(packagePath);
  await mkdir(join(packagePath, "episodes"));
  await mkdir(join(packagePath, "sources/narration"), { recursive: true });
  return packagePath;
}

function fixture(ordinal = 1): CompiledEpisode {
  const suffix = ordinal.toString().padStart(3, "0");
  const episode = {
    schemaVersion: 1 as const,
    id: `episode_persistence_${suffix}`,
    projectId: "project_persistence",
    sourceId: "source_persistence",
    ordinal,
    status: "draft" as const,
    narrationMasterId: "narration_master_persistence",
    narrationMasterSha256: "a".repeat(64),
    narrationMasterDurationFrames: 60,
    spokenTextSha256: "b".repeat(64),
    sourceStartFrame: 0,
    sourceEndFrame: 60,
    actualDurationFrames: 60,
    manualPaddingFrames: 8_940,
    endBoundaryCandidateId: null,
  };
  const timeline = {
    schemaVersion: 2 as const,
    projectId: "project_persistence",
    episodeId: episode.id,
    revision: 1,
    fps: 30 as const,
    primaryAspectRatio: "9:16" as const,
    durationFrames: 60,
    manualPaddingFrames: 8_940,
    sourceId: episode.sourceId,
    sourceStartFrame: 0,
    sourceEndFrame: 60,
    narrationMaster: {
      id: episode.narrationMasterId,
      sha256: episode.narrationMasterSha256,
      spokenTextSha256: episode.spokenTextSha256,
      durationFrames: 60,
      audio: {
        path: "sources/narration/master.mp3",
        sha256: "c".repeat(64),
        mediaType: "audio/mpeg" as const,
      },
    },
    narrationSegments: [
      {
        id: "narration_segment_1_1",
        timingSegmentId: "narration_timing_001",
        narrationUnitIds: ["narration_unit_001"],
        spokenText: "甲。",
        startFrame: 0,
        endFrame: 60,
        spokenTextSpan: { startCharacter: 0, endCharacter: 2 },
      },
    ],
    subtitleEvents: [
      {
        id: "subtitle_1_1",
        displayText: "甲。",
        startFrame: 0,
        endFrame: 60,
        narrationSegmentIds: ["narration_segment_1_1"],
        spokenTextSpan: { startCharacter: 0, endCharacter: 2 },
        edited: false,
      },
    ],
    bgmClips: [],
    shots: [],
    markers: [],
  };
  return {
    episode,
    timeline,
    srt: "1\n00:00:00,000 --> 00:00:02,000\n甲。",
  };
}

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

const artifactStagePrefix = ".episode-artifact-stage-";

function artifactStagePath(
  packagePath: string,
  reference: { relativePath: string; episodeSha256: string },
  uuid: string,
): string {
  return join(
    packagePath,
    `${artifactStagePrefix}${sha256(reference.relativePath)}-` +
      `${reference.episodeSha256}-${uuid}`,
  );
}
