import { createHash } from "node:crypto";
import { lstat, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, test } from "vitest";

import {
  CandidateImageArtifactVerifier,
  CandidateImageArtifactVerificationProblem,
  type CandidateImageStorageWorkObservation,
} from "../../src/project-store/candidate-image-artifact-verifier";
import type { CandidateManifestDocument } from "../../src/shared/candidate-image-contract";

const temporaryRoots: string[] = [];
const validPng = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

afterEach(async () => {
  await Promise.all(
    temporaryRoots
      .splice(0)
      .map((root) => rm(root, { recursive: true, force: true })),
  );
});

test("unchanged Candidate Images are fully read at most once in one open Project session", async () => {
  const root = await mkdtemp(join(tmpdir(), "static-comic-candidate-cache-"));
  temporaryRoots.push(root);
  const packagePath = join(root, "验证缓存.staticcomic");
  await mkdir(join(packagePath, "episodes", "episode_cache", "images"), {
    recursive: true,
  });
  const sha256 = createHash("sha256").update(validPng).digest("hex");
  const shots: CandidateManifestDocument["shots"] = [];
  for (let index = 1; index <= 200; index += 1) {
    const shotId = `shot_cache_${String(index).padStart(3, "0")}`;
    const ordinal = "01";
    const relativePath =
      `episodes/episode_cache/images/${shotId}/` +
      `candidate_${ordinal}.${sha256}.png`;
    await mkdir(join(packagePath, "episodes", "episode_cache", "images", shotId));
    await writeFile(join(packagePath, relativePath), validPng);
    shots.push({
      shotId,
      generationInputSha256: String(index).padStart(64, "0"),
      candidates: [
        {
          id: `candidate_cache_${String(index).padStart(3, "0")}_${ordinal}`,
          ordinal: 1,
          artifact: {
            artifactId: `artifact_${shotId}_candidate_${ordinal}`,
            relativePath,
            sha256,
            mediaType: "image/png",
            bytes: validPng.byteLength,
            width: 1,
            height: 1,
            downloadedAt: "2026-07-29T08:30:00.000Z",
          },
        },
      ],
    });
  }
  const document: CandidateManifestDocument = {
    schemaVersion: 1,
    projectId: "project_candidate_cache",
    sourceId: "source_candidate_cache",
    episodeId: "episode_cache",
    revision: 1,
    promptManifestRevision: 1,
    promptManifestSha256: "a".repeat(64),
    imageGenerationConfigurationSha256: "b".repeat(64),
    shots,
  };
  const rootMetadata = await lstat(packagePath, { bigint: true });
  const storageWork: CandidateImageStorageWorkObservation[] = [];
  const verifier = new CandidateImageArtifactVerifier({
    onStorageWork(observation) {
      storageWork.push({ ...observation });
    },
  });
  const request = {
    packagePath,
    projectRootIdentity: {
      device: rootMetadata.dev,
      inode: rootMetadata.ino,
    },
    document,
  } as const;

  await verifier.verifyManifestArtifacts(request);
  await verifier.verifyManifestArtifacts(request);

  const wholeFileReads = storageWork.filter(
    ({ mode }) => mode === "whole_file_buffer",
  );
  expect(wholeFileReads).toHaveLength(200);
  expect(
    new Set(wholeFileReads.map(({ relativePath }) => relativePath)).size,
  ).toBe(200);
});

test("a changed Candidate Image misses the cache, is reread, and fails verification", async () => {
  const fixture = await createSingleCandidateFixture();
  const storageWork: CandidateImageStorageWorkObservation[] = [];
  const verifier = new CandidateImageArtifactVerifier({
    onStorageWork(observation) {
      storageWork.push({ ...observation });
    },
  });

  await verifier.verifyManifestArtifacts(fixture.request);
  const tampered = Buffer.from(validPng);
  tampered[tampered.length - 1] = (tampered.at(-1) ?? 0) ^ 0x01;
  await writeFile(fixture.candidatePath, tampered);

  await expect(
    verifier.verifyManifestArtifacts(fixture.request),
  ).rejects.toBeInstanceOf(CandidateImageArtifactVerificationProblem);
  expect(
    storageWork.filter(({ mode }) => mode === "whole_file_buffer"),
  ).toHaveLength(2);
});

test("clearing a Project session requires the unchanged Candidate Image to be read again", async () => {
  const fixture = await createSingleCandidateFixture();
  const storageWork: CandidateImageStorageWorkObservation[] = [];
  const verifier = new CandidateImageArtifactVerifier({
    onStorageWork(observation) {
      storageWork.push({ ...observation });
    },
  });

  await verifier.verifyManifestArtifacts(fixture.request);
  verifier.clear();
  await verifier.verifyManifestArtifacts(fixture.request);

  expect(
    storageWork.filter(({ mode }) => mode === "whole_file_buffer"),
  ).toHaveLength(2);
});

test("concurrent inspections share one Candidate Image full read", async () => {
  const fixture = await createSingleCandidateFixture();
  const storageWork: CandidateImageStorageWorkObservation[] = [];
  const verifier = new CandidateImageArtifactVerifier({
    onStorageWork(observation) {
      storageWork.push({ ...observation });
    },
  });

  await Promise.all(
    Array.from({ length: 8 }, async (_, index) => {
      await new Promise((resolve) => setTimeout(resolve, Math.floor(index / 2)));
      return verifier.verifyManifestArtifacts(fixture.request);
    }),
  );

  expect(
    storageWork.filter(({ mode }) => mode === "whole_file_buffer"),
  ).toHaveLength(1);
});

async function createSingleCandidateFixture() {
  const root = await mkdtemp(join(tmpdir(), "static-comic-candidate-cache-"));
  temporaryRoots.push(root);
  const packagePath = join(root, "单图验证.staticcomic");
  const shotId = "shot_cache_001";
  const sha256 = createHash("sha256").update(validPng).digest("hex");
  const relativePath =
    `episodes/episode_cache/images/${shotId}/` +
    `candidate_01.${sha256}.png`;
  const candidatePath = join(packagePath, relativePath);
  await mkdir(join(packagePath, "episodes", "episode_cache", "images", shotId), {
    recursive: true,
  });
  await writeFile(candidatePath, validPng);
  const document: CandidateManifestDocument = {
    schemaVersion: 1,
    projectId: "project_candidate_cache",
    sourceId: "source_candidate_cache",
    episodeId: "episode_cache",
    revision: 1,
    promptManifestRevision: 1,
    promptManifestSha256: "a".repeat(64),
    imageGenerationConfigurationSha256: "b".repeat(64),
    shots: [
      {
        shotId,
        generationInputSha256: "c".repeat(64),
        candidates: [
          {
            id: "candidate_cache_001_01",
            ordinal: 1,
            artifact: {
              artifactId: `artifact_${shotId}_candidate_01`,
              relativePath,
              sha256,
              mediaType: "image/png",
              bytes: validPng.byteLength,
              width: 1,
              height: 1,
              downloadedAt: "2026-07-29T08:30:00.000Z",
            },
          },
        ],
      },
    ],
  };
  const rootMetadata = await lstat(packagePath, { bigint: true });
  return {
    candidatePath,
    request: {
      packagePath,
      projectRootIdentity: {
        device: rootMetadata.dev,
        inode: rootMetadata.ino,
      },
      document,
    } as const,
  };
}
