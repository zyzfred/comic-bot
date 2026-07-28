import { createHash } from "node:crypto";
import { lstat, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test, vi } from "vitest";

import { NarrationMediaGrantStore } from "../../src/main/narration-media-grant-store";

test("a verified Project audio artifact is exposed as a revocable range-aware opaque URL", async () => {
  const packagePath = await mkdtemp(join(tmpdir(), "static-comic-media-project-"));
  const relativePath = "sources/narration/narration_generation_fixture.audio.mp3";
  const audioPath = join(packagePath, ...relativePath.split("/"));
  await import("node:fs/promises").then(({ mkdir }) =>
    mkdir(join(packagePath, "sources/narration"), { recursive: true }),
  );
  const audioBytes = Uint8Array.from([0x49, 0x44, 0x33, 1, 2, 3, 4, 5]);
  await writeFile(audioPath, audioBytes);
  const root = await lstat(packagePath, { bigint: true });
  const store = new NarrationMediaGrantStore();

  try {
    const handle = await store.grant({
      projectIdentity: {
        packagePath,
        device: root.dev.toString(),
        inode: root.ino.toString(),
      },
      relativePath,
      sha256: createHash("sha256").update(audioBytes).digest("hex"),
      mediaType: "audio/mpeg",
    });

    expect(handle).toEqual({
      playbackUrl: expect.stringMatching(
        /^static-comic-media:\/\/audio\/[a-f0-9]{32}$/u,
      ),
      mediaType: "audio/mpeg",
      byteLength: audioBytes.byteLength,
    });
    expect(handle.playbackUrl).not.toContain(packagePath);

    const partial = await store.handle(
      new Request(handle.playbackUrl, {
        headers: {
          origin: "file://",
          range: "bytes=2-5",
        },
      }),
    );
    expect(partial.status).toBe(206);
    expect(partial.headers.get("access-control-allow-origin")).toBe("*");
    expect(partial.headers.get("content-range")).toBe(
      `bytes 2-5/${audioBytes.byteLength}`,
    );
    await expect(partial.bytes()).resolves.toEqual(audioBytes.subarray(2, 6));

    const head = await store.handle(
      new Request(handle.playbackUrl, {
        method: "HEAD",
        headers: { range: "bytes=0-2" },
      }),
    );
    expect(head.status).toBe(206);
    expect(head.headers.get("content-length")).toBe("3");
    await expect(head.bytes()).resolves.toEqual(new Uint8Array());

    const invalidRange = await store.handle(
      new Request(handle.playbackUrl, {
        headers: { range: "bytes=999-1000" },
      }),
    );
    expect(invalidRange.status).toBe(416);
    expect(invalidRange.headers.get("content-range")).toBe(
      `bytes */${audioBytes.byteLength}`,
    );

    store.release(handle.playbackUrl);
    await expect(store.handle(new Request(handle.playbackUrl))).resolves.toMatchObject({
      status: 404,
    });
  } finally {
    store.revokeAll();
    await rm(packagePath, { recursive: true, force: true });
  }
});

test("media fetch CORS supports opaque packaged and development origins without credentials", async () => {
  const packagePath = await mkdtemp(join(tmpdir(), "static-comic-media-cors-"));
  const relativePath = "sources/narration/narration_generation_cors.audio.mp3";
  const audioPath = join(packagePath, ...relativePath.split("/"));
  await import("node:fs/promises").then(({ mkdir }) =>
    mkdir(join(packagePath, "sources/narration"), { recursive: true }),
  );
  const audioBytes = Uint8Array.from([0x49, 0x44, 0x33, 1]);
  await writeFile(audioPath, audioBytes);
  const root = await lstat(packagePath, { bigint: true });
  const store = new NarrationMediaGrantStore();

  try {
    const handle = await store.grant({
      projectIdentity: {
        packagePath,
        device: root.dev.toString(),
        inode: root.ino.toString(),
      },
      relativePath,
      sha256: createHash("sha256").update(audioBytes).digest("hex"),
      mediaType: "audio/mpeg",
    });
    const packaged = await store.handle(
      new Request(handle.playbackUrl, {
        headers: { origin: "null" },
      }),
    );
    expect(packaged.status).toBe(200);
    expect(packaged.headers.get("access-control-allow-origin")).toBe("*");
    expect(packaged.headers.get("access-control-allow-credentials")).toBeNull();
    await packaged.body?.cancel();

    const development = await store.handle(
      new Request(handle.playbackUrl, {
        headers: { origin: "http://localhost:4317" },
      }),
    );
    expect(development.status).toBe(200);
    expect(development.headers.get("access-control-allow-origin")).toBe("*");
    await development.body?.cancel();

    const preflight = await store.handle(
      new Request(handle.playbackUrl, {
        method: "OPTIONS",
        headers: {
          origin: "null",
          "access-control-request-method": "GET",
          "access-control-request-headers": "range",
        },
      }),
    );
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe("*");
    expect(preflight.headers.get("access-control-allow-headers")).toBe("Range");
  } finally {
    store.revokeAll();
    await rm(packagePath, { recursive: true, force: true });
  }
});

test("an active playback grant still supports seeking after fifteen minutes", async () => {
  const packagePath = await mkdtemp(join(tmpdir(), "static-comic-long-media-"));
  const relativePath = "sources/narration/narration_generation_long.audio.mp3";
  const audioPath = join(packagePath, ...relativePath.split("/"));
  await import("node:fs/promises").then(({ mkdir }) =>
    mkdir(join(packagePath, "sources/narration"), { recursive: true }),
  );
  const audioBytes = Uint8Array.from([0x49, 0x44, 0x33, 1, 2, 3, 4, 5]);
  await writeFile(audioPath, audioBytes);
  const root = await lstat(packagePath, { bigint: true });
  const store = new NarrationMediaGrantStore();

  try {
    vi.useFakeTimers();
    const handle = await store.grant({
      projectIdentity: {
        packagePath,
        device: root.dev.toString(),
        inode: root.ino.toString(),
      },
      relativePath,
      sha256: createHash("sha256").update(audioBytes).digest("hex"),
      mediaType: "audio/mpeg",
    });
    await vi.advanceTimersByTimeAsync(16 * 60 * 1_000);
    const response = await store.handle(
      new Request(handle.playbackUrl, { headers: { range: "bytes=4-" } }),
    );
    expect(response.status).toBe(206);
    await expect(response.bytes()).resolves.toEqual(audioBytes.subarray(4));
  } finally {
    store.revokeAll();
    vi.useRealTimers();
    await rm(packagePath, { recursive: true, force: true });
  }
});
