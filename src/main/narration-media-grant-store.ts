import { createHash, randomUUID } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import type { BigIntStats } from "node:fs";
import { lstat, open } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";

import { maximumNarrationTransportAudioBytes } from "../narration/narration-adapter";

export const narrationMediaScheme = "static-comic-media";
// Renderer/window/app cleanup is authoritative. This day-long timeout is only
// a crash/leak backstop and must not interrupt a long narration or later seek.
const grantTtlMilliseconds = 24 * 60 * 60 * 1_000;
const readChunkBytes = 64 * 1024;

interface NarrationMediaGrantInput {
  projectIdentity: {
    packagePath: string;
    device: string;
    inode: string;
  };
  relativePath: string;
  sha256: string;
  mediaType: "audio/mpeg" | "audio/wav" | "audio/flac";
}

export interface NarrationPlaybackHandle {
  playbackUrl: string;
  mediaType: "audio/mpeg" | "audio/wav" | "audio/flac";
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

interface NarrationMediaGrant {
  path: string;
  mediaType: NarrationPlaybackHandle["mediaType"];
  snapshot: FileSnapshot;
  timeout: ReturnType<typeof setTimeout>;
}

/** Main-only capability store. Renderer sees an opaque token, never a path. */
export class NarrationMediaGrantStore {
  readonly #grants = new Map<string, NarrationMediaGrant>();

  async grant(input: NarrationMediaGrantInput): Promise<NarrationPlaybackHandle> {
    assertNarrationRelativePath(input.relativePath);
    if (!/^[a-f0-9]{64}$/u.test(input.sha256)) {
      throw new Error("Invalid narration checksum.");
    }
    await assertProjectIdentity(input.projectIdentity);
    await assertRealNarrationParents(input.projectIdentity.packagePath);
    const path = join(
      input.projectIdentity.packagePath,
      ...input.relativePath.split("/"),
    );
    const verified = await openAndVerify(path, input.sha256);
    await assertProjectIdentity(input.projectIdentity);
    await assertRealNarrationParents(input.projectIdentity.packagePath);
    const token = randomUUID().replaceAll("-", "");
    const playbackUrl = `${narrationMediaScheme}://audio/${token}`;
    const timeout = setTimeout(() => this.release(playbackUrl), grantTtlMilliseconds);
    timeout.unref?.();
    this.#grants.set(token, {
      path,
      mediaType: input.mediaType,
      snapshot: verified,
      timeout,
    });
    return {
      playbackUrl,
      mediaType: input.mediaType,
      byteLength: Number(verified.size),
    };
  }

  release(playbackUrl: string): void {
    const token = tokenFromPlaybackUrl(playbackUrl);
    if (token === null) {
      return;
    }
    const grant = this.#grants.get(token);
    if (grant === undefined) {
      return;
    }
    this.#grants.delete(token);
    clearTimeout(grant.timeout);
  }

  revokeAll(): void {
    for (const grant of this.#grants.values()) {
      clearTimeout(grant.timeout);
    }
    this.#grants.clear();
  }

  async handle(request: Request): Promise<Response> {
    const token = tokenFromPlaybackUrl(request.url);
    const grant = token === null ? undefined : this.#grants.get(token);
    if (grant === undefined) {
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
    let handle: FileHandle;
    try {
      handle = await open(
        grant.path,
        fsConstants.O_RDONLY |
          fsConstants.O_NOFOLLOW |
          fsConstants.O_NONBLOCK,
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
    } catch {
      this.release(request.url);
      return new Response(null, {
        status: 410,
        headers: narrationMediaCorsHeaders(),
      });
    }

    const range = parseRange(
      request.headers.get("range"),
      Number(grant.snapshot.size),
    );
    if (range === null) {
      await handle.close();
      return new Response(null, {
        status: 416,
        headers: narrationMediaCorsHeaders({
          "accept-ranges": "bytes",
          "content-range": `bytes */${grant.snapshot.size.toString()}`,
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
        `bytes ${range.start}-${range.end}/${grant.snapshot.size.toString()}`,
      );
    }
    if (request.method === "HEAD") {
      await handle.close();
      return new Response(null, { status: range.partial ? 206 : 200, headers });
    }
    const stream = handle.createReadStream({
      autoClose: true,
      start: range.start,
      end: range.end,
    });
    return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, {
      status: range.partial ? 206 : 200,
      headers,
    });
  }
}

function narrationMediaCorsHeaders(
  additions: HeadersInit = {},
): Headers {
  return new Headers({
    "access-control-allow-headers": "Range",
    "access-control-allow-methods": "GET, HEAD, OPTIONS",
    "access-control-allow-origin": "*",
    "access-control-expose-headers":
      "Accept-Ranges, Content-Length, Content-Range",
    ...Object.fromEntries(new Headers(additions)),
  });
}

async function openAndVerify(path: string, expectedSha256: string) {
  const handle = await open(
    path,
    fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK,
  );
  try {
    const before = await handle.stat({ bigint: true });
    if (
      !before.isFile() ||
      before.nlink !== 1n ||
      before.size <= 0n ||
      before.size > BigInt(maximumNarrationTransportAudioBytes)
    ) {
      throw new Error("Narration artifact is not a supported regular file.");
    }
    const hash = createHash("sha256");
    const chunk = Buffer.allocUnsafe(readChunkBytes);
    let offset = 0;
    while (offset < Number(before.size)) {
      const read = await handle.read(
        chunk,
        0,
        Math.min(chunk.byteLength, Number(before.size) - offset),
        offset,
      );
      if (read.bytesRead <= 0) {
        throw new Error("Narration artifact changed while it was verified.");
      }
      hash.update(chunk.subarray(0, read.bytesRead));
      offset += read.bytesRead;
    }
    const after = await handle.stat({ bigint: true });
    if (
      !matchesSnapshot(after, snapshot(before)) ||
      hash.digest("hex") !== expectedSha256
    ) {
      throw new Error("Narration artifact checksum does not match.");
    }
    const currentPath = await lstat(path, { bigint: true });
    if (currentPath.isSymbolicLink() || !matchesSnapshot(currentPath, snapshot(before))) {
      throw new Error("Narration artifact path changed.");
    }
    return snapshot(before);
  } finally {
    await handle.close();
  }
}

async function assertProjectIdentity(identity: NarrationMediaGrantInput["projectIdentity"]) {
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

async function assertRealNarrationParents(packagePath: string): Promise<void> {
  for (const path of [join(packagePath, "sources"), join(packagePath, "sources/narration")]) {
    const metadata = await lstat(path);
    if (metadata.isSymbolicLink() || !metadata.isDirectory()) {
      throw new Error("Narration storage path is not a real directory.");
    }
  }
}

function assertNarrationRelativePath(value: string): void {
  if (
    !/^sources\/narration\/narration_generation_[A-Za-z0-9_-]{1,160}\.audio\.(?:mp3|wav|flac)$/u.test(
      value,
    )
  ) {
    throw new Error("Invalid narration artifact path.");
  }
}

function tokenFromPlaybackUrl(value: string): string | null {
  try {
    const url = new URL(value);
    if (
      url.protocol !== `${narrationMediaScheme}:` ||
      url.hostname !== "audio" ||
      !/^\/[a-f0-9]{32}$/u.test(url.pathname) ||
      url.search.length > 0 ||
      url.hash.length > 0 ||
      url.username.length > 0 ||
      url.password.length > 0
    ) {
      return null;
    }
    return url.pathname.slice(1);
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

function matchesSnapshot(metadata: BigIntStats, expected: FileSnapshot): boolean {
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
