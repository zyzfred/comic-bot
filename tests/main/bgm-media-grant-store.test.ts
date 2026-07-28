import { createHash } from "node:crypto";
import {
  lstat,
  mkdir,
  mkdtemp,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "vitest";

import { NarrationMediaGrantStore } from "../../src/main/narration-media-grant-store";

test("a verified Project BGM track is exposed only through an opaque range capability", async () => {
  const packagePath = await mkdtemp(join(tmpdir(), "static-comic-bgm-media-"));
  const sha256 = createHash("sha256")
    .update(Uint8Array.from([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4]))
    .digest("hex");
  const relativePath =
    `episodes/episode_fixture_001/bgm/assets/artifact_bgm_${sha256}.wav`;
  const audioBytes = Uint8Array.from([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4]);
  await mkdir(
    join(packagePath, "episodes/episode_fixture_001/bgm/assets"),
    { recursive: true },
  );
  await writeFile(join(packagePath, ...relativePath.split("/")), audioBytes);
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
      sha256,
      mediaType: "audio/wav",
    });

    expect(handle).toEqual({
      playbackUrl: expect.stringMatching(
        /^static-comic-media:\/\/audio\/[a-f0-9]{32}$/u,
      ),
      mediaType: "audio/wav",
      byteLength: audioBytes.byteLength,
    });
    expect(JSON.stringify(handle)).not.toContain(packagePath);
    const response = await store.handle(
      new Request(handle.playbackUrl, { headers: { range: "bytes=4-7" } }),
    );
    expect(response.status).toBe(206);
    await expect(response.bytes()).resolves.toEqual(audioBytes.subarray(4));
  } finally {
    store.revokeAll();
    await rm(packagePath, { recursive: true, force: true });
  }
});

test("a verified Project rough mix is exposed without revealing its content-addressed path", async () => {
  const packagePath = await mkdtemp(join(tmpdir(), "static-comic-rough-media-"));
  const audioBytes = Uint8Array.from([0x52, 0x49, 0x46, 0x46, 9, 8, 7, 6]);
  const sha256 = createHash("sha256").update(audioBytes).digest("hex");
  const relativePath =
    `episodes/episode_fixture_001/bgm/rough-mix.${sha256}.wav`;
  await mkdir(join(packagePath, "episodes/episode_fixture_001/bgm"), {
    recursive: true,
  });
  await writeFile(join(packagePath, ...relativePath.split("/")), audioBytes);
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
      sha256,
      mediaType: "audio/wav",
    });

    expect(handle.playbackUrl).toMatch(
      /^static-comic-media:\/\/audio\/[a-f0-9]{32}$/u,
    );
    expect(JSON.stringify(handle)).not.toMatch(/episodes|rough-mix|\.wav/u);
    const response = await store.handle(new Request(handle.playbackUrl));
    expect(response.status).toBe(200);
    await expect(response.bytes()).resolves.toEqual(audioBytes);
  } finally {
    store.revokeAll();
    await rm(packagePath, { recursive: true, force: true });
  }
});

test("a verified recovery rough mix is exposed through the same opaque capability", async () => {
  const packagePath = await mkdtemp(
    join(tmpdir(), "static-comic-rough-recovery-media-"),
  );
  const audioBytes = Uint8Array.from([0x52, 0x49, 0x46, 0x46, 4, 3, 2, 1]);
  const sha256 = createHash("sha256").update(audioBytes).digest("hex");
  const relativePath =
    `episodes/episode_fixture_001/bgm/rough-mix.${sha256}.` +
    "recovery-00000000-0000-4000-8000-000000000001.wav";
  await mkdir(join(packagePath, "episodes/episode_fixture_001/bgm"), {
    recursive: true,
  });
  await writeFile(join(packagePath, ...relativePath.split("/")), audioBytes);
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
      sha256,
      mediaType: "audio/wav",
    });

    expect(handle.playbackUrl).toMatch(
      /^static-comic-media:\/\/audio\/[a-f0-9]{32}$/u,
    );
    const response = await store.handle(new Request(handle.playbackUrl));
    expect(response.status).toBe(200);
    await expect(response.bytes()).resolves.toEqual(audioBytes);
  } finally {
    store.revokeAll();
    await rm(packagePath, { recursive: true, force: true });
  }
});

test("a BGM capability rejects a path whose content identity does not match the requested checksum", async () => {
  const packagePath = await mkdtemp(join(tmpdir(), "static-comic-bgm-binding-"));
  const audioBytes = Uint8Array.from([0x52, 0x49, 0x46, 0x46, 5, 4, 3, 2]);
  const actualSha256 = createHash("sha256").update(audioBytes).digest("hex");
  const claimedSha256 = "a".repeat(64);
  const relativePath =
    `episodes/episode_fixture_001/bgm/assets/artifact_bgm_${claimedSha256}.wav`;
  await mkdir(
    join(packagePath, "episodes/episode_fixture_001/bgm/assets"),
    { recursive: true },
  );
  await writeFile(join(packagePath, ...relativePath.split("/")), audioBytes);
  const root = await lstat(packagePath, { bigint: true });
  const store = new NarrationMediaGrantStore();

  try {
    await expect(
      store.grant({
        projectIdentity: {
          packagePath,
          device: root.dev.toString(),
          inode: root.ino.toString(),
        },
        relativePath,
        sha256: actualSha256,
        mediaType: "audio/wav",
      }),
    ).rejects.toThrow("Invalid Project audio artifact path");
  } finally {
    store.revokeAll();
    await rm(packagePath, { recursive: true, force: true });
  }
});

test("releasing a BGM capability stops an already-open response stream", async () => {
  const packagePath = await mkdtemp(join(tmpdir(), "static-comic-bgm-revoke-"));
  const audioBytes = Buffer.alloc(4 * 1024 * 1024, 0x5a);
  const sha256 = createHash("sha256").update(audioBytes).digest("hex");
  const relativePath =
    `episodes/episode_fixture_001/bgm/assets/artifact_bgm_${sha256}.wav`;
  await mkdir(
    join(packagePath, "episodes/episode_fixture_001/bgm/assets"),
    { recursive: true },
  );
  await writeFile(join(packagePath, ...relativePath.split("/")), audioBytes);
  const root = await lstat(packagePath, { bigint: true });
  const store = new NarrationMediaGrantStore();

  try {
    const grant = await store.grant({
      projectIdentity: {
        packagePath,
        device: root.dev.toString(),
        inode: root.ino.toString(),
      },
      relativePath,
      sha256,
      mediaType: "audio/wav",
    });
    const response = await store.handle(new Request(grant.playbackUrl));
    const reader = response.body!.getReader();
    const first = await reader.read();
    expect(first.done).toBe(false);
    let deliveredBytes = first.value?.byteLength ?? 0;

    store.release(grant.playbackUrl);
    try {
      for (;;) {
        const next = await reader.read();
        if (next.done) {
          break;
        }
        deliveredBytes += next.value.byteLength;
      }
    } catch {
      // Destroying the Main-owned stream may surface as an aborted web read.
    }

    expect(deliveredBytes).toBeLessThan(audioBytes.byteLength);
  } finally {
    store.revokeAll();
    await rm(packagePath, { recursive: true, force: true });
  }
});

test("revoking all BGM capabilities stops every already-open response stream", async () => {
  const packagePath = await mkdtemp(
    join(tmpdir(), "static-comic-bgm-revoke-all-"),
  );
  const audioBytes = Buffer.alloc(4 * 1024 * 1024, 0x5b);
  const sha256 = createHash("sha256").update(audioBytes).digest("hex");
  const relativePath =
    `episodes/episode_fixture_001/bgm/assets/artifact_bgm_${sha256}.wav`;
  await mkdir(
    join(packagePath, "episodes/episode_fixture_001/bgm/assets"),
    { recursive: true },
  );
  await writeFile(join(packagePath, ...relativePath.split("/")), audioBytes);
  const root = await lstat(packagePath, { bigint: true });
  const store = new NarrationMediaGrantStore();

  try {
    const grant = await store.grant({
      projectIdentity: {
        packagePath,
        device: root.dev.toString(),
        inode: root.ino.toString(),
      },
      relativePath,
      sha256,
      mediaType: "audio/wav",
    });
    const response = await store.handle(new Request(grant.playbackUrl));
    const reader = response.body!.getReader();
    const first = await reader.read();
    expect(first.done).toBe(false);
    let deliveredBytes = first.value?.byteLength ?? 0;

    store.revokeAll();
    try {
      for (;;) {
        const next = await reader.read();
        if (next.done) {
          break;
        }
        deliveredBytes += next.value.byteLength;
      }
    } catch {
      // Destroying the Main-owned stream may surface as an aborted web read.
    }

    expect(deliveredBytes).toBeLessThan(audioBytes.byteLength);
    await expect(
      store.handle(new Request(grant.playbackUrl)),
    ).resolves.toMatchObject({ status: 404 });
  } finally {
    store.revokeAll();
    await rm(packagePath, { recursive: true, force: true });
  }
});

test("a BGM capability rejects a Project root replaced by a symlink after grant", async () => {
  const packagePath = await mkdtemp(join(tmpdir(), "static-comic-bgm-root-"));
  const movedPackagePath = `${packagePath}-moved`;
  const audioBytes = Uint8Array.from([0x52, 0x49, 0x46, 0x46, 1, 3, 5, 7]);
  const sha256 = createHash("sha256").update(audioBytes).digest("hex");
  const relativePath =
    `episodes/episode_fixture_001/bgm/assets/artifact_bgm_${sha256}.wav`;
  await mkdir(
    join(packagePath, "episodes/episode_fixture_001/bgm/assets"),
    { recursive: true },
  );
  await writeFile(join(packagePath, ...relativePath.split("/")), audioBytes);
  const root = await lstat(packagePath, { bigint: true });
  const store = new NarrationMediaGrantStore();

  try {
    const grant = await store.grant({
      projectIdentity: {
        packagePath,
        device: root.dev.toString(),
        inode: root.ino.toString(),
      },
      relativePath,
      sha256,
      mediaType: "audio/wav",
    });
    await rename(packagePath, movedPackagePath);
    await symlink(movedPackagePath, packagePath, "dir");

    await expect(
      store.handle(new Request(grant.playbackUrl, { method: "HEAD" })),
    ).resolves.toMatchObject({ status: 410 });
  } finally {
    store.revokeAll();
    await rm(packagePath, { recursive: true, force: true });
    await rm(movedPackagePath, { recursive: true, force: true });
  }
});

test("a BGM capability rejects a parent directory replaced by a symlink after grant", async () => {
  const packagePath = await mkdtemp(join(tmpdir(), "static-comic-bgm-parent-"));
  const audioBytes = Uint8Array.from([0x52, 0x49, 0x46, 0x46, 2, 4, 6, 8]);
  const sha256 = createHash("sha256").update(audioBytes).digest("hex");
  const relativePath =
    `episodes/episode_fixture_001/bgm/assets/artifact_bgm_${sha256}.wav`;
  const bgmPath = join(packagePath, "episodes/episode_fixture_001/bgm");
  const movedBgmPath = join(
    packagePath,
    "episodes/episode_fixture_001/bgm-moved",
  );
  await mkdir(join(bgmPath, "assets"), { recursive: true });
  await writeFile(join(packagePath, ...relativePath.split("/")), audioBytes);
  const root = await lstat(packagePath, { bigint: true });
  const store = new NarrationMediaGrantStore();

  try {
    const grant = await store.grant({
      projectIdentity: {
        packagePath,
        device: root.dev.toString(),
        inode: root.ino.toString(),
      },
      relativePath,
      sha256,
      mediaType: "audio/wav",
    });
    await rename(bgmPath, movedBgmPath);
    await symlink(movedBgmPath, bgmPath, "dir");

    await expect(
      store.handle(
        new Request(grant.playbackUrl, {
          headers: { range: "bytes=0-3" },
        }),
      ),
    ).resolves.toMatchObject({ status: 410 });
  } finally {
    store.revokeAll();
    await rm(packagePath, { recursive: true, force: true });
  }
});

test("a BGM capability rejects a parent directory replaced at the same path", async () => {
  const packagePath = await mkdtemp(
    join(tmpdir(), "static-comic-bgm-parent-identity-"),
  );
  const audioBytes = Uint8Array.from([0x52, 0x49, 0x46, 0x46, 8, 6, 4, 2]);
  const sha256 = createHash("sha256").update(audioBytes).digest("hex");
  const relativePath =
    `episodes/episode_fixture_001/bgm/assets/artifact_bgm_${sha256}.wav`;
  const bgmPath = join(packagePath, "episodes/episode_fixture_001/bgm");
  const movedBgmPath = join(
    packagePath,
    "episodes/episode_fixture_001/bgm-original",
  );
  await mkdir(join(bgmPath, "assets"), { recursive: true });
  await writeFile(join(packagePath, ...relativePath.split("/")), audioBytes);
  const root = await lstat(packagePath, { bigint: true });
  const store = new NarrationMediaGrantStore();

  try {
    const grant = await store.grant({
      projectIdentity: {
        packagePath,
        device: root.dev.toString(),
        inode: root.ino.toString(),
      },
      relativePath,
      sha256,
      mediaType: "audio/wav",
    });
    await rename(bgmPath, movedBgmPath);
    await mkdir(join(bgmPath, "assets"), { recursive: true });
    await writeFile(join(packagePath, ...relativePath.split("/")), audioBytes);

    await expect(
      store.handle(new Request(grant.playbackUrl)),
    ).resolves.toMatchObject({ status: 410 });
  } finally {
    store.revokeAll();
    await rm(packagePath, { recursive: true, force: true });
  }
});
