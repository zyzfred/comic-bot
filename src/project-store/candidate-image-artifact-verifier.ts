import { createHash } from "node:crypto";
import { join, relative, resolve } from "node:path";

import { inspectCandidateImage } from "../images/candidate-image-file";
import {
  inspectBoundedRegularFileIdentity,
  readBoundedRegularFileBytesWithIdentity,
  type BoundedRegularFileIdentity,
} from "../node/bounded-regular-file";
import {
  assertStableDirectoryChain,
  captureStableDirectoryChain,
  type StableDirectoryIdentity,
} from "../node/stable-directory-chain";
import {
  CANDIDATE_IMAGE_CONTRACT_LIMITS,
  type CandidateImage,
  type CandidateManifestDocument,
} from "../shared/candidate-image-contract";

const maximumCachedCandidateImages =
  CANDIDATE_IMAGE_CONTRACT_LIMITS.shots *
  CANDIDATE_IMAGE_CONTRACT_LIMITS.candidatesPerShot;

export interface CandidateImageStorageWorkObservation {
  purpose: "manifest_verification";
  mode: "metadata_probe" | "whole_file_buffer" | "cache_hit";
  relativePath: string;
  byteLength: number;
}

export interface CandidateImageArtifactVerifierOptions {
  beforeRead?(relativePath: string): void | Promise<void>;
  onStorageWork?(
    observation: Readonly<CandidateImageStorageWorkObservation>,
  ): void;
}

export interface CandidateImageProjectRootIdentity {
  device: bigint;
  inode: bigint;
}

export interface VerifyCandidateManifestArtifactsRequest {
  packagePath: string;
  projectRootIdentity: Readonly<CandidateImageProjectRootIdentity>;
  document: Readonly<CandidateManifestDocument>;
}

export class CandidateImageArtifactVerificationProblem extends Error {
  constructor(options: ErrorOptions = {}) {
    super("Candidate Image artifact verification failed.", options);
    this.name = "CandidateImageArtifactVerificationProblem";
  }
}

export class CandidateImageArtifactVerifier {
  private readonly verifiedByLogicalSlot = new Map<string, string>();
  private readonly inFlight = new Map<
    string,
    Promise<BoundedRegularFileIdentity>
  >();
  private epoch = 0;

  constructor(
    private readonly options: Readonly<CandidateImageArtifactVerifierOptions> = {},
  ) {}

  clear(): void {
    this.epoch += 1;
    this.verifiedByLogicalSlot.clear();
    this.inFlight.clear();
  }

  async verifyManifestArtifacts(
    request: Readonly<VerifyCandidateManifestArtifactsRequest>,
  ): Promise<void> {
    for (const shot of request.document.shots) {
      for (const candidate of shot.candidates) {
        await this.verifyArtifact(request, shot.shotId, candidate);
      }
    }
  }

  async verifyArtifact(
    request: Readonly<VerifyCandidateManifestArtifactsRequest>,
    shotId: string,
    candidate: Readonly<CandidateImage>,
  ): Promise<void> {
    const relativePath = candidate.artifact.relativePath;
    const path = join(request.packagePath, relativePath);
    const directoryChain = await captureStableDirectoryChain(
      request.packagePath,
      path,
    );
    assertRootIdentity(directoryChain, request.projectRootIdentity);
    await this.options.beforeRead?.(relativePath);
    await assertStableDirectoryChain(directoryChain);
    assertRootIdentity(directoryChain, request.projectRootIdentity);

    const observedIdentity = await this.inspectIdentity(path, relativePath);
    await assertStableDirectoryChain(directoryChain);
    const logicalSlot = candidateLogicalSlot(
      request,
      shotId,
      candidate,
    );
    const verificationKey = candidateVerificationKey(
      request,
      directoryChain,
      candidate,
      observedIdentity,
    );

    if (this.verifiedByLogicalSlot.get(logicalSlot) === verificationKey) {
      await this.assertStillCurrent(
        path,
        relativePath,
        directoryChain,
        observedIdentity,
        request.projectRootIdentity,
      );
      this.touch(logicalSlot, verificationKey);
      this.observe("cache_hit", relativePath, Number(observedIdentity.size));
      return;
    }
    this.verifiedByLogicalSlot.delete(logicalSlot);

    let pending = this.inFlight.get(verificationKey);
    if (pending === undefined) {
      pending = this.readAndVerify(
        path,
        relativePath,
        candidate,
        observedIdentity,
      );
      this.inFlight.set(verificationKey, pending);
    }
    const epoch = this.epoch;
    let verifiedIdentity: BoundedRegularFileIdentity;
    try {
      verifiedIdentity = await pending;
    } catch (error) {
      this.verifiedByLogicalSlot.delete(logicalSlot);
      throw error;
    } finally {
      if (this.inFlight.get(verificationKey) === pending) {
        this.inFlight.delete(verificationKey);
      }
    }
    if (!sameFileIdentity(verifiedIdentity, observedIdentity)) {
      throw new CandidateImageArtifactVerificationProblem();
    }
    await this.assertStillCurrent(
      path,
      relativePath,
      directoryChain,
      verifiedIdentity,
      request.projectRootIdentity,
    );
    if (this.epoch === epoch) {
      this.remember(logicalSlot, verificationKey);
    }
  }

  private async readAndVerify(
    path: string,
    relativePath: string,
    candidate: Readonly<CandidateImage>,
    observedIdentity: Readonly<BoundedRegularFileIdentity>,
  ): Promise<BoundedRegularFileIdentity> {
    this.observe(
      "whole_file_buffer",
      relativePath,
      Number(observedIdentity.size),
    );
    const read = await readBoundedRegularFileBytesWithIdentity(
      path,
      CANDIDATE_IMAGE_CONTRACT_LIMITS.artifactBytes,
      { requireSingleLink: true },
    );
    const inspected = inspectCandidateImage(read.bytes);
    if (
      !sameFileIdentity(read.identity, observedIdentity) ||
      read.bytes.byteLength !== candidate.artifact.bytes ||
      sha256(read.bytes) !== candidate.artifact.sha256 ||
      inspected === null ||
      inspected.mediaType !== candidate.artifact.mediaType ||
      inspected.width !== candidate.artifact.width ||
      inspected.height !== candidate.artifact.height
    ) {
      throw new CandidateImageArtifactVerificationProblem();
    }
    return read.identity;
  }

  private async assertStillCurrent(
    path: string,
    relativePath: string,
    directoryChain: readonly StableDirectoryIdentity[],
    identity: Readonly<BoundedRegularFileIdentity>,
    rootIdentity: Readonly<CandidateImageProjectRootIdentity>,
  ): Promise<void> {
    await assertStableDirectoryChain(directoryChain);
    assertRootIdentity(directoryChain, rootIdentity);
    const currentIdentity = await this.inspectIdentity(path, relativePath);
    await assertStableDirectoryChain(directoryChain);
    assertRootIdentity(directoryChain, rootIdentity);
    if (!sameFileIdentity(currentIdentity, identity)) {
      throw new CandidateImageArtifactVerificationProblem();
    }
  }

  private async inspectIdentity(
    path: string,
    relativePath: string,
  ): Promise<BoundedRegularFileIdentity> {
    this.observe("metadata_probe", relativePath, 0);
    return inspectBoundedRegularFileIdentity(
      path,
      CANDIDATE_IMAGE_CONTRACT_LIMITS.artifactBytes,
      { requireSingleLink: true },
    );
  }

  private observe(
    mode: CandidateImageStorageWorkObservation["mode"],
    relativePath: string,
    byteLength: number,
  ): void {
    this.options.onStorageWork?.(
      Object.freeze({
        purpose: "manifest_verification" as const,
        mode,
        relativePath,
        byteLength,
      }),
    );
  }

  private remember(logicalSlot: string, verificationKey: string): void {
    this.verifiedByLogicalSlot.delete(logicalSlot);
    while (this.verifiedByLogicalSlot.size >= maximumCachedCandidateImages) {
      const oldest = this.verifiedByLogicalSlot.keys().next().value;
      if (oldest === undefined) break;
      this.verifiedByLogicalSlot.delete(oldest);
    }
    this.verifiedByLogicalSlot.set(logicalSlot, verificationKey);
  }

  private touch(logicalSlot: string, verificationKey: string): void {
    this.verifiedByLogicalSlot.delete(logicalSlot);
    this.verifiedByLogicalSlot.set(logicalSlot, verificationKey);
  }
}

function candidateLogicalSlot(
  request: Readonly<VerifyCandidateManifestArtifactsRequest>,
  shotId: string,
  candidate: Readonly<CandidateImage>,
): string {
  return JSON.stringify([
    resolve(request.packagePath),
    request.projectRootIdentity.device.toString(),
    request.projectRootIdentity.inode.toString(),
    request.document.episodeId,
    shotId,
    candidate.ordinal,
    candidate.artifact.artifactId,
  ]);
}

function candidateVerificationKey(
  request: Readonly<VerifyCandidateManifestArtifactsRequest>,
  directoryChain: readonly StableDirectoryIdentity[],
  candidate: Readonly<CandidateImage>,
  identity: Readonly<BoundedRegularFileIdentity>,
): string {
  const root = resolve(request.packagePath);
  return JSON.stringify({
    projectRoot: {
      path: root,
      device: request.projectRootIdentity.device.toString(),
      inode: request.projectRootIdentity.inode.toString(),
    },
    parentDirectories: directoryChain.map((directory) => ({
      path: relative(root, directory.path),
      device: directory.device.toString(),
      inode: directory.inode.toString(),
    })),
    relativePath: candidate.artifact.relativePath,
    file: serializableFileIdentity(identity),
    expected: {
      sha256: candidate.artifact.sha256,
      bytes: candidate.artifact.bytes,
      mediaType: candidate.artifact.mediaType,
      width: candidate.artifact.width,
      height: candidate.artifact.height,
    },
  });
}

function serializableFileIdentity(
  identity: Readonly<BoundedRegularFileIdentity>,
): Record<string, string> {
  return {
    device: identity.device.toString(),
    inode: identity.inode.toString(),
    size: identity.size.toString(),
    modifiedAtNanoseconds: identity.modifiedAtNanoseconds.toString(),
    changedAtNanoseconds: identity.changedAtNanoseconds.toString(),
    hardLinkCount: identity.hardLinkCount.toString(),
  };
}

function sameFileIdentity(
  left: Readonly<BoundedRegularFileIdentity>,
  right: Readonly<BoundedRegularFileIdentity>,
): boolean {
  return (
    left.device === right.device &&
    left.inode === right.inode &&
    left.size === right.size &&
    left.modifiedAtNanoseconds === right.modifiedAtNanoseconds &&
    left.changedAtNanoseconds === right.changedAtNanoseconds &&
    left.hardLinkCount === right.hardLinkCount
  );
}

function assertRootIdentity(
  directoryChain: readonly StableDirectoryIdentity[],
  expected: Readonly<CandidateImageProjectRootIdentity>,
): void {
  const root = directoryChain[0];
  if (
    root === undefined ||
    root.device !== expected.device ||
    root.inode !== expected.inode
  ) {
    throw new CandidateImageArtifactVerificationProblem();
  }
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}
