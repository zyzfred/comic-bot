import { randomUUID } from "node:crypto";
import {
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  rm,
  unlink,
} from "node:fs/promises";
import { join } from "node:path";

import {
  maximumNarrationTransportAudioBytes,
  NarrationAdapterProblem,
  validateNarrationStagedArtifact,
  type NarrationAudioMediaType,
  type NarrationSentenceTiming,
  type NarrationStagedDownloadedArtifact,
} from "./narration-adapter";

export interface MiniMaxNarrationFileDecodeRequest {
  inputPath: string;
  outputPath: string;
  contentType: string | null;
  maximumOutputBytes: number;
}

export interface MiniMaxNarrationFileDecodeResult {
  audioSha256: string;
  audioByteLength: number;
  mediaType: NarrationAudioMediaType;
  durationMilliseconds: number;
  sampleRateHz: number;
  channels: 1 | 2;
  sentenceTimings: readonly NarrationSentenceTiming[];
}

export interface MiniMaxNarrationFileStagerOptions {
  stagingRoot: string;
  decodeFile(
    request: MiniMaxNarrationFileDecodeRequest,
    signal: AbortSignal,
  ): Promise<MiniMaxNarrationFileDecodeResult>;
  artifactTtlMilliseconds?: number;
  fileSystemBoundary?: {
    afterStagingRootInspection?(): void | Promise<void>;
  };
}

interface StagedArtifactLease {
  directory: string;
  timeout: ReturnType<typeof setTimeout>;
}

interface StagingRootIdentity {
  device: bigint;
  inode: bigint;
}

const defaultArtifactTtlMilliseconds = 10 * 60 * 1_000;

/**
 * Main-owned ingress for formal MiniMax output. Provider bytes are streamed to
 * a private file and the CPU-heavy decoder receives only file paths.
 */
export class MiniMaxNarrationFileStager {
  readonly #options: MiniMaxNarrationFileStagerOptions;
  readonly #leases = new Map<string, StagedArtifactLease>();
  readonly #inFlight = new Set<AbortController>();
  readonly #operations = new Set<Promise<NarrationStagedDownloadedArtifact>>();
  #initialization: Promise<void> | null = null;
  #shutdown: Promise<void> | null = null;
  #closed = false;

  constructor(options: MiniMaxNarrationFileStagerOptions) {
    const ttl = options.artifactTtlMilliseconds ?? defaultArtifactTtlMilliseconds;
    if (!Number.isSafeInteger(ttl) || ttl <= 0) {
      throw new RangeError("artifactTtlMilliseconds must be positive.");
    }
    this.#options = options;
  }

  stageDownloadedOutput(input: {
    response: Response;
    contentType: string | null;
    maximumOutputBytes: number;
    signal?: AbortSignal;
  }): Promise<NarrationStagedDownloadedArtifact> {
    if (
      this.#closed ||
      !Number.isSafeInteger(input.maximumOutputBytes) ||
      input.maximumOutputBytes <= 0 ||
      input.maximumOutputBytes > maximumNarrationTransportAudioBytes
    ) {
      return rejectInvalidStagingInput(input.response);
    }
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    input.signal?.addEventListener("abort", onAbort, { once: true });
    if (input.signal?.aborted === true) {
      controller.abort();
    }
    this.#inFlight.add(controller);
    const operation = this.#stageDownloadedOutput(input, controller);
    this.#operations.add(operation);
    const cleanup = () => {
      input.signal?.removeEventListener("abort", onAbort);
      this.#inFlight.delete(controller);
      this.#operations.delete(operation);
    };
    void operation.then(cleanup, cleanup);
    return operation;
  }

  async #stageDownloadedOutput(
    input: {
      response: Response;
      contentType: string | null;
      maximumOutputBytes: number;
    },
    controller: AbortController,
  ): Promise<NarrationStagedDownloadedArtifact> {
    let directory: string | null = null;
    let leased = false;
    try {
      throwIfAborted(controller.signal);
      await this.initialize();
      throwIfAborted(controller.signal);
      const rootIdentity = await inspectRealStagingRoot(
        this.#options.stagingRoot,
      );
      throwIfAborted(controller.signal);
      await this.#options.fileSystemBoundary?.afterStagingRootInspection?.();
      throwIfAborted(controller.signal);
      directory = await mkdtemp(join(this.#options.stagingRoot, "artifact-"));
      await assertStagingRootIdentity(this.#options.stagingRoot, rootIdentity);
      throwIfAborted(controller.signal);
      const directoryMetadata = await lstat(directory);
      if (directoryMetadata.isSymbolicLink() || !directoryMetadata.isDirectory()) {
        throw new NarrationAdapterProblem("narration.artifact_invalid", false);
      }
      const inputPath = join(directory, "provider.bundle");
      const outputPath = join(directory, "narration.audio.mp3");
      await streamResponseToPrivateFile(
        input.response,
        inputPath,
        input.maximumOutputBytes,
        controller.signal,
      );
      const decoded = await this.#options.decodeFile(
        {
          inputPath,
          outputPath,
          contentType: input.contentType,
          maximumOutputBytes: input.maximumOutputBytes,
        },
        controller.signal,
      );
      throwIfAborted(controller.signal);
      await assertPrivateDecodedFile(outputPath, decoded.audioByteLength);
      throwIfAborted(controller.signal);
      const token = `narration_staging_${randomUUID().replaceAll("-", "")}`;
      const artifact = validateNarrationStagedArtifact({
        audioFile: {
          token,
          path: outputPath,
          sha256: decoded.audioSha256,
          byteLength: decoded.audioByteLength,
        },
        mediaType: decoded.mediaType,
        durationMilliseconds: decoded.durationMilliseconds,
        sampleRateHz: decoded.sampleRateHz,
        channels: decoded.channels,
        sentenceTimings: decoded.sentenceTimings,
      });
      await unlink(inputPath).catch(() => undefined);
      const ttl =
        this.#options.artifactTtlMilliseconds ?? defaultArtifactTtlMilliseconds;
      const timeout = setTimeout(() => {
        void this.releaseStagedOutput(token);
      }, ttl);
      timeout.unref?.();
      this.#leases.set(token, { directory, timeout });
      leased = true;
      return artifact;
    } catch (error) {
      if (controller.signal.aborted || this.#closed) {
        throw new NarrationAdapterProblem("narration.request_cancelled", true);
      }
      if (error instanceof NarrationAdapterProblem) {
        throw error;
      }
      throw new NarrationAdapterProblem("narration.artifact_invalid", false);
    } finally {
      if (!leased && directory !== null) {
        await rm(directory, { recursive: true, force: true }).catch(
          () => undefined,
        );
      }
    }
  }

  async releaseStagedOutput(token: string): Promise<void> {
    const lease = this.#leases.get(token);
    if (lease === undefined) {
      return;
    }
    this.#leases.delete(token);
    clearTimeout(lease.timeout);
    await rm(lease.directory, { recursive: true, force: true }).catch(
      () => undefined,
    );
  }

  shutdown(): Promise<void> {
    if (this.#shutdown === null) {
      this.#shutdown = this.#shutdownNow();
    }
    return this.#shutdown;
  }

  async #shutdownNow(): Promise<void> {
    this.#closed = true;
    for (const controller of this.#inFlight) {
      controller.abort();
    }
    await Promise.allSettled([...this.#operations]);
    await Promise.all(
      [...this.#leases.keys()].map((token) => this.releaseStagedOutput(token)),
    );
  }

  initialize(): Promise<void> {
    if (this.#initialization === null) {
      this.#initialization = this.#initialize();
    }
    return this.#initialization;
  }

  async #initialize(): Promise<void> {
    await mkdir(this.#options.stagingRoot, { recursive: true, mode: 0o700 });
    const identity = await inspectRealStagingRoot(this.#options.stagingRoot);
    const entries = await readdir(this.#options.stagingRoot, {
      withFileTypes: true,
    });
    for (const entry of entries) {
      if (!/^artifact-[A-Za-z0-9]{6}$/u.test(entry.name)) {
        throw new NarrationAdapterProblem("narration.artifact_invalid", false);
      }
      const path = join(this.#options.stagingRoot, entry.name);
      const metadata = await lstat(path);
      if (metadata.isSymbolicLink() || !metadata.isDirectory()) {
        throw new NarrationAdapterProblem("narration.artifact_invalid", false);
      }
      await assertStagingRootIdentity(this.#options.stagingRoot, identity);
      await rm(path, { recursive: true, force: true });
    }
    await assertStagingRootIdentity(this.#options.stagingRoot, identity);
  }
}

async function rejectInvalidStagingInput(
  response: Response,
): Promise<never> {
  await response.body?.cancel().catch(() => undefined);
  throw new NarrationAdapterProblem("narration.request_invalid", false);
}

async function inspectRealStagingRoot(path: string): Promise<StagingRootIdentity> {
  const metadata = await lstat(path, { bigint: true });
  if (metadata.isSymbolicLink() || !metadata.isDirectory()) {
    throw new NarrationAdapterProblem("narration.artifact_invalid", false);
  }
  return { device: metadata.dev, inode: metadata.ino };
}

async function assertStagingRootIdentity(
  path: string,
  expected: StagingRootIdentity,
): Promise<void> {
  const current = await inspectRealStagingRoot(path);
  if (current.device !== expected.device || current.inode !== expected.inode) {
    throw new NarrationAdapterProblem("narration.artifact_invalid", false);
  }
}

async function streamResponseToPrivateFile(
  response: Response,
  path: string,
  maximumBytes: number,
  signal: AbortSignal,
): Promise<void> {
  const handle = await open(path, "wx", 0o600);
  const reader = response.body?.getReader();
  const onAbort = () => {
    void reader?.cancel().catch(() => undefined);
  };
  signal.addEventListener("abort", onAbort, { once: true });
  if (signal.aborted) {
    onAbort();
  }
  let totalBytes = 0;
  try {
    if (reader === undefined) {
      throw new NarrationAdapterProblem("narration.download_empty", true);
    }
    for (;;) {
      throwIfAborted(signal);
      const result = await reader.read();
      throwIfAborted(signal);
      if (result.done) {
        break;
      }
      totalBytes += result.value.byteLength;
      if (totalBytes > maximumBytes) {
        await reader.cancel().catch(() => undefined);
        throw new NarrationAdapterProblem(
          "narration.download_too_large",
          false,
        );
      }
      let offset = 0;
      while (offset < result.value.byteLength) {
        const write = await handle.write(
          result.value,
          offset,
          result.value.byteLength - offset,
          null,
        );
        if (write.bytesWritten <= 0) {
          throw new Error("Unable to write staged narration bytes.");
        }
        offset += write.bytesWritten;
      }
    }
    if (totalBytes === 0) {
      throw new NarrationAdapterProblem("narration.download_empty", true);
    }
  } finally {
    signal.removeEventListener("abort", onAbort);
    reader?.releaseLock();
    await handle.close();
  }
}

async function assertPrivateDecodedFile(
  path: string,
  expectedBytes: number,
): Promise<void> {
  const metadata = await lstat(path);
  if (
    metadata.isSymbolicLink() ||
    !metadata.isFile() ||
    metadata.nlink !== 1 ||
    metadata.size !== expectedBytes ||
    expectedBytes <= 0 ||
    expectedBytes > maximumNarrationTransportAudioBytes ||
    (metadata.mode & 0o077) !== 0
  ) {
    throw new NarrationAdapterProblem("narration.artifact_invalid", false);
  }
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new NarrationAdapterProblem("narration.request_cancelled", true);
  }
}
