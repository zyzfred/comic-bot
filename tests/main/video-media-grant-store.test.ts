import { createHash } from "node:crypto";
import {
  link,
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

import {
  NarrationMediaGrantStore,
  type RenderVideoMediaGrantInput,
} from "../../src/main/narration-media-grant-store";

const validMp4 = Buffer.from(
  "000000186674797069736f6d0000020069736f6d69736f320000000866726565",
  "hex",
);

test("a verified Episode render is exposed as an opaque range-aware video capability", async () => {
  const fixture = await createVideoFixture();
  const store = new NarrationMediaGrantStore();

  try {
    const handle = await store.grantVideo(fixture.input);

    expect(handle).toEqual({
      mediaUrl: expect.stringMatching(
        /^static-comic-media:\/\/video\/[a-f0-9]{32}$/u,
      ),
      mediaType: "video/mp4",
      byteLength: validMp4.byteLength,
    });
    expect(JSON.stringify(handle)).not.toContain(fixture.packagePath);
    expect(JSON.stringify(handle)).not.toContain(fixture.input.relativePath);

    const partial = await store.handle(
      new Request(handle.mediaUrl, { headers: { range: "bytes=4-11" } }),
    );
    expect(partial.status).toBe(206);
    expect(partial.headers.get("content-type")).toBe("video/mp4");
    expect(partial.headers.get("content-range")).toBe(
      `bytes 4-11/${validMp4.byteLength}`,
    );
    await expect(partial.bytes()).resolves.toEqual(
      new Uint8Array(validMp4.subarray(4, 12)),
    );

    const head = await store.handle(
      new Request(handle.mediaUrl, { method: "HEAD" }),
    );
    expect(head.status).toBe(200);
    expect(head.headers.get("content-length")).toBe(String(validMp4.byteLength));
    await expect(head.bytes()).resolves.toEqual(new Uint8Array());

    store.release(handle.mediaUrl);
    await expect(store.handle(new Request(handle.mediaUrl))).resolves.toMatchObject({
      status: 404,
    });
  } finally {
    store.revokeAll();
    await rm(fixture.packagePath, { recursive: true, force: true });
  }
});

test("video capabilities require one exact Episode render authority binding", async () => {
  const fixture = await createVideoFixture();
  const store = new NarrationMediaGrantStore();
  await writeFile(
    join(
      fixture.packagePath,
      "episodes",
      fixture.input.episodeId,
      "renders",
      "poster.mp4",
    ),
    validMp4,
  );
  const invalidInputs: RenderVideoMediaGrantInput[] = [
    { ...fixture.input, episodeId: "episode_other" },
    { ...fixture.input, kind: "preview" },
    {
      ...fixture.input,
      kind: "poster" as RenderVideoMediaGrantInput["kind"],
      relativePath: `episodes/${fixture.input.episodeId}/renders/poster.mp4`,
    },
    { ...fixture.input, relativePath: `${fixture.input.relativePath}.mp4` },
    { ...fixture.input, sha256: "a".repeat(64) },
    { ...fixture.input, bytes: fixture.input.bytes + 1 },
    { ...fixture.input, bytes: 64 * 1024 * 1024 * 1024 + 1 },
  ];

  try {
    for (const input of invalidInputs) {
      await expect(store.grantVideo(input)).rejects.toThrow();
    }
  } finally {
    store.revokeAll();
    await rm(fixture.packagePath, { recursive: true, force: true });
  }
});

test("a video capability rejects bytes that are not an MP4 artifact", async () => {
  const fixture = await createVideoFixture();
  const store = new NarrationMediaGrantStore({
    maximumVideoGrantCount: 1,
    maximumVideoGrantBytes: validMp4.byteLength,
  });
  const invalidMp4 = Buffer.alloc(validMp4.byteLength, 0x61);

  try {
    await writeFile(fixture.videoPath, invalidMp4);
    await expect(
      store.grantVideo({
        ...fixture.input,
        sha256: createHash("sha256").update(invalidMp4).digest("hex"),
      }),
    ).rejects.toThrow(/MP4/u);
    await writeFile(fixture.videoPath, validMp4);
    await expect(store.grantVideo(fixture.input)).resolves.toMatchObject({
      byteLength: validMp4.byteLength,
    });
  } finally {
    store.revokeAll();
    await rm(fixture.packagePath, { recursive: true, force: true });
  }
});

test("an issued video response stays immutable and the capability is revoked after its live render changes", async () => {
  const fixture = await createVideoFixture();
  const store = new NarrationMediaGrantStore();

  try {
    const handle = await store.grantVideo(fixture.input);
    const issued = await store.handle(new Request(handle.mediaUrl));
    const changedMp4 = Buffer.from(validMp4);
    changedMp4[changedMp4.length - 1] = (changedMp4.at(-1) ?? 0) ^ 0x01;

    await writeFile(fixture.videoPath, changedMp4);

    expect(issued.status).toBe(200);
    await expect(issued.bytes()).resolves.toEqual(new Uint8Array(validMp4));
    await expect(
      store.handle(new Request(handle.mediaUrl, { method: "HEAD" })),
    ).resolves.toMatchObject({ status: 410 });
    await expect(store.handle(new Request(handle.mediaUrl))).resolves.toMatchObject({
      status: 404,
    });
  } finally {
    store.revokeAll();
    await rm(fixture.packagePath, { recursive: true, force: true });
  }
});

test.each(["symlink", "hard link"] as const)(
  "a video capability rejects a %s render artifact",
  async (replacement) => {
    const fixture = await createVideoFixture();
    const store = new NarrationMediaGrantStore();

    try {
      const alternatePath = `${fixture.videoPath}.alternate`;
      if (replacement === "symlink") {
        await rename(fixture.videoPath, alternatePath);
        await symlink(alternatePath, fixture.videoPath);
      } else {
        await link(fixture.videoPath, alternatePath);
      }

      await expect(store.grantVideo(fixture.input)).rejects.toThrow();
    } finally {
      store.revokeAll();
      await rm(fixture.packagePath, { recursive: true, force: true });
    }
  },
);

test("a video capability is revoked when its render directory is replaced at the same Project path", async () => {
  const fixture = await createVideoFixture();
  const store = new NarrationMediaGrantStore();

  try {
    const handle = await store.grantVideo(fixture.input);
    const originalRenderDirectory = `${fixture.renderDirectory}.original`;
    await rename(fixture.renderDirectory, originalRenderDirectory);
    await mkdir(fixture.renderDirectory);
    await writeFile(fixture.videoPath, validMp4);

    await expect(store.handle(new Request(handle.mediaUrl))).resolves.toMatchObject({
      status: 410,
    });
  } finally {
    store.revokeAll();
    await rm(fixture.packagePath, { recursive: true, force: true });
  }
});

test("a video capability is revoked when its Project package identity changes", async () => {
  const fixture = await createVideoFixture();
  const movedPackagePath = `${fixture.packagePath}.moved`;
  const store = new NarrationMediaGrantStore();

  try {
    const handle = await store.grantVideo(fixture.input);
    await rename(fixture.packagePath, movedPackagePath);
    await mkdir(fixture.packagePath);

    await expect(
      store.handle(new Request(handle.mediaUrl, { method: "HEAD" })),
    ).resolves.toMatchObject({ status: 410 });
  } finally {
    store.revokeAll();
    await rm(fixture.packagePath, { recursive: true, force: true });
    await rm(movedPackagePath, { recursive: true, force: true });
  }
});

test("video grants enforce independent count and byte budgets and release reservations", async () => {
  const fixture = await createVideoFixture();
  const countBounded = new NarrationMediaGrantStore({
    maximumVideoGrantCount: 1,
    maximumVideoGrantBytes: validMp4.byteLength * 2,
  });
  const byteBounded = new NarrationMediaGrantStore({
    maximumVideoGrantCount: 2,
    maximumVideoGrantBytes: validMp4.byteLength - 1,
  });

  try {
    const first = await countBounded.grantVideo(fixture.input);
    await expect(countBounded.grantVideo(fixture.input)).rejects.toThrow(
      /budget/u,
    );
    countBounded.release(first.mediaUrl);
    const afterRelease = await countBounded.grantVideo(fixture.input);
    expect(afterRelease).toMatchObject({ byteLength: validMp4.byteLength });
    countBounded.revokeAll();
    await expect(
      countBounded.handle(new Request(afterRelease.mediaUrl)),
    ).resolves.toMatchObject({ status: 404 });
    await expect(countBounded.grantVideo(fixture.input)).resolves.toMatchObject({
      byteLength: validMp4.byteLength,
    });

    await expect(byteBounded.grantVideo(fixture.input)).rejects.toThrow(
      /budget/u,
    );
  } finally {
    countBounded.revokeAll();
    byteBounded.revokeAll();
    await rm(fixture.packagePath, { recursive: true, force: true });
  }
});

test("concurrent video grants cannot overbook one reserved capability slot", async () => {
  const fixture = await createVideoFixture();
  const store = new NarrationMediaGrantStore({
    maximumVideoGrantCount: 1,
    maximumVideoGrantBytes: validMp4.byteLength * 2,
  });

  try {
    const results = await Promise.allSettled([
      store.grantVideo(fixture.input),
      store.grantVideo(fixture.input),
    ]);

    expect(results.map((result) => result.status).sort()).toEqual([
      "fulfilled",
      "rejected",
    ]);
    const rejected = results.find((result) => result.status === "rejected");
    expect(rejected).toMatchObject({
      reason: expect.objectContaining({ message: expect.stringMatching(/budget/u) }),
    });
  } finally {
    store.revokeAll();
    await rm(fixture.packagePath, { recursive: true, force: true });
  }
});

async function createVideoFixture() {
  const packagePath = await mkdtemp(join(tmpdir(), "static-comic-video-media-"));
  const episodeId = "episode_fixture_001";
  const kind = "final" as const;
  const relativePath = `episodes/${episodeId}/renders/${kind}.mp4`;
  const renderDirectory = join(packagePath, "episodes", episodeId, "renders");
  await mkdir(renderDirectory, {
    recursive: true,
  });
  const videoPath = join(packagePath, ...relativePath.split("/"));
  await writeFile(videoPath, validMp4);
  const root = await lstat(packagePath, { bigint: true });
  return {
    packagePath,
    renderDirectory,
    videoPath,
    input: {
      projectIdentity: {
        packagePath,
        device: root.dev.toString(),
        inode: root.ino.toString(),
      },
      episodeId,
      kind,
      relativePath,
      sha256: createHash("sha256").update(validMp4).digest("hex"),
      bytes: validMp4.byteLength,
    },
  };
}
