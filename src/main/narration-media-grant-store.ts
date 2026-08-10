import { createHash, randomUUID } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import type { BigIntStats } from "node:fs";
import { lstat, open, unlink } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";

import { inspectCandidateImage } from "../images/candidate-image-file";
import {
  createCandidateImagePreview,
  type CandidateImagePreviewEncoder,
} from "./candidate-image-preview-encoder";
import { maximumNarrationTransportAudioBytes } from "../narration/narration-adapter";
import { readBoundedRegularFileBytesWithIdentity } from "../node/bounded-regular-file";
import {
  CANDIDATE_IMAGE_CONTRACT_LIMITS,
  candidateImageExtension,
  type CandidateImageMediaType,
} from "../shared/candidate-image-contract";

export const narrationMediaScheme = "static-comic-media";
// Renderer/window/app cleanup is authoritative. This day-long timeout is only
// a crash/leak backstop and must not interrupt a long narration or later seek.
const grantTtlMilliseconds = 24 * 60 * 60 * 1_000;
const readChunkBytes = 64 * 1024;
const maximumBgmPlaybackBytes = 512 * 1024 * 1024;
const defaultMaximumImageGrantCount = 64;
const defaultMaximumImageGrantBytes = 1024 * 1024 * 1024;
const defaultMaximumAudioGrantCount = 8;
const defaultMaximumAudioGrantBytes = 1024 * 1024 * 1024;
const maximumVideoArtifactBytes = 64 * 1024 * 1024 * 1024;
const defaultMaximumVideoGrantCount = 2;
const defaultMaximumVideoGrantBytes = 2 * maximumVideoArtifactBytes;

export interface NarrationMediaGrantStoreOptions {
  candidateImagePreviewEncoder?: CandidateImagePreviewEncoder;
  maximumAudioGrantCount?: number;
  maximumAudioGrantBytes?: number;
  maximumImageGrantCount?: number;
  maximumImageGrantBytes?: number;
  maximumVideoGrantCount?: number;
  maximumVideoGrantBytes?: number;
}

interface ProjectMediaIdentity {
  packagePath: string;
  device: string;
  inode: string;
}

interface NarrationMediaGrantInput {
  projectIdentity: ProjectMediaIdentity;
  relativePath: string;
  sha256: string;
  mediaType: "audio/mpeg" | "audio/wav" | "audio/flac";
}

export interface CandidateImageMediaGrantInput {
  projectIdentity: ProjectMediaIdentity;
  episodeId: string;
  shotId: string;
  candidateId: string;
  relativePath: string;
  sha256: string;
  mediaType: CandidateImageMediaType;
  bytes: number;
}

export interface CandidateImageMediaHandle {
  mediaUrl: string;
  mediaType: CandidateImageMediaGrantInput["mediaType"];
  byteLength: number;
}

export interface NarrationPlaybackHandle {
  playbackUrl: string;
  mediaType: "audio/mpeg" | "audio/wav" | "audio/flac";
  byteLength: number;
}

export interface RenderVideoMediaGrantInput {
  projectIdentity: ProjectMediaIdentity;
  episodeId: string;
  kind: "preview" | "final";
  relativePath: string;
  sha256: string;
  bytes: number;
}

export interface RenderVideoMediaHandle {
  mediaUrl: string;
  mediaType: "video/mp4";
  byteLength: number;
}

interface FileSnapshot {
  device: bigint;
  inode: bigint;
  size: bigint;
  links: bigint;
  changedAtNanoseconds: bigint;
  modifiedAtNanoseconds: bigint;
}

interface DirectoryIdentity {
  relativePath: string;
  device: bigint;
  inode: bigint;
}

interface NarrationMediaGrant {
  kind: "audio" | "image" | "video";
  path: string;
  projectIdentity: ProjectMediaIdentity;
  relativePath: string;
  parentIdentities: readonly DirectoryIdentity[];
  mediaType:
    | NarrationPlaybackHandle["mediaType"]
    | CandidateImageMediaHandle["mediaType"]
    | RenderVideoMediaHandle["mediaType"];
  snapshot: FileSnapshot;
  content:
    | { kind: "anonymous_file"; handle: FileHandle }
    | { kind: "buffer"; bytes: Buffer };
  contentByteLength: number;
  reservedAudioBytes: number;
  reservedImageBytes: number;
  reservedVideoBytes: number;
  activeStreams: Set<Readable>;
  timeout: ReturnType<typeof setTimeout>;
}

/** Main-only capability store. Renderer sees an opaque token, never a path. */
export class NarrationMediaGrantStore {
  readonly #grants = new Map<string, NarrationMediaGrant>();
  readonly #maximumImageGrantCount: number;
  readonly #maximumImageGrantBytes: number;
  readonly #maximumAudioGrantCount: number;
  readonly #maximumAudioGrantBytes: number;
  readonly #maximumVideoGrantCount: number;
  readonly #maximumVideoGrantBytes: number;
  readonly #candidateImagePreviewEncoder:
    CandidateImagePreviewEncoder | undefined;
  #activeImageGrantCount = 0;
  #activeImageGrantBytes = 0;
  #activeAudioGrantCount = 0;
  #activeAudioGrantBytes = 0;
  #activeVideoGrantCount = 0;
  #activeVideoGrantBytes = 0;

  constructor(options: Readonly<NarrationMediaGrantStoreOptions> = {}) {
    this.#candidateImagePreviewEncoder = options.candidateImagePreviewEncoder;
    this.#maximumAudioGrantCount = positiveSafeIntegerOrDefault(
      options.maximumAudioGrantCount,
      defaultMaximumAudioGrantCount,
    );
    this.#maximumAudioGrantBytes = positiveSafeIntegerOrDefault(
      options.maximumAudioGrantBytes,
      defaultMaximumAudioGrantBytes,
    );
    this.#maximumImageGrantCount = positiveSafeIntegerOrDefault(
      options.maximumImageGrantCount,
      defaultMaximumImageGrantCount,
    );
    this.#maximumImageGrantBytes = positiveSafeIntegerOrDefault(
      options.maximumImageGrantBytes,
      defaultMaximumImageGrantBytes,
    );
    this.#maximumVideoGrantCount = positiveSafeIntegerOrDefault(
      options.maximumVideoGrantCount,
      defaultMaximumVideoGrantCount,
    );
    this.#maximumVideoGrantBytes = positiveSafeIntegerOrDefault(
      options.maximumVideoGrantBytes,
      defaultMaximumVideoGrantBytes,
    );
  }

  async grant(
    input: NarrationMediaGrantInput,
  ): Promise<NarrationPlaybackHandle> {
    if (!/^[a-f0-9]{64}$/u.test(input.sha256)) {
      throw new Error("Invalid audio checksum.");
    }
    const maximumBytes = assertProjectAudioReference(input);
    await assertProjectIdentity(input.projectIdentity);
    const parentIdentities = await captureRealMediaParents(
      input.projectIdentity.packagePath,
      input.relativePath,
    );
    const path = join(
      input.projectIdentity.packagePath,
      ...input.relativePath.split("/"),
    );
    let source: OpenAudioSource | undefined;
    let verified: Awaited<ReturnType<typeof openAndVerify>> | undefined;
    let reservedBytes = 0;
    let reservationHeld = false;
    let committed = false;
    try {
      source = await openSupportedAudioSource(path, maximumBytes);
      reservedBytes = Number(source.snapshot.size);
      this.#reserveAudioGrant(reservedBytes);
      reservationHeld = true;
      verified = await openAndVerify(path, source, input.sha256);
      await assertProjectIdentity(input.projectIdentity);
      await assertRealMediaParentsMatch(
        input.projectIdentity.packagePath,
        input.relativePath,
        parentIdentities,
      );
      const token = randomUUID().replaceAll("-", "");
      const playbackUrl = `${narrationMediaScheme}://audio/${token}`;
      const timeout = setTimeout(
        () => this.release(playbackUrl),
        grantTtlMilliseconds,
      );
      timeout.unref?.();
      this.#grants.set(token, {
        kind: "audio",
        path,
        projectIdentity: { ...input.projectIdentity },
        relativePath: input.relativePath,
        parentIdentities,
        mediaType: input.mediaType,
        snapshot: verified.snapshot,
        content: verified.content,
        contentByteLength: Number(verified.snapshot.size),
        reservedAudioBytes: reservedBytes,
        reservedImageBytes: 0,
        reservedVideoBytes: 0,
        activeStreams: new Set(),
        timeout,
      });
      committed = true;
      return {
        playbackUrl,
        mediaType: input.mediaType,
        byteLength: Number(verified.snapshot.size),
      };
    } catch (error) {
      await verified?.content.handle.close().catch(() => undefined);
      throw error;
    } finally {
      await source?.handle.close().catch(() => undefined);
      if (reservationHeld && !committed) {
        this.#releaseAudioReservation(reservedBytes);
      }
    }
  }

  async grantCandidateImage(
    input: Readonly<CandidateImageMediaGrantInput>,
  ): Promise<CandidateImageMediaHandle> {
    assertCandidateImageReference(input);
    this.#reserveImageGrant(input.bytes);
    let reservedImageBytes = input.bytes;
    let committed = false;
    try {
      await assertProjectIdentity(input.projectIdentity);
      const parentIdentities = await captureRealMediaParents(
        input.projectIdentity.packagePath,
        input.relativePath,
      );
      const path = join(
        input.projectIdentity.packagePath,
        ...input.relativePath.split("/"),
      );
      const verified = await openAndVerifyCandidateImage(path, input);
      const preview = await createCandidateImagePreview({
        source: {
          bytes: verified.bytes,
          mediaType: verified.mediaType,
          width: verified.width,
          height: verified.height,
        },
        encoder: this.#candidateImagePreviewEncoder,
      });
      await assertProjectIdentity(input.projectIdentity);
      await assertRealMediaParentsMatch(
        input.projectIdentity.packagePath,
        input.relativePath,
        parentIdentities,
      );
      this.#replaceImageGrantReservation(
        reservedImageBytes,
        preview.bytes.byteLength,
      );
      reservedImageBytes = preview.bytes.byteLength;
      const token = randomUUID().replaceAll("-", "");
      const mediaUrl = `${narrationMediaScheme}://image/${token}`;
      const timeout = setTimeout(
        () => this.release(mediaUrl),
        grantTtlMilliseconds,
      );
      timeout.unref?.();
      this.#grants.set(token, {
        kind: "image",
        path,
        projectIdentity: { ...input.projectIdentity },
        relativePath: input.relativePath,
        parentIdentities,
        mediaType: preview.mediaType,
        snapshot: verified.snapshot,
        content: { kind: "buffer", bytes: preview.bytes },
        contentByteLength: preview.bytes.byteLength,
        reservedAudioBytes: 0,
        reservedImageBytes,
        reservedVideoBytes: 0,
        activeStreams: new Set(),
        timeout,
      });
      committed = true;
      return {
        mediaUrl,
        mediaType: preview.mediaType,
        byteLength: preview.bytes.byteLength,
      };
    } catch (error) {
      throw error;
    } finally {
      if (!committed) this.#releaseImageReservation(reservedImageBytes);
    }
  }

  async grantVideo(
    input: Readonly<RenderVideoMediaGrantInput>,
  ): Promise<RenderVideoMediaHandle> {
    assertRenderVideoReference(input);
    await assertProjectIdentity(input.projectIdentity);
    const parentIdentities = await captureRealMediaParents(
      input.projectIdentity.packagePath,
      input.relativePath,
    );
    const path = join(
      input.projectIdentity.packagePath,
      ...input.relativePath.split("/"),
    );
    let source: OpenVideoSource | undefined;
    let verified: Awaited<ReturnType<typeof openAndVerifyVideo>> | undefined;
    let reservationHeld = false;
    let committed = false;
    try {
      source = await openSupportedVideoSource(path, input.bytes);
      this.#reserveVideoGrant(input.bytes);
      reservationHeld = true;
      verified = await openAndVerifyVideo(path, source, input.sha256);
      await assertProjectIdentity(input.projectIdentity);
      await assertRealMediaParentsMatch(
        input.projectIdentity.packagePath,
        input.relativePath,
        parentIdentities,
      );
      const token = randomUUID().replaceAll("-", "");
      const mediaUrl = `${narrationMediaScheme}://video/${token}`;
      const timeout = setTimeout(
        () => this.release(mediaUrl),
        grantTtlMilliseconds,
      );
      timeout.unref?.();
      this.#grants.set(token, {
        kind: "video",
        path,
        projectIdentity: { ...input.projectIdentity },
        relativePath: input.relativePath,
        parentIdentities,
        mediaType: "video/mp4",
        snapshot: verified.snapshot,
        content: verified.content,
        contentByteLength: Number(verified.snapshot.size),
        reservedAudioBytes: 0,
        reservedImageBytes: 0,
        reservedVideoBytes: input.bytes,
        activeStreams: new Set(),
        timeout,
      });
      committed = true;
      return {
        mediaUrl,
        mediaType: "video/mp4",
        byteLength: Number(verified.snapshot.size),
      };
    } catch (error) {
      await verified?.content.handle.close().catch(() => undefined);
      throw error;
    } finally {
      await source?.handle.close().catch(() => undefined);
      if (reservationHeld && !committed) {
        this.#releaseVideoReservation(input.bytes);
      }
    }
  }

  release(playbackUrl: string): void {
    const address = addressFromMediaUrl(playbackUrl);
    if (address === null) {
      return;
    }
    const grant = this.#grants.get(address.token);
    if (grant === undefined || grant.kind !== address.kind) {
      return;
    }
    this.#grants.delete(address.token);
    this.#stopGrant(grant);
  }

  revokeAll(): void {
    for (const grant of this.#grants.values()) {
      this.#stopGrant(grant);
    }
    this.#grants.clear();
  }

  async handle(request: Request): Promise<Response> {
    const address = addressFromMediaUrl(request.url);
    const grant =
      address === null ? undefined : this.#grants.get(address.token);
    if (grant === undefined || grant.kind !== address?.kind) {
      return new Response(null, {
        status: 404,
        headers: narrationMediaCorsHeaders(),
      });
    }
    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: narrationMediaCorsHeaders(),
      });
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response(null, {
        status: 405,
        headers: narrationMediaCorsHeaders(),
      });
    }
    let handle: FileHandle | undefined;
    try {
      await assertProjectIdentity(grant.projectIdentity);
      await assertRealMediaParentsMatch(
        grant.projectIdentity.packagePath,
        grant.relativePath,
        grant.parentIdentities,
      );
      handle = await open(
        grant.path,
        fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK,
      );
      const metadata = await handle.stat({ bigint: true });
      if (!metadata.isFile() || !matchesSnapshot(metadata, grant.snapshot)) {
        await handle.close();
        this.release(request.url);
        return new Response(null, {
          status: 410,
          headers: narrationMediaCorsHeaders(),
        });
      }
      await assertProjectIdentity(grant.projectIdentity);
      await assertRealMediaParentsMatch(
        grant.projectIdentity.packagePath,
        grant.relativePath,
        grant.parentIdentities,
      );
      if (address === null || this.#grants.get(address.token) !== grant) {
        await handle.close();
        return new Response(null, {
          status: 410,
          headers: narrationMediaCorsHeaders(),
        });
      }
    } catch {
      await handle?.close().catch(() => undefined);
      this.release(request.url);
      return new Response(null, {
        status: 410,
        headers: narrationMediaCorsHeaders(),
      });
    }
    if (handle === undefined) {
      this.release(request.url);
      return new Response(null, {
        status: 410,
        headers: narrationMediaCorsHeaders(),
      });
    }
    await handle.close();
    handle = undefined;

    const range = parseRange(
      request.headers.get("range"),
      grant.contentByteLength,
    );
    if (range === null) {
      return new Response(null, {
        status: 416,
        headers: narrationMediaCorsHeaders({
          "accept-ranges": "bytes",
          "content-range": `bytes */${grant.contentByteLength}`,
        }),
      });
    }
    const length = range.end - range.start + 1;
    const headers = narrationMediaCorsHeaders({
      "accept-ranges": "bytes",
      "cache-control": "no-store",
      "content-length": String(length),
      "content-type": grant.mediaType,
    });
    if (range.partial) {
      headers.set(
        "content-range",
        `bytes ${range.start}-${range.end}/${grant.contentByteLength}`,
      );
    }
    if (request.method === "HEAD") {
      return new Response(null, { status: range.partial ? 206 : 200, headers });
    }
    if (grant.content.kind === "buffer") {
      return new Response(
        Uint8Array.from(
          grant.content.bytes.subarray(range.start, range.end + 1),
        ),
        {
          status: range.partial ? 206 : 200,
          headers,
        },
      );
    }
    const stream = createImmutableFileRangeStream(
      grant.content.handle,
      range.start,
      range.end,
    );
    grant.activeStreams.add(stream);
    stream.once("close", () => grant.activeStreams.delete(stream));
    return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, {
      status: range.partial ? 206 : 200,
      headers,
    });
  }

  #stopGrant(grant: NarrationMediaGrant): void {
    clearTimeout(grant.timeout);
    for (const stream of grant.activeStreams) {
      stream.destroy();
    }
    grant.activeStreams.clear();
    if (grant.content.kind === "anonymous_file") {
      void grant.content.handle.close().catch(() => undefined);
    }
    if (grant.kind === "image") {
      this.#releaseImageReservation(grant.reservedImageBytes);
    } else if (grant.kind === "video") {
      this.#releaseVideoReservation(grant.reservedVideoBytes);
    } else {
      this.#releaseAudioReservation(grant.reservedAudioBytes);
    }
  }

  #reserveAudioGrant(byteLength: number): void {
    if (
      this.#activeAudioGrantCount >= this.#maximumAudioGrantCount ||
      this.#activeAudioGrantBytes + byteLength > this.#maximumAudioGrantBytes
    ) {
      throw new Error("Audio grant budget exceeded.");
    }
    this.#activeAudioGrantCount += 1;
    this.#activeAudioGrantBytes += byteLength;
  }

  #releaseAudioReservation(byteLength: number): void {
    this.#activeAudioGrantCount = Math.max(0, this.#activeAudioGrantCount - 1);
    this.#activeAudioGrantBytes = Math.max(
      0,
      this.#activeAudioGrantBytes - byteLength,
    );
  }

  #reserveImageGrant(byteLength: number): void {
    if (
      this.#activeImageGrantCount >= this.#maximumImageGrantCount ||
      this.#activeImageGrantBytes + byteLength > this.#maximumImageGrantBytes
    ) {
      throw new Error("Candidate Image grant budget exceeded.");
    }
    this.#activeImageGrantCount += 1;
    this.#activeImageGrantBytes += byteLength;
  }

  #releaseImageReservation(byteLength: number): void {
    this.#activeImageGrantCount = Math.max(0, this.#activeImageGrantCount - 1);
    this.#activeImageGrantBytes = Math.max(
      0,
      this.#activeImageGrantBytes - byteLength,
    );
  }

  #replaceImageGrantReservation(
    currentByteLength: number,
    nextByteLength: number,
  ): void {
    if (currentByteLength === nextByteLength) return;
    this.#releaseImageReservation(currentByteLength);
    try {
      this.#reserveImageGrant(nextByteLength);
    } catch (error) {
      this.#reserveImageGrant(currentByteLength);
      throw error;
    }
  }

  #reserveVideoGrant(byteLength: number): void {
    if (
      this.#activeVideoGrantCount >= this.#maximumVideoGrantCount ||
      this.#activeVideoGrantBytes + byteLength > this.#maximumVideoGrantBytes
    ) {
      throw new Error("Video grant budget exceeded.");
    }
    this.#activeVideoGrantCount += 1;
    this.#activeVideoGrantBytes += byteLength;
  }

  #releaseVideoReservation(byteLength: number): void {
    this.#activeVideoGrantCount = Math.max(0, this.#activeVideoGrantCount - 1);
    this.#activeVideoGrantBytes = Math.max(
      0,
      this.#activeVideoGrantBytes - byteLength,
    );
  }
}

function narrationMediaCorsHeaders(additions: HeadersInit = {}): Headers {
  return new Headers({
    "access-control-allow-headers": "Range",
    "access-control-allow-methods": "GET, HEAD, OPTIONS",
    "access-control-allow-origin": "*",
    "access-control-expose-headers":
      "Accept-Ranges, Content-Length, Content-Range",
    ...Object.fromEntries(new Headers(additions)),
  });
}

interface OpenAudioSource {
  handle: FileHandle;
  snapshot: FileSnapshot;
}

interface OpenVideoSource {
  handle: FileHandle;
  snapshot: FileSnapshot;
}

async function openSupportedAudioSource(
  path: string,
  maximumBytes: number,
): Promise<OpenAudioSource> {
  const handle = await open(
    path,
    fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK,
  );
  try {
    const metadata = await handle.stat({ bigint: true });
    if (
      !metadata.isFile() ||
      metadata.nlink !== 1n ||
      metadata.size <= 0n ||
      metadata.size > BigInt(maximumBytes)
    ) {
      throw new Error("Audio artifact is not a supported regular file.");
    }
    return { handle, snapshot: snapshot(metadata) };
  } catch (error) {
    await handle.close().catch(() => undefined);
    throw error;
  }
}

async function openSupportedVideoSource(
  path: string,
  expectedBytes: number,
): Promise<OpenVideoSource> {
  const handle = await open(
    path,
    fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK,
  );
  try {
    const metadata = await handle.stat({ bigint: true });
    if (
      !metadata.isFile() ||
      metadata.nlink !== 1n ||
      metadata.size !== BigInt(expectedBytes) ||
      metadata.size <= 0n ||
      metadata.size > BigInt(maximumVideoArtifactBytes)
    ) {
      throw new Error("Video artifact is not a supported regular file.");
    }
    return { handle, snapshot: snapshot(metadata) };
  } catch (error) {
    await handle.close().catch(() => undefined);
    throw error;
  }
}

async function openAndVerify(
  path: string,
  source: OpenAudioSource,
  expectedSha256: string,
): Promise<{
  snapshot: FileSnapshot;
  content: { kind: "anonymous_file"; handle: FileHandle };
}> {
  let immutableHandle: FileHandle | undefined;
  try {
    const hash = createHash("sha256");
    immutableHandle = await createAnonymousMediaSnapshot();
    const chunk = Buffer.allocUnsafe(readChunkBytes);
    let offset = 0;
    while (offset < Number(source.snapshot.size)) {
      const read = await source.handle.read(
        chunk,
        0,
        Math.min(chunk.byteLength, Number(source.snapshot.size) - offset),
        offset,
      );
      if (read.bytesRead <= 0) {
        throw new Error("Narration artifact changed while it was verified.");
      }
      hash.update(chunk.subarray(0, read.bytesRead));
      await writeAllAt(
        immutableHandle,
        chunk.subarray(0, read.bytesRead),
        offset,
      );
      offset += read.bytesRead;
    }
    const after = await source.handle.stat({ bigint: true });
    if (
      !matchesSnapshot(after, source.snapshot) ||
      hash.digest("hex") !== expectedSha256
    ) {
      throw new Error("Narration artifact checksum does not match.");
    }
    const currentPath = await lstat(path, { bigint: true });
    if (
      currentPath.isSymbolicLink() ||
      !matchesSnapshot(currentPath, source.snapshot)
    ) {
      throw new Error("Narration artifact path changed.");
    }
    await immutableHandle.sync();
    return {
      snapshot: source.snapshot,
      content: { kind: "anonymous_file", handle: immutableHandle },
    };
  } catch (error) {
    await immutableHandle?.close().catch(() => undefined);
    throw error;
  }
}

async function openAndVerifyVideo(
  path: string,
  source: OpenVideoSource,
  expectedSha256: string,
): Promise<{
  snapshot: FileSnapshot;
  content: { kind: "anonymous_file"; handle: FileHandle };
}> {
  let immutableHandle: FileHandle | undefined;
  try {
    const hash = createHash("sha256");
    const signature = Buffer.alloc(16);
    let signatureBytes = 0;
    immutableHandle = await createAnonymousMediaSnapshot();
    const chunk = Buffer.allocUnsafe(readChunkBytes);
    let offset = 0;
    while (offset < Number(source.snapshot.size)) {
      const read = await source.handle.read(
        chunk,
        0,
        Math.min(chunk.byteLength, Number(source.snapshot.size) - offset),
        offset,
      );
      if (read.bytesRead <= 0) {
        throw new Error("Video artifact changed while it was verified.");
      }
      if (signatureBytes < signature.byteLength) {
        const copied = Math.min(
          signature.byteLength - signatureBytes,
          read.bytesRead,
        );
        chunk.copy(signature, signatureBytes, 0, copied);
        signatureBytes += copied;
      }
      hash.update(chunk.subarray(0, read.bytesRead));
      await writeAllAt(
        immutableHandle,
        chunk.subarray(0, read.bytesRead),
        offset,
      );
      offset += read.bytesRead;
    }
    const after = await source.handle.stat({ bigint: true });
    if (
      !matchesSnapshot(after, source.snapshot) ||
      hash.digest("hex") !== expectedSha256
    ) {
      throw new Error("Video artifact checksum does not match.");
    }
    if (
      !hasVideoMp4Signature(signature, signatureBytes, source.snapshot.size)
    ) {
      throw new Error("Video artifact is not an MP4 file.");
    }
    const currentPath = await lstat(path, { bigint: true });
    if (
      currentPath.isSymbolicLink() ||
      !matchesSnapshot(currentPath, source.snapshot)
    ) {
      throw new Error("Video artifact path changed.");
    }
    await immutableHandle.sync();
    return {
      snapshot: source.snapshot,
      content: { kind: "anonymous_file", handle: immutableHandle },
    };
  } catch (error) {
    await immutableHandle?.close().catch(() => undefined);
    throw error;
  }
}

function hasVideoMp4Signature(
  signature: Buffer,
  signatureBytes: number,
  totalBytes: bigint,
): boolean {
  if (signatureBytes < 16) return false;
  const firstBoxBytes = signature.readUInt32BE(0);
  return (
    firstBoxBytes >= 16 &&
    BigInt(firstBoxBytes) <= totalBytes &&
    signature.subarray(4, 8).equals(Buffer.from("ftyp", "ascii"))
  );
}

async function openAndVerifyCandidateImage(
  path: string,
  input: Readonly<CandidateImageMediaGrantInput>,
): Promise<{
  snapshot: FileSnapshot;
  bytes: Buffer;
  mediaType: CandidateImageMediaType;
  width: number;
  height: number;
}> {
  const read = await readBoundedRegularFileBytesWithIdentity(
    path,
    CANDIDATE_IMAGE_CONTRACT_LIMITS.artifactBytes,
    { requireSingleLink: true },
  );
  const inspected = inspectCandidateImage(read.bytes);
  if (
    read.bytes.byteLength !== input.bytes ||
    createHash("sha256").update(read.bytes).digest("hex") !== input.sha256 ||
    inspected === null ||
    inspected.mediaType !== input.mediaType
  ) {
    throw new Error("Candidate Image artifact does not match its authority.");
  }
  return {
    snapshot: {
      device: read.identity.device,
      inode: read.identity.inode,
      size: read.identity.size,
      links: read.identity.hardLinkCount,
      changedAtNanoseconds: read.identity.changedAtNanoseconds,
      modifiedAtNanoseconds: read.identity.modifiedAtNanoseconds,
    },
    bytes: read.bytes,
    mediaType: inspected.mediaType,
    width: inspected.width,
    height: inspected.height,
  };
}

function positiveSafeIntegerOrDefault(
  value: number | undefined,
  defaultValue: number,
): number {
  if (value === undefined) return defaultValue;
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new TypeError("Media grant budget must be a positive safe integer.");
  }
  return value;
}

async function createAnonymousMediaSnapshot(): Promise<FileHandle> {
  const path = join(
    tmpdir(),
    `static-comic-media-${randomUUID().replaceAll("-", "")}.snapshot`,
  );
  const handle = await open(
    path,
    fsConstants.O_CREAT |
      fsConstants.O_EXCL |
      fsConstants.O_RDWR |
      fsConstants.O_NOFOLLOW,
    0o600,
  );
  try {
    await unlink(path);
    return handle;
  } catch (error) {
    await handle.close().catch(() => undefined);
    await unlink(path).catch(() => undefined);
    throw error;
  }
}

async function writeAllAt(
  handle: FileHandle,
  bytes: Uint8Array,
  position: number,
): Promise<void> {
  let offset = 0;
  while (offset < bytes.byteLength) {
    const write = await handle.write(
      bytes,
      offset,
      bytes.byteLength - offset,
      position + offset,
    );
    if (write.bytesWritten <= 0) {
      throw new Error("Media snapshot could not be written.");
    }
    offset += write.bytesWritten;
  }
}

function createImmutableFileRangeStream(
  handle: FileHandle,
  start: number,
  end: number,
): Readable {
  async function* chunks(): AsyncGenerator<Buffer> {
    let position = start;
    while (position <= end) {
      const buffer = Buffer.allocUnsafe(
        Math.min(readChunkBytes, end - position + 1),
      );
      const read = await handle.read(buffer, 0, buffer.byteLength, position);
      if (read.bytesRead <= 0) {
        throw new Error("Verified media snapshot ended unexpectedly.");
      }
      position += read.bytesRead;
      yield buffer.subarray(0, read.bytesRead);
    }
  }
  return Readable.from(chunks(), { objectMode: false });
}

async function assertProjectIdentity(identity: ProjectMediaIdentity) {
  const metadata = await lstat(identity.packagePath, { bigint: true });
  if (
    metadata.isSymbolicLink() ||
    !metadata.isDirectory() ||
    metadata.dev.toString() !== identity.device ||
    metadata.ino.toString() !== identity.inode
  ) {
    throw new Error("Project identity changed.");
  }
}

async function captureRealMediaParents(
  packagePath: string,
  relativePath: string,
): Promise<readonly DirectoryIdentity[]> {
  const parentSegments = relativePath.split("/").slice(0, -1);
  const identities: DirectoryIdentity[] = [];
  for (let length = 1; length <= parentSegments.length; length += 1) {
    const segments = parentSegments.slice(0, length);
    const path = join(packagePath, ...segments);
    const metadata = await lstat(path, { bigint: true });
    if (metadata.isSymbolicLink() || !metadata.isDirectory()) {
      throw new Error("Media storage path is not a real directory.");
    }
    identities.push({
      relativePath: segments.join("/"),
      device: metadata.dev,
      inode: metadata.ino,
    });
  }
  return identities;
}

async function assertRealMediaParentsMatch(
  packagePath: string,
  relativePath: string,
  expected: readonly DirectoryIdentity[],
): Promise<void> {
  const parentSegments = relativePath.split("/").slice(0, -1);
  if (parentSegments.length !== expected.length) {
    throw new Error("Media storage path identity changed.");
  }
  for (let length = 1; length <= parentSegments.length; length += 1) {
    const segments = parentSegments.slice(0, length);
    const relativeParentPath = segments.join("/");
    const identity = expected[length - 1];
    const metadata = await lstat(join(packagePath, ...segments), {
      bigint: true,
    });
    if (
      identity === undefined ||
      identity.relativePath !== relativeParentPath ||
      metadata.isSymbolicLink() ||
      !metadata.isDirectory() ||
      metadata.dev !== identity.device ||
      metadata.ino !== identity.inode
    ) {
      throw new Error("Media storage path identity changed.");
    }
  }
}

function assertProjectAudioReference(input: NarrationMediaGrantInput): number {
  const voicePreview =
    /^sources\/narration\/voice-preview\.([a-f0-9]{64})\.mp3$/u.exec(
      input.relativePath,
    );
  if (voicePreview !== null && voicePreview[1] === input.sha256) {
    assertMediaTypeMatchesExtension(input.mediaType, "mp3");
    return maximumNarrationTransportAudioBytes;
  }
  const narration =
    /^sources\/narration\/narration_generation_[A-Za-z0-9_-]{1,160}\.audio\.(mp3|wav|flac)$/u.exec(
      input.relativePath,
    );
  if (narration !== null) {
    assertMediaTypeMatchesExtension(input.mediaType, narration[1]);
    return maximumNarrationTransportAudioBytes;
  }
  const bgmTrack =
    /^episodes\/episode_[A-Za-z0-9_-]{1,160}\/bgm\/assets\/artifact_bgm_([a-f0-9]{64})\.(mp3|wav|flac)$/u.exec(
      input.relativePath,
    );
  if (bgmTrack !== null && bgmTrack[1] === input.sha256) {
    assertMediaTypeMatchesExtension(input.mediaType, bgmTrack[2]);
    return maximumBgmPlaybackBytes;
  }
  const bgmRoughMix =
    /^episodes\/episode_[A-Za-z0-9_-]{1,160}\/bgm\/rough-mix\.([a-f0-9]{64})(?:\.recovery-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})?\.wav$/u.exec(
      input.relativePath,
    );
  if (bgmRoughMix !== null && bgmRoughMix[1] === input.sha256) {
    assertMediaTypeMatchesExtension(input.mediaType, "wav");
    return maximumBgmPlaybackBytes;
  }
  throw new Error("Invalid Project audio artifact path.");
}

function assertCandidateImageReference(
  input: Readonly<CandidateImageMediaGrantInput>,
): void {
  if (
    !/^episode_[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(input.episodeId) ||
    input.episodeId.length > 160 ||
    !/^shot_[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(input.shotId) ||
    input.shotId.length > 160 ||
    !/^candidate_[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(input.candidateId) ||
    input.candidateId.length > 192 ||
    input.relativePath.length > 512 ||
    !/^[a-f0-9]{64}$/u.test(input.sha256) ||
    !Number.isSafeInteger(input.bytes) ||
    input.bytes <= 0 ||
    input.bytes > CANDIDATE_IMAGE_CONTRACT_LIMITS.artifactBytes
  ) {
    throw new Error("Invalid Candidate Image authority.");
  }
  const extension = candidateImageExtension(input.mediaType);
  const shotSuffix = input.shotId.slice("shot_".length);
  for (const ordinal of [1, 2, 3, 4] as const) {
    const paddedOrdinal = String(ordinal).padStart(2, "0");
    if (
      input.candidateId === `candidate_${shotSuffix}_${paddedOrdinal}` &&
      input.relativePath ===
        `episodes/${input.episodeId}/images/${input.shotId}/` +
          `candidate_${paddedOrdinal}.${input.sha256}.${extension}`
    ) {
      return;
    }
  }
  throw new Error("Invalid Candidate Image authority.");
}

function assertRenderVideoReference(
  input: Readonly<RenderVideoMediaGrantInput>,
): void {
  if (
    !/^episode_[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(input.episodeId) ||
    input.episodeId.length > 160 ||
    (input.kind !== "preview" && input.kind !== "final") ||
    !/^[a-f0-9]{64}$/u.test(input.sha256) ||
    !Number.isSafeInteger(input.bytes) ||
    input.bytes <= 0 ||
    input.bytes > maximumVideoArtifactBytes ||
    input.relativePath !==
      `episodes/${input.episodeId}/renders/${input.kind}.mp4`
  ) {
    throw new Error("Invalid Episode render authority.");
  }
}

function assertMediaTypeMatchesExtension(
  mediaType: NarrationMediaGrantInput["mediaType"],
  extension: string | undefined,
): void {
  const expected = {
    mp3: "audio/mpeg",
    wav: "audio/wav",
    flac: "audio/flac",
  }[extension ?? ""];
  if (expected !== mediaType) {
    throw new Error("Audio media type does not match its artifact path.");
  }
}

function addressFromMediaUrl(
  value: string,
): { kind: "audio" | "image" | "video"; token: string } | null {
  try {
    const url = new URL(value);
    if (
      url.protocol !== `${narrationMediaScheme}:` ||
      (url.hostname !== "audio" &&
        url.hostname !== "image" &&
        url.hostname !== "video") ||
      !/^\/[a-f0-9]{32}$/u.test(url.pathname) ||
      url.search.length > 0 ||
      url.hash.length > 0 ||
      url.username.length > 0 ||
      url.password.length > 0
    ) {
      return null;
    }
    return {
      kind: url.hostname as "audio" | "image" | "video",
      token: url.pathname.slice(1),
    };
  } catch {
    return null;
  }
}

function snapshot(metadata: BigIntStats): FileSnapshot {
  return {
    device: metadata.dev,
    inode: metadata.ino,
    size: metadata.size,
    links: metadata.nlink,
    changedAtNanoseconds: metadata.ctimeNs,
    modifiedAtNanoseconds: metadata.mtimeNs,
  };
}

function matchesSnapshot(
  metadata: BigIntStats,
  expected: FileSnapshot,
): boolean {
  return (
    metadata.dev === expected.device &&
    metadata.ino === expected.inode &&
    metadata.size === expected.size &&
    metadata.nlink === expected.links &&
    metadata.ctimeNs === expected.changedAtNanoseconds &&
    metadata.mtimeNs === expected.modifiedAtNanoseconds
  );
}

function parseRange(value: string | null, size: number) {
  if (value === null) {
    return { start: 0, end: size - 1, partial: false };
  }
  const match = /^bytes=(\d*)-(\d*)$/u.exec(value);
  if (match === null || (match[1] === "" && match[2] === "")) {
    return null;
  }
  let start: number;
  let end: number;
  if (match[1] === "") {
    const suffix = Number(match[2]);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) {
      return null;
    }
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] === "" ? size - 1 : Number(match[2]);
  }
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    end < start ||
    start >= size
  ) {
    return null;
  }
  return { start, end: Math.min(end, size - 1), partial: true };
}
