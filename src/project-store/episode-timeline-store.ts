import { createHash, randomUUID } from "node:crypto";
import { constants as fileSystemConstants } from "node:fs";
import { link, lstat, mkdir, open, opendir, unlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import { ProductionProblem } from "../engine/production-engine";
import {
  BoundedRegularFileProblem,
  readBoundedRegularFileBytes,
} from "../node/bounded-regular-file";
import {
  assertStableDirectoryChain,
  captureStableDirectoryChain,
  StableDirectoryChainProblem,
} from "../node/stable-directory-chain";
import type { ProjectManifest } from "./project-manifest";
import {
  assertEpisodeDocument,
  assertEpisodeTimelineDocument,
  type CompiledEpisode,
  type EpisodeDocument,
  type EpisodeTimelineDocument,
  type VerifiedNarrationAlignmentArtifact,
} from "../shared/episode-timeline-contract";
import { renderEpisodeSrt } from "../episodes/srt";
import { normalizeEpisodeSubtitleDisplayText } from "../shared/episode-timeline-api";

const maximumAlignmentBytes = 16 * 1024 * 1024;
const maximumEpisodeBytes = 1024 * 1024;
const maximumTimelineBytes = 32 * 1024 * 1024;
const maximumSrtBytes = 16 * 1024 * 1024;
const maximumConcurrentEpisodeWrites = 4;
const maximumReservedStageEntries = 64;
const artifactStagePrefix = ".episode-artifact-stage-";
const artifactStageName =
  /^\.episode-artifact-stage-([a-f0-9]{64})-([a-f0-9]{64})-([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/u;
const activeArtifactStages = new Set<string>();

export type EpisodeManifestReference = ProjectManifest["episodes"][number];

export interface StoredNarrationAlignment {
  relativePath: string;
  sha256: string;
  artifact: VerifiedNarrationAlignmentArtifact;
}

export interface StoredEpisodeBundle {
  reference: EpisodeManifestReference;
  episode: EpisodeDocument;
  timeline: EpisodeTimelineDocument;
  srt: string;
}

export type StoredEpisodeAuthority = Pick<
  StoredEpisodeBundle,
  "reference" | "episode" | "timeline"
>;

export interface EpisodeTimelineStorageBoundary {
  beforeAccess?(input: {
    operation: "read" | "write";
    relativePath: string;
  }): void | Promise<void>;
  beforePathOperation?(input: {
    operation: "read" | "write";
    phase: "before_file_open" | "before_publish" | "after_publish";
    relativePath: string;
  }): void | Promise<void>;
}

export class EpisodeTimelineStore {
  constructor(
    private readonly boundary: Readonly<EpisodeTimelineStorageBoundary> = {},
  ) {}

  async writeAlignment(
    packagePath: string,
    sourceId: string,
    narrationMasterSha256: string,
    artifact: VerifiedNarrationAlignmentArtifact,
  ): Promise<StoredNarrationAlignment> {
    const serialized = serializeJson(artifact);
    const contentSha256 = sha256(serialized);
    const relativePath =
      `sources/narration/${sourceId}.${narrationMasterSha256}.` +
      `${contentSha256}.alignment.json`;
    await this.writeArtifact(
      packagePath,
      relativePath,
      serialized,
      maximumAlignmentBytes,
    );
    return { relativePath, sha256: contentSha256, artifact };
  }

  async readAlignment(
    packagePath: string,
    relativePath: string,
    expectedSha256: string,
    assertArtifact: (value: unknown) => VerifiedNarrationAlignmentArtifact,
  ): Promise<VerifiedNarrationAlignmentArtifact> {
    const bytes = await this.readArtifact(
      packagePath,
      relativePath,
      expectedSha256,
      maximumAlignmentBytes,
    );
    try {
      return assertArtifact(JSON.parse(bytes.toString("utf8")) as unknown);
    } catch (error) {
      throw new ProductionProblem(
        "episode_timeline.alignment_invalid",
        "The saved narration alignment is invalid.",
        { cause: error },
      );
    }
  }

  async writeCompilation(
    packagePath: string,
    compiledEpisodes: readonly CompiledEpisode[],
  ): Promise<StoredEpisodeBundle[]> {
    const bundles = new Array<StoredEpisodeBundle>(compiledEpisodes.length);
    let nextIndex = 0;
    let firstFailure: unknown;
    const workerCount = Math.min(
      maximumConcurrentEpisodeWrites,
      compiledEpisodes.length,
    );
    await Promise.all(
      Array.from({ length: workerCount }, async () => {
        while (
          firstFailure === undefined &&
          nextIndex < compiledEpisodes.length
        ) {
          const index = nextIndex;
          nextIndex += 1;
          try {
            bundles[index] = await this.writeEpisodeBundle(
              packagePath,
              compiledEpisodes[index]!,
            );
          } catch (error) {
            firstFailure ??= error;
          }
        }
      }),
    );
    if (firstFailure !== undefined) {
      throw firstFailure;
    }
    return bundles;
  }

  async readEpisodeBundle(
    packagePath: string,
    reference: EpisodeManifestReference,
  ): Promise<StoredEpisodeBundle> {
    const { episode, timeline } = await this.readEpisodeAuthority(
      packagePath,
      reference,
    );
    const srtBytes = await this.readArtifact(
      packagePath,
      reference.srtPath,
      reference.srtSha256,
      maximumSrtBytes,
      "srt",
    );
    try {
      const srt = srtBytes.toString("utf8");
      assertDerivedSrtAuthority(timeline, srt, "episode_timeline.srt_corrupt");
      return { reference, episode, timeline, srt };
    } catch (error) {
      if (error instanceof ProductionProblem) {
        throw error;
      }
      throw new ProductionProblem(
        "episode_timeline.artifact_invalid",
        "The saved Episode Timeline is invalid.",
        { cause: error },
      );
    }
  }

  async readEpisodeAuthorityBundle(
    packagePath: string,
    reference: EpisodeManifestReference,
  ): Promise<StoredEpisodeAuthority> {
    const { episode, timeline } = await this.readEpisodeAuthority(
      packagePath,
      reference,
    );
    return { reference, episode, timeline };
  }

  async repairDerivedSrt(
    packagePath: string,
    reference: EpisodeManifestReference,
  ): Promise<StoredEpisodeBundle> {
    const { episode, timeline } = await this.readEpisodeAuthority(
      packagePath,
      reference,
    );
    const srt = renderEpisodeSrt(
      timeline.subtitleEvents.map(({ startFrame, endFrame, displayText }) => ({
        startFrame,
        endFrame,
        text: displayText,
      })),
    );
    const srtSha256 = sha256(srt);
    const repairedReference: EpisodeManifestReference = {
      ...reference,
      srtPath:
        `episodes/${reference.id}/subtitles.${srtSha256}.` +
        `recovery-${randomUUID()}.srt`,
      srtSha256,
    };
    await this.writeArtifact(
      packagePath,
      repairedReference.srtPath,
      srt,
      maximumSrtBytes,
    );
    assertBundleAuthority(repairedReference, episode, timeline, srt);
    return { reference: repairedReference, episode, timeline, srt };
  }

  async writeSubtitleRevision(
    packagePath: string,
    bundle: StoredEpisodeBundle,
    subtitleId: string,
    displayText: string,
    startFrame: number,
    endFrame: number,
  ): Promise<StoredEpisodeBundle> {
    const normalizedDisplayText = normalizeEpisodeSubtitleDisplayText(displayText);
    if (normalizedDisplayText === null) {
      throw new ProductionProblem(
        "episode_timeline.semantic_invalid",
        "Subtitle text must use a supported SRT cue format.",
      );
    }
    if (bundle.timeline.revision >= Number.MAX_SAFE_INTEGER) {
      throw new ProductionProblem(
        "episode_timeline.revision_exhausted",
        "The Episode Timeline revision can no longer be incremented safely.",
      );
    }
    const subtitleIndex = bundle.timeline.subtitleEvents.findIndex(
      ({ id }) => id === subtitleId,
    );
    if (subtitleIndex < 0) {
      throw new ProductionProblem(
        "episode.subtitle_not_found",
        "The subtitle could not be found.",
      );
    }
    const subtitles = bundle.timeline.subtitleEvents.map((subtitle, index) =>
      index === subtitleIndex
        ? {
            ...subtitle,
            displayText: normalizedDisplayText,
            startFrame,
            endFrame,
            edited:
              normalizedDisplayText !==
              spokenTextForSubtitle(bundle.timeline, subtitle),
          }
        : subtitle,
    );
    const timeline = assertEpisodeTimelineDocument({
      ...bundle.timeline,
      revision: bundle.timeline.revision + 1,
      subtitleEvents: subtitles,
    });
    return this.writeEpisodeBundle(packagePath, {
      episode: bundle.episode,
      timeline,
      srt: renderEpisodeSrt(
        timeline.subtitleEvents.map(({ startFrame, endFrame, displayText }) => ({
          startFrame,
          endFrame,
          text: displayText,
        })),
      ),
    });
  }

  private async writeEpisodeBundle(
    packagePath: string,
    compiled: CompiledEpisode,
  ): Promise<StoredEpisodeBundle> {
    const episode = assertEpisodeDocument(compiled.episode);
    const timeline = assertEpisodeTimelineDocument(compiled.timeline);
    if (episode.id !== timeline.episodeId) {
      throw new ProductionProblem(
        "episode_timeline.artifact_invalid",
        "The Episode and Timeline authorities do not match.",
      );
    }
    const episodeSerialized = serializeJson(episode);
    const timelineSerialized = serializeJson(timeline);
    const srt = compiled.srt;
    const episodeSha256 = sha256(episodeSerialized);
    const timelineSha256 = sha256(timelineSerialized);
    const srtSha256 = sha256(srt);
    const prefix = `episodes/${episode.id}`;
    const reference: EpisodeManifestReference = {
      id: episode.id,
      sourceId: episode.sourceId,
      relativePath: `${prefix}/episode.${episodeSha256}.json`,
      episodeSha256,
      timelinePath: `${prefix}/timeline.${timelineSha256}.json`,
      timelineSha256,
      srtPath: `${prefix}/subtitles.${srtSha256}.srt`,
      srtSha256,
      ordinal: episode.ordinal,
      status: episode.status,
      actualDurationFrames: episode.actualDurationFrames,
      manualPaddingFrames: episode.manualPaddingFrames,
      sourceStartFrame: episode.sourceStartFrame,
      sourceEndFrame: episode.sourceEndFrame,
      timelineRevision: timeline.revision,
    };
    assertBundleAuthority(reference, episode, timeline, srt);

    // All files are immutable and unreferenced until project.json commits the trio.
    await this.writeArtifact(
      packagePath,
      reference.relativePath,
      episodeSerialized,
      maximumEpisodeBytes,
    );
    await this.writeArtifact(
      packagePath,
      reference.srtPath,
      srt,
      maximumSrtBytes,
    );
    await this.writeArtifact(
      packagePath,
      reference.timelinePath,
      timelineSerialized,
      maximumTimelineBytes,
    );
    assertBundleAuthority(reference, episode, timeline, srt);
    return { reference, episode, timeline, srt };
  }

  private async readEpisodeAuthority(
    packagePath: string,
    reference: EpisodeManifestReference,
  ): Promise<{ episode: EpisodeDocument; timeline: EpisodeTimelineDocument }> {
    const [episodeBytes, timelineBytes] = await Promise.all([
      this.readArtifact(
        packagePath,
        reference.relativePath,
        reference.episodeSha256,
        maximumEpisodeBytes,
      ),
      this.readArtifact(
        packagePath,
        reference.timelinePath,
        reference.timelineSha256,
        maximumTimelineBytes,
      ),
    ]);
    try {
      const episode = assertEpisodeDocument(
        JSON.parse(episodeBytes.toString("utf8")) as unknown,
      );
      const timeline = assertEpisodeTimelineDocument(
        JSON.parse(timelineBytes.toString("utf8")) as unknown,
      );
      assertEpisodeTimelineAuthority(reference, episode, timeline);
      return { episode, timeline };
    } catch (error) {
      if (error instanceof ProductionProblem) {
        throw error;
      }
      throw new ProductionProblem(
        "episode_timeline.artifact_invalid",
        "The saved Episode Timeline authority is invalid.",
        { cause: error },
      );
    }
  }

  private async writeArtifact(
    packagePath: string,
    relativePath: string,
    content: string,
    maximumBytes: number,
  ): Promise<void> {
    assertPortableArtifactPath(relativePath);
    const bytes = Buffer.from(content, "utf8");
    if (bytes.byteLength > maximumBytes) {
      throw new ProductionProblem(
        "episode_timeline.artifact_too_large",
        "The Episode Timeline artifact exceeds the supported size.",
      );
    }
    await this.boundary.beforeAccess?.({ operation: "write", relativePath });
    const destination = join(packagePath, relativePath);
    await ensureRealDirectory(dirname(destination), packagePath);
    const directoryIdentities = await captureEpisodeTimelineDirectoryChain(
      packagePath,
      destination,
    );
    const rootDirectoryIdentities = directoryIdentities.slice(0, 1);
    await assertEpisodeTimelineDirectoryChain(directoryIdentities);
    await this.boundary.beforePathOperation?.({
      operation: "write",
      phase: "before_file_open",
      relativePath,
    });
    try {
      const current = await readBoundedRegularFileBytes(
        destination,
        maximumBytes,
        { requireSingleLink: true },
      );
      await assertEpisodeTimelineDirectoryChain(directoryIdentities);
      if (!current.equals(bytes)) {
        throw new ProductionProblem(
          "episode_timeline.artifact_conflict",
          "An Episode Timeline artifact conflicts with its content address.",
        );
      } else {
        return;
      }
    } catch (error) {
      await assertEpisodeTimelineDirectoryChain(directoryIdentities);
      if (
        error instanceof BoundedRegularFileProblem &&
        error.reason === "not_regular" &&
        (await convergeInterruptedArtifactPair({
          packagePath,
          destination,
          relativePath,
          expectedBytes: bytes,
          maximumBytes,
          directoryIdentities,
        }))
      ) {
        return;
      }
      if (
        !(error instanceof BoundedRegularFileProblem) ||
        error.reason !== "missing"
      ) {
        throw error;
      }
    }

    // Node does not expose openat(2)/renameat(2). Stage under the captured
    // package root so a nested parent swap cannot carry the staged inode out.
    const temporaryPath = join(
      packagePath,
      `${artifactStagePrefix}${sha256(relativePath)}-${sha256(bytes)}-` +
        randomUUID(),
    );
    let handle;
    let stagedIdentity: ArtifactFileIdentity | undefined;
    let publishedIdentity: ArtifactFileIdentity | undefined;
    try {
      await assertEpisodeTimelineDirectoryChain(directoryIdentities);
      handle = await open(
        temporaryPath,
        fileSystemConstants.O_WRONLY |
          fileSystemConstants.O_CREAT |
          fileSystemConstants.O_EXCL |
          fileSystemConstants.O_NOFOLLOW,
        0o600,
      );
      const openedMetadata = await handle.stat({ bigint: true });
      stagedIdentity = {
        device: openedMetadata.dev,
        inode: openedMetadata.ino,
      };
      activeArtifactStages.add(temporaryPath);
      if (!openedMetadata.isFile() || openedMetadata.nlink !== 1n) {
        throw episodeTimelineDirectoryProblem(
          new Error("The staged artifact is not a single-link regular file."),
        );
      }
      await handle.writeFile(bytes);
      await handle.sync();
      const writtenMetadata = await handle.stat({ bigint: true });
      if (
        !writtenMetadata.isFile() ||
        writtenMetadata.nlink !== 1n ||
        writtenMetadata.dev !== stagedIdentity.device ||
        writtenMetadata.ino !== stagedIdentity.inode ||
        writtenMetadata.size !== BigInt(bytes.byteLength)
      ) {
        throw episodeTimelineDirectoryProblem(
          new Error("The staged artifact identity changed while it was written."),
        );
      }
      await handle.close();
      handle = undefined;

      await assertArtifactFileIdentity(temporaryPath, stagedIdentity, 1n);
      const stagedBytes = await readBoundedRegularFileBytes(
        temporaryPath,
        maximumBytes,
        { requireSingleLink: true },
      );
      if (!stagedBytes.equals(bytes)) {
        throw new ProductionProblem(
          "episode_timeline.artifact_conflict",
          "The staged Episode Timeline artifact changed before publication.",
        );
      }
      await assertEpisodeTimelineDirectoryChain(directoryIdentities);
      // The hook models an adversarial change between checks. Reassert the
      // captured chain again immediately before no-replace publication. If
      // certainty is lost after link(2), retain the owned pair for recovery.
      await this.boundary.beforePathOperation?.({
        operation: "write",
        phase: "before_publish",
        relativePath,
      });
      await assertEpisodeTimelineDirectoryChain(directoryIdentities);
      try {
        await link(temporaryPath, destination);
        publishedIdentity = stagedIdentity;
        await this.boundary.beforePathOperation?.({
          operation: "write",
          phase: "after_publish",
          relativePath,
        });
      } catch (error) {
        await assertEpisodeTimelineDirectoryChain(directoryIdentities);
        if (!hasErrorCode(error, "EEXIST")) {
          throw episodeTimelineDirectoryProblem(error);
        }
        const concurrent = await readBoundedRegularFileBytes(
          destination,
          maximumBytes,
          { requireSingleLink: true },
        );
        await assertEpisodeTimelineDirectoryChain(directoryIdentities);
        if (!concurrent.equals(bytes)) {
          throw new ProductionProblem(
            "episode_timeline.artifact_conflict",
            "An Episode Timeline artifact conflicts with its content address.",
          );
        }
        await discardReservedArtifactStage(
          temporaryPath,
          stagedIdentity,
          1n,
          rootDirectoryIdentities,
        );
        activeArtifactStages.delete(temporaryPath);
        stagedIdentity = undefined;
        return;
      }

      await assertEpisodeTimelineDirectoryChain(directoryIdentities);
      await assertArtifactFileIdentity(destination, publishedIdentity, 2n);
      await assertArtifactFileIdentity(temporaryPath, stagedIdentity, 2n);
      await syncDirectory(dirname(destination));
      await discardReservedArtifactStage(
        temporaryPath,
        stagedIdentity,
        2n,
        rootDirectoryIdentities,
        destination,
      );
      activeArtifactStages.delete(temporaryPath);
      stagedIdentity = undefined;
      await syncDirectory(dirname(destination));
      const verified = await readBoundedRegularFileBytes(
        destination,
        maximumBytes,
        { requireSingleLink: true },
      );
      if (!verified.equals(bytes)) {
        throw new ProductionProblem(
          "episode_timeline.artifact_conflict",
          "An Episode Timeline artifact changed while it was saved.",
        );
      }
      await assertArtifactFileIdentity(destination, publishedIdentity, 1n);
      await assertEpisodeTimelineDirectoryChain(directoryIdentities);
      publishedIdentity = undefined;
    } catch (error) {
      await handle?.close().catch(() => undefined);
      handle = undefined;
      if (publishedIdentity !== undefined) {
        throw episodeTimelineRecoveryRequired(error);
      }
      const recoveryErrors: unknown[] = [];
      if (stagedIdentity !== undefined) {
        if (
          !(await discardReservedArtifactStage(
            temporaryPath,
            stagedIdentity,
            1n,
            rootDirectoryIdentities,
          )
            .then(() => true)
            .catch((recoveryError) => {
              recoveryErrors.push(recoveryError);
              return false;
            }))
        ) {
          recoveryErrors.push(
            new Error("The staged artifact could not be removed safely."),
          );
        }
        activeArtifactStages.delete(temporaryPath);
      }
      if (recoveryErrors.length > 0) {
        throw episodeTimelineRecoveryRequired(
          new AggregateError([error, ...recoveryErrors]),
        );
      }
      throw error;
    } finally {
      activeArtifactStages.delete(temporaryPath);
      await handle?.close().catch(() => undefined);
    }
  }

  private async readArtifact(
    packagePath: string,
    relativePath: string,
    expectedSha256: string,
    maximumBytes: number,
    kind: "artifact" | "srt" = "artifact",
  ): Promise<Buffer> {
    assertPortableArtifactPath(relativePath);
    await this.boundary.beforeAccess?.({ operation: "read", relativePath });
    const path = join(packagePath, relativePath);
    try {
      const directoryIdentities = await captureStableDirectoryChain(
        packagePath,
        path,
      );
      await assertStableDirectoryChain(directoryIdentities);
      await this.boundary.beforePathOperation?.({
        operation: "read",
        phase: "before_file_open",
        relativePath,
      });
      const bytes = await readBoundedRegularFileBytes(
        path,
        maximumBytes,
        { requireSingleLink: true },
      );
      await assertStableDirectoryChain(directoryIdentities);
      if (sha256(bytes) !== expectedSha256) {
        throw new ProductionProblem(
          kind === "srt"
            ? "episode_timeline.srt_corrupt"
            : "episode_timeline.artifact_invalid",
          kind === "srt"
            ? "The derived SRT no longer matches its checksum."
            : "The Episode Timeline artifact no longer matches its checksum.",
        );
      }
      return bytes;
    } catch (error) {
      if (error instanceof ProductionProblem) {
        throw error;
      }
      if (error instanceof StableDirectoryChainProblem) {
        throw new ProductionProblem(
          "episode_timeline.path_invalid",
          "The Episode Timeline storage directory is invalid.",
          { cause: error },
        );
      }
      if (
        kind === "srt" &&
        error instanceof BoundedRegularFileProblem &&
        error.reason === "missing"
      ) {
        throw new ProductionProblem(
          "episode_timeline.srt_missing",
          "The derived SRT is missing.",
          { cause: error },
        );
      }
      throw new ProductionProblem(
        "episode_timeline.artifact_invalid",
        "The Episode Timeline artifact could not be read.",
        { cause: error },
      );
    }
  }
}

async function captureEpisodeTimelineDirectoryChain(
  packagePath: string,
  artifactPath: string,
) {
  try {
    return await captureStableDirectoryChain(packagePath, artifactPath);
  } catch (error) {
    throw episodeTimelineDirectoryProblem(error);
  }
}

async function assertEpisodeTimelineDirectoryChain(
  identities: Parameters<typeof assertStableDirectoryChain>[0],
): Promise<void> {
  try {
    await assertStableDirectoryChain(identities);
  } catch (error) {
    throw episodeTimelineDirectoryProblem(error);
  }
}

function episodeTimelineDirectoryProblem(cause: unknown): ProductionProblem {
  return new ProductionProblem(
    "episode_timeline.path_invalid",
    "The Episode Timeline storage directory is invalid.",
    { cause },
  );
}

function episodeTimelineRecoveryRequired(cause: unknown): ProductionProblem {
  return new ProductionProblem(
    "project.recovery_required",
    "The Project must be reopened before Episode Timeline storage can continue.",
    { cause },
  );
}

interface ArtifactFileIdentity {
  device: bigint;
  inode: bigint;
}

async function convergeInterruptedArtifactPair(input: {
  packagePath: string;
  destination: string;
  relativePath: string;
  expectedBytes: Buffer;
  maximumBytes: number;
  directoryIdentities: Parameters<typeof assertStableDirectoryChain>[0];
}): Promise<boolean> {
  const destinationMetadata = await lstat(input.destination, { bigint: true });
  if (
    destinationMetadata.isSymbolicLink() ||
    !destinationMetadata.isFile() ||
    destinationMetadata.nlink !== 2n
  ) {
    return false;
  }
  const destinationIdentity = {
    device: destinationMetadata.dev,
    inode: destinationMetadata.ino,
  };
  const rootIdentities = await captureEpisodeTimelineDirectoryChain(
    input.packagePath,
    join(input.packagePath, ".episode-artifact-recovery-probe"),
  );
  try {
    await assertEpisodeTimelineDirectoryChain(input.directoryIdentities);
    await assertEpisodeTimelineDirectoryChain(rootIdentities);
    const destinationBytes = await readBoundedRegularFileBytes(
      input.destination,
      input.maximumBytes,
    );
    if (!destinationBytes.equals(input.expectedBytes)) {
      throw new ProductionProblem(
        "episode_timeline.artifact_conflict",
        "An interrupted Episode Timeline artifact conflicts with its content address.",
      );
    }

    const matchingStages: Array<{
      path: string;
      identity: ArtifactFileIdentity;
      linkCount: bigint;
    }> = [];
    let reservedStageEntries = 0;
    const expectedPathSha256 = sha256(input.relativePath);
    const expectedContentSha256 = sha256(input.expectedBytes);
    const directory = await opendir(input.packagePath);
    for await (const entry of directory) {
      if (!entry.name.startsWith(artifactStagePrefix)) {
        continue;
      }
      reservedStageEntries += 1;
      const nameMatch = artifactStageName.exec(entry.name);
      if (
        reservedStageEntries > maximumReservedStageEntries ||
        nameMatch === null ||
        entry.isSymbolicLink() ||
        !entry.isFile()
      ) {
        throw new Error("The reserved Episode artifact stage set is invalid.");
      }
      const stagePath = join(input.packagePath, entry.name);
      const stageMetadata = await lstat(stagePath, { bigint: true });
      if (
        stageMetadata.isSymbolicLink() ||
        !stageMetadata.isFile() ||
        stageMetadata.nlink < 1n
      ) {
        throw new Error("A reserved Episode artifact stage is invalid.");
      }
      if (
        nameMatch[1] === expectedPathSha256 &&
        nameMatch[2] === expectedContentSha256
      ) {
        matchingStages.push({
          path: stagePath,
          identity: {
            device: stageMetadata.dev,
            inode: stageMetadata.ino,
          },
          linkCount: stageMetadata.nlink,
        });
      }
    }
    await assertEpisodeTimelineDirectoryChain(input.directoryIdentities);
    await assertEpisodeTimelineDirectoryChain(rootIdentities);
    if (matchingStages.length === 0) {
      return false;
    }
    if (matchingStages.length !== 1) {
      throw new Error("The interrupted Episode artifact pair is ambiguous.");
    }
    const [stage] = matchingStages;
    if (
      !sameArtifactFileIdentity(stage!.identity, destinationIdentity) ||
      stage!.linkCount !== 2n ||
      activeArtifactStages.has(stage!.path)
    ) {
      throw new Error(
        "The interrupted Episode artifact pair is still active or ambiguous.",
      );
    }
    const stagePath = stage!.path;
    await assertArtifactFileIdentity(stagePath, destinationIdentity, 2n);
    const stageBytes = await readBoundedRegularFileBytes(
      stagePath!,
      input.maximumBytes,
    );
    if (!stageBytes.equals(input.expectedBytes)) {
      throw new Error("The interrupted Episode artifact stage content changed.");
    }
    await assertEpisodeTimelineDirectoryChain(input.directoryIdentities);
    await assertEpisodeTimelineDirectoryChain(rootIdentities);
    await assertArtifactFileIdentity(input.destination, destinationIdentity, 2n);
    await assertArtifactFileIdentity(stagePath!, destinationIdentity, 2n);

    // Node has no unlinkat(2) by opened-directory descriptor. This pathname
    // unlink is limited to the reserved Project-root stage alias; destination
    // is never removed. Every uncertainty below becomes recovery_required.
    await unlink(stagePath!);
    await syncDirectory(input.packagePath);
    await assertEpisodeTimelineDirectoryChain(rootIdentities);
    await assertEpisodeTimelineDirectoryChain(input.directoryIdentities);
    try {
      await lstat(stagePath, { bigint: true });
      throw new Error("The interrupted Episode artifact stage still exists.");
    } catch (error) {
      if (!hasErrorCode(error, "ENOENT")) {
        throw error;
      }
    }
    await assertArtifactFileIdentity(input.destination, destinationIdentity, 1n);
    const recovered = await readBoundedRegularFileBytes(
      input.destination,
      input.maximumBytes,
      { requireSingleLink: true },
    );
    if (!recovered.equals(input.expectedBytes)) {
      throw new Error("The recovered Episode artifact content changed.");
    }
    return true;
  } catch (error) {
    if (error instanceof ProductionProblem) {
      throw error;
    }
    throw episodeTimelineRecoveryRequired(error);
  }
}

function sameArtifactFileIdentity(
  left: ArtifactFileIdentity,
  right: ArtifactFileIdentity,
): boolean {
  return left.device === right.device && left.inode === right.inode;
}

async function captureArtifactFileIdentity(
  path: string,
  expectedLinkCount: bigint,
): Promise<ArtifactFileIdentity> {
  try {
    const metadata = await lstat(path, { bigint: true });
    if (
      metadata.isSymbolicLink() ||
      !metadata.isFile() ||
      metadata.nlink !== expectedLinkCount
    ) {
      throw new Error("The artifact path is not a bounded regular file.");
    }
    return { device: metadata.dev, inode: metadata.ino };
  } catch (error) {
    throw episodeTimelineDirectoryProblem(error);
  }
}

async function assertArtifactFileIdentity(
  path: string,
  identity: ArtifactFileIdentity,
  expectedLinkCount: bigint,
): Promise<void> {
  const current = await captureArtifactFileIdentity(path, expectedLinkCount);
  if (!sameArtifactFileIdentity(current, identity)) {
    throw episodeTimelineDirectoryProblem(
      new Error("The artifact inode changed during storage access."),
    );
  }
}

async function discardReservedArtifactStage(
  path: string,
  identity: ArtifactFileIdentity,
  expectedLinkCount: bigint,
  rootDirectoryIdentities: Parameters<typeof assertStableDirectoryChain>[0],
  remainingAliasPath?: string,
): Promise<void> {
  const rootPath = rootDirectoryIdentities[0]?.path;
  if (
    rootPath === undefined ||
    dirname(path) !== rootPath ||
    !artifactStageName.test(basename(path))
  ) {
    throw episodeTimelineRecoveryRequired(
      new Error("The reserved Episode artifact stage path is invalid."),
    );
  }
  await assertEpisodeTimelineDirectoryChain(rootDirectoryIdentities);
  let metadata;
  try {
    metadata = await lstat(path, { bigint: true });
  } catch (error) {
    throw episodeTimelineRecoveryRequired(error);
  }
  if (
    metadata.isSymbolicLink() ||
    !metadata.isFile() ||
    metadata.nlink !== expectedLinkCount ||
    metadata.dev !== identity.device ||
    metadata.ino !== identity.inode
  ) {
    throw episodeTimelineRecoveryRequired(
      new Error("The reserved Episode artifact stage identity changed."),
    );
  }
  await assertEpisodeTimelineDirectoryChain(rootDirectoryIdentities);
  if (remainingAliasPath !== undefined) {
    await assertArtifactFileIdentity(
      remainingAliasPath,
      identity,
      expectedLinkCount,
    );
  }
  // This is an intentionally bounded pathname unlink in a reserved Project-root
  // namespace, not an atomic inode-conditional delete. Any uncertainty is
  // reported as recovery_required and the destination is never removed.
  await unlink(path);
  await syncDirectory(rootPath);
  await assertEpisodeTimelineDirectoryChain(rootDirectoryIdentities);
  try {
    await lstat(path, { bigint: true });
    throw episodeTimelineRecoveryRequired(
      new Error("The reserved Episode artifact stage still exists."),
    );
  } catch (error) {
    if (!hasErrorCode(error, "ENOENT")) {
      if (
        error instanceof ProductionProblem &&
        error.code === "project.recovery_required"
      ) {
        throw error;
      }
      throw episodeTimelineRecoveryRequired(error);
    }
  }
  if (remainingAliasPath !== undefined) {
    await assertArtifactFileIdentity(
      remainingAliasPath,
      identity,
      expectedLinkCount - 1n,
    ).catch((error) => {
      throw episodeTimelineRecoveryRequired(error);
    });
  }
}

function spokenTextForSubtitle(
  timeline: EpisodeTimelineDocument,
  subtitle: EpisodeTimelineDocument["subtitleEvents"][number],
): string {
  return subtitle.narrationSegmentIds
    .map((segmentId) =>
      timeline.narrationSegments.find(({ id }) => id === segmentId)?.spokenText,
    )
    .filter((text): text is string => text !== undefined)
    .join("");
}

function assertBundleAuthority(
  reference: EpisodeManifestReference,
  episode: EpisodeDocument,
  timeline: EpisodeTimelineDocument,
  srt: string,
): void {
  assertEpisodeTimelineAuthority(reference, episode, timeline);
  assertDerivedSrtAuthority(
    timeline,
    srt,
    "episode_timeline.artifact_invalid",
  );
}

function assertDerivedSrtAuthority(
  timeline: EpisodeTimelineDocument,
  srt: string,
  problemCode: "episode_timeline.artifact_invalid" | "episode_timeline.srt_corrupt",
): void {
  const expectedSrt = renderEpisodeSrt(
    timeline.subtitleEvents.map(({ startFrame, endFrame, displayText }) => ({
      startFrame,
      endFrame,
      text: displayText,
    })),
  );
  if (expectedSrt !== srt) {
    throw new ProductionProblem(
      problemCode,
      "The SRT no longer matches the Timeline authority.",
    );
  }
}

function assertEpisodeTimelineAuthority(
  reference: EpisodeManifestReference,
  episode: EpisodeDocument,
  timeline: EpisodeTimelineDocument,
): void {
  if (
    reference.id !== episode.id ||
    reference.id !== timeline.episodeId ||
    episode.projectId !== timeline.projectId ||
    reference.sourceId !== episode.sourceId ||
    reference.sourceId !== timeline.sourceId ||
    reference.ordinal !== episode.ordinal ||
    reference.actualDurationFrames !== episode.actualDurationFrames ||
    reference.actualDurationFrames !== timeline.durationFrames ||
    reference.manualPaddingFrames !== episode.manualPaddingFrames ||
    reference.manualPaddingFrames !== timeline.manualPaddingFrames ||
    reference.sourceStartFrame !== episode.sourceStartFrame ||
    reference.sourceStartFrame !== timeline.sourceStartFrame ||
    reference.sourceEndFrame !== episode.sourceEndFrame ||
    reference.sourceEndFrame !== timeline.sourceEndFrame ||
    reference.timelineRevision !== timeline.revision ||
    episode.narrationMasterId !== timeline.narrationMaster.id ||
    episode.narrationMasterSha256 !== timeline.narrationMaster.sha256 ||
    episode.narrationMasterDurationFrames !==
      timeline.narrationMaster.durationFrames ||
    episode.spokenTextSha256 !== timeline.narrationMaster.spokenTextSha256
  ) {
    throw new ProductionProblem(
      "episode_timeline.artifact_invalid",
      "The Episode, Timeline, and SRT authorities do not match.",
    );
  }
}

function assertPortableArtifactPath(relativePath: string): void {
  if (
    relativePath.startsWith("/") ||
    relativePath.includes("\\") ||
    relativePath.split("/").some((part) => part === "" || part === "." || part === "..") ||
    !/^(?:episodes\/episode_[A-Za-z0-9_-]{1,160}\/(?:episode|timeline)\.[a-f0-9]{64}\.json|episodes\/episode_[A-Za-z0-9_-]{1,160}\/subtitles\.[a-f0-9]{64}(?:\.recovery-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})?\.srt|sources\/narration\/source_[A-Za-z0-9_-]{1,128}\.[a-f0-9]{64}\.[a-f0-9]{64}\.alignment\.json)$/u.test(
      relativePath,
    )
  ) {
    throw new ProductionProblem(
      "episode_timeline.path_invalid",
      "The Episode Timeline artifact path is invalid.",
    );
  }
}

async function ensureRealDirectory(path: string, packagePath: string): Promise<void> {
  if (path === packagePath) {
    return;
  }
  const parent = dirname(path);
  await ensureRealDirectory(parent, packagePath);
  try {
    const metadata = await lstat(path);
    if (!metadata.isDirectory() || metadata.isSymbolicLink()) {
      throw new ProductionProblem(
        "episode_timeline.path_invalid",
        "The Episode Timeline storage directory is invalid.",
      );
    }
  } catch (error) {
    if (hasErrorCode(error, "ENOENT")) {
      await mkdir(path);
      return;
    }
    throw error;
  }
}

async function syncDirectory(path: string): Promise<void> {
  const handle = await open(path, fileSystemConstants.O_RDONLY);
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

function serializeJson(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function sha256(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

function hasErrorCode(error: unknown, code: string): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    (error as NodeJS.ErrnoException).code === code
  );
}
