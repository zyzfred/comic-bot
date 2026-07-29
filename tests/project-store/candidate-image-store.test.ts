import { createHash } from "node:crypto";
import {
  link,
  mkdtemp,
  mkdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, test } from "vitest";

import {
  inspectProjectCandidateReferenceArtifact,
  persistStagedCandidateImageArtifact,
} from "../../src/project-store/project-store";

const temporaryRoots: string[] = [];
const validPng = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);
const validJpeg = Buffer.from(
  "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////2wBDAf//////////////////////////////////////////////////////////////////////////////////////wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIQAxAAAAF//8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABBQJ//8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAgBAwEBPwF//8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAgBAgEBPwF//8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQAGPwJ//8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPyF//9oADAMBAAIAAwAAABD/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oACAEDAQE/EH//xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oACAECAQE/EH//xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oACAEBAAE/EH//2Q==",
  "base64",
);

afterEach(async () => {
  await Promise.all(
    temporaryRoots
      .splice(0)
      .map((root) => rm(root, { recursive: true, force: true })),
  );
});

test("a staged JiMeng result becomes a verified content-addressed Candidate Image without consuming its release token", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-candidate-store-"));
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "候选图.staticcomic");
  const stagingPath = join(rootPath, "candidate-stage.png");
  await mkdir(join(packagePath, "episodes", "episode_store"), {
    recursive: true,
  });
  await writeFile(stagingPath, validPng);
  const sha256 = createHash("sha256").update(validPng).digest("hex");

  const stored = await persistStagedCandidateImageArtifact({
    packagePath,
    episodeId: "episode_store",
    shotId: "shot_store_001",
    ordinal: 1,
    downloadedAt: "2026-07-29T08:30:00.000Z",
    staged: {
      stagingToken: "stage_token_must_not_be_persisted",
      stagingPath,
      byteLength: validPng.byteLength,
      sha256,
      mediaType: "image/png",
      width: 1,
      height: 1,
    },
  });

  expect(stored).toEqual({
    id: "candidate_store_001_01",
    ordinal: 1,
    artifact: {
      artifactId: "artifact_shot_store_001_candidate_01",
      relativePath:
        `episodes/episode_store/images/shot_store_001/` +
        `candidate_01.${sha256}.png`,
      sha256,
      mediaType: "image/png",
      bytes: validPng.byteLength,
      width: 1,
      height: 1,
      downloadedAt: "2026-07-29T08:30:00.000Z",
    },
  });
  await expect(readFile(stagingPath)).resolves.toEqual(validPng);
  await expect(
    readFile(join(packagePath, stored.artifact.relativePath)),
  ).resolves.toEqual(validPng);
  expect(JSON.stringify(stored)).not.toContain("stage_token");
  expect(JSON.stringify(stored)).not.toContain(stagingPath);
});

test("a truncated image is rejected even when its declared hash and dimensions match its header", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-candidate-store-"));
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "候选图.staticcomic");
  const stagingPath = join(rootPath, "truncated-stage.png");
  const truncatedPng = validPng.subarray(0, -1);
  await mkdir(join(packagePath, "episodes", "episode_store"), {
    recursive: true,
  });
  await writeFile(stagingPath, truncatedPng);

  await expect(
    persistStagedCandidateImageArtifact({
      packagePath,
      episodeId: "episode_store",
      shotId: "shot_store_001",
      ordinal: 1,
      downloadedAt: "2026-07-29T08:30:00.000Z",
      staged: {
        stagingToken: "stage_truncated",
        stagingPath,
        byteLength: truncatedPng.byteLength,
        sha256: createHash("sha256").update(truncatedPng).digest("hex"),
        mediaType: "image/png",
        width: 1,
        height: 1,
      },
    }),
  ).rejects.toMatchObject({ code: "candidate_image.invalid" });
});

test("a complete JPEG Candidate Image keeps its media-bound content address", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-candidate-store-"));
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "候选图.staticcomic");
  const stagingPath = join(rootPath, "candidate-stage.jpg");
  await mkdir(join(packagePath, "episodes", "episode_store"), {
    recursive: true,
  });
  await writeFile(stagingPath, validJpeg);
  const sha256 = createHash("sha256").update(validJpeg).digest("hex");

  const stored = await persistStagedCandidateImageArtifact({
    packagePath,
    episodeId: "episode_store",
    shotId: "shot_store_jpeg",
    ordinal: 4,
    downloadedAt: "2026-07-29T08:30:00.000Z",
    staged: {
      stagingToken: "stage_jpeg",
      stagingPath,
      byteLength: validJpeg.byteLength,
      sha256,
      mediaType: "image/jpeg",
      width: 1,
      height: 1,
    },
  });

  expect(stored.artifact.relativePath).toBe(
    `episodes/episode_store/images/shot_store_jpeg/` +
      `candidate_04.${sha256}.jpg`,
  );
  await expect(
    readFile(join(packagePath, stored.artifact.relativePath)),
  ).resolves.toEqual(validJpeg);
});

test.each(["symlink", "hard link"] as const)(
  "a staged Candidate Image rejects a %s instead of following or claiming it",
  async (replacement) => {
    const rootPath = await mkdtemp(
      join(tmpdir(), "static-comic-candidate-store-"),
    );
    temporaryRoots.push(rootPath);
    const packagePath = join(rootPath, "候选图.staticcomic");
    const sourcePath = join(rootPath, "source.png");
    const stagingPath = join(rootPath, "candidate-stage.png");
    await mkdir(join(packagePath, "episodes", "episode_store"), {
      recursive: true,
    });
    await writeFile(sourcePath, validPng);
    if (replacement === "symlink") {
      await symlink(sourcePath, stagingPath);
    } else {
      await link(sourcePath, stagingPath);
    }

    await expect(
      persistStagedCandidateImageArtifact({
        packagePath,
        episodeId: "episode_store",
        shotId: "shot_store_001",
        ordinal: 1,
        downloadedAt: "2026-07-29T08:30:00.000Z",
        staged: {
          stagingToken: `stage_${replacement}`,
          stagingPath,
          byteLength: validPng.byteLength,
          sha256: createHash("sha256").update(validPng).digest("hex"),
          mediaType: "image/png",
          width: 1,
          height: 1,
        },
      }),
    ).rejects.toMatchObject({ code: "candidate_image.invalid" });
  },
);

test.each([
  ["size", { byteLength: validPng.byteLength + 1 }],
  ["hash", { sha256: "0".repeat(64) }],
  ["media type", { mediaType: "image/jpeg" as const }],
  ["dimensions", { width: 2 }],
] as const)("a staged Candidate Image rejects a false declared %s", async (_label, change) => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-candidate-store-"));
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "候选图.staticcomic");
  const stagingPath = join(rootPath, "candidate-stage.png");
  await mkdir(join(packagePath, "episodes", "episode_store"), {
    recursive: true,
  });
  await writeFile(stagingPath, validPng);

  await expect(
    persistStagedCandidateImageArtifact({
      packagePath,
      episodeId: "episode_store",
      shotId: "shot_store_001",
      ordinal: 1,
      downloadedAt: "2026-07-29T08:30:00.000Z",
      staged: {
        stagingToken: "stage_false_declaration",
        stagingPath,
        byteLength: validPng.byteLength,
        sha256: createHash("sha256").update(validPng).digest("hex"),
        mediaType: "image/png",
        width: 1,
        height: 1,
        ...change,
      },
    }),
  ).rejects.toMatchObject({ code: "candidate_image.invalid" });
});

test("a Candidate generation reference exposes its verified byte length without changing the portable catalog", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-candidate-store-"));
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "候选图.staticcomic");
  const sha256 = createHash("sha256").update(validPng).digest("hex");
  const relativePath =
    `characters/references/character_design_store/${sha256}.png`;
  await mkdir(join(packagePath, "characters/references/character_design_store"), {
    recursive: true,
  });
  await writeFile(join(packagePath, relativePath), validPng);

  await expect(
    inspectProjectCandidateReferenceArtifact(packagePath, {
      id: "local_reference_store",
      relativePath,
      sha256,
      mediaType: "image/png",
    }),
  ).resolves.toEqual({
    id: "local_reference_store",
    artifactId: "artifact_local_reference_store",
    relativePath,
    sha256,
    mediaType: "image/png",
    bytes: validPng.byteLength,
  });
});
