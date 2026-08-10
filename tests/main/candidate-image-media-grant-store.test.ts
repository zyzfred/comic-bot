import { createHash } from "node:crypto";
import {
  link,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";

import { expect, test, vi } from "vitest";

import { inspectCandidateImage } from "../../src/images/candidate-image-file";
import {
  NarrationMediaGrantStore,
  type CandidateImageMediaGrantInput,
} from "../../src/main/narration-media-grant-store";

const validPng = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

test("a verified Candidate Image is exposed through an opaque revocable image capability", async () => {
  const original = solidOneBitPng(2_560, 1_440);
  const preview = solidOneBitPng(512, 288);
  const fixture = await createCandidateImageFixture({ bytes: original });
  const encode = vi.fn().mockResolvedValue({
    bytes: preview,
    mediaType: "image/png" as const,
  });
  const store = new NarrationMediaGrantStore({
    candidateImagePreviewEncoder: { encode },
  });

  try {
    const handle = await store.grantCandidateImage(fixture.input);

    expect(handle).toEqual({
      mediaUrl: expect.stringMatching(
        /^static-comic-media:\/\/image\/[a-f0-9]{32}$/u,
      ),
      mediaType: "image/png",
      byteLength: preview.byteLength,
    });
    expect(encode).toHaveBeenCalledWith({
      source: {
        bytes: original,
        mediaType: "image/png",
        width: 2_560,
        height: 1_440,
      },
      target: { width: 512, height: 288 },
    });
    expect(JSON.stringify(handle)).not.toContain(fixture.packagePath);
    expect(JSON.stringify(handle)).not.toContain(fixture.input.relativePath);

    const get = await store.handle(new Request(handle.mediaUrl));
    expect(get.status).toBe(200);
    expect(get.headers.get("content-type")).toBe("image/png");
    await expect(get.bytes()).resolves.toEqual(new Uint8Array(preview));
    expect(inspectCandidateImage(preview)).toEqual({
      mediaType: "image/png",
      width: 512,
      height: 288,
    });
    await expect(readFile(fixture.candidatePath)).resolves.toEqual(original);
    await expect(readdir(fixture.shotDirectory)).resolves.toEqual([
      fixture.input.relativePath.split("/").at(-1),
    ]);

    const head = await store.handle(
      new Request(handle.mediaUrl, { method: "HEAD" }),
    );
    expect(head.status).toBe(200);
    expect(head.headers.get("content-type")).toBe("image/png");
    expect(head.headers.get("content-length")).toBe(String(preview.byteLength));
    await expect(head.bytes()).resolves.toEqual(new Uint8Array());

    store.release(handle.mediaUrl);
    await expect(
      store.handle(new Request(handle.mediaUrl)),
    ).resolves.toMatchObject({
      status: 404,
    });
  } finally {
    store.revokeAll();
    await rm(fixture.packagePath, { recursive: true, force: true });
  }
});

test("Candidate Image capabilities require one exact CAS authority binding", async () => {
  const fixture = await createCandidateImageFixture();
  const store = new NarrationMediaGrantStore();
  const invalidInputs: CandidateImageMediaGrantInput[] = [
    { ...fixture.input, episodeId: "episode_other" },
    { ...fixture.input, shotId: "shot_other" },
    { ...fixture.input, candidateId: "candidate_fixture_001_02" },
    { ...fixture.input, relativePath: `${fixture.input.relativePath}.png` },
    { ...fixture.input, sha256: "a".repeat(64) },
    { ...fixture.input, mediaType: "image/jpeg" },
    { ...fixture.input, bytes: fixture.input.bytes + 1 },
    { ...fixture.input, bytes: 32 * 1024 * 1024 + 1 },
  ];

  try {
    for (const input of invalidInputs) {
      await expect(store.grantCandidateImage(input)).rejects.toThrow();
    }
  } finally {
    store.revokeAll();
    await rm(fixture.packagePath, { recursive: true, force: true });
  }
});

test("a Candidate Image capability is revoked when the granted file changes", async () => {
  const fixture = await createCandidateImageFixture();
  const store = new NarrationMediaGrantStore();

  try {
    const handle = await store.grantCandidateImage(fixture.input);
    const tampered = Buffer.from(validPng);
    tampered[tampered.length - 1] = (tampered.at(-1) ?? 0) ^ 0x01;
    await writeFile(fixture.candidatePath, tampered);

    await expect(
      store.handle(new Request(handle.mediaUrl, { method: "HEAD" })),
    ).resolves.toMatchObject({ status: 410 });
    await expect(
      store.handle(new Request(handle.mediaUrl)),
    ).resolves.toMatchObject({
      status: 404,
    });
  } finally {
    store.revokeAll();
    await rm(fixture.packagePath, { recursive: true, force: true });
  }
});

test("an issued Candidate Image response cannot be changed through its live source inode", async () => {
  const fixture = await createCandidateImageFixture();
  const store = new NarrationMediaGrantStore();

  try {
    const handle = await store.grantCandidateImage(fixture.input);
    const response = await store.handle(new Request(handle.mediaUrl));
    const tampered = Buffer.alloc(validPng.byteLength, 0x5a);

    await writeFile(fixture.candidatePath, tampered);

    expect(response.status).toBe(200);
    await expect(response.bytes()).resolves.toEqual(new Uint8Array(validPng));
    await expect(
      store.handle(new Request(handle.mediaUrl)),
    ).resolves.toMatchObject({
      status: 410,
    });
  } finally {
    store.revokeAll();
    await rm(fixture.packagePath, { recursive: true, force: true });
  }
});

test.each(["symlink", "hard link"] as const)(
  "a Candidate Image grant rejects a %s artifact",
  async (replacement) => {
    const fixture = await createCandidateImageFixture();
    const store = new NarrationMediaGrantStore();

    try {
      const alternatePath = `${fixture.candidatePath}.alternate`;
      if (replacement === "symlink") {
        await rename(fixture.candidatePath, alternatePath);
        await symlink(alternatePath, fixture.candidatePath);
      } else {
        await link(fixture.candidatePath, alternatePath);
      }

      await expect(store.grantCandidateImage(fixture.input)).rejects.toThrow();
    } finally {
      store.revokeAll();
      await rm(fixture.packagePath, { recursive: true, force: true });
    }
  },
);

test("a Candidate Image capability rejects a parent directory replaced at the same path", async () => {
  const fixture = await createCandidateImageFixture();
  const store = new NarrationMediaGrantStore();

  try {
    const handle = await store.grantCandidateImage(fixture.input);
    const originalShotDirectory = `${fixture.shotDirectory}.original`;
    await rename(fixture.shotDirectory, originalShotDirectory);
    await mkdir(fixture.shotDirectory);
    await writeFile(fixture.candidatePath, validPng);

    await expect(
      store.handle(new Request(handle.mediaUrl)),
    ).resolves.toMatchObject({
      status: 410,
    });
  } finally {
    store.revokeAll();
    await rm(fixture.packagePath, { recursive: true, force: true });
  }
});

test("revoking all Candidate Image capabilities removes every opaque URL", async () => {
  const fixture = await createCandidateImageFixture();
  const store = new NarrationMediaGrantStore();

  try {
    const handle = await store.grantCandidateImage(fixture.input);
    store.revokeAll();

    await expect(
      store.handle(new Request(handle.mediaUrl)),
    ).resolves.toMatchObject({
      status: 404,
    });
  } finally {
    store.revokeAll();
    await rm(fixture.packagePath, { recursive: true, force: true });
  }
});

test("Candidate Image grants enforce total count and byte budgets and release reservations", async () => {
  const fixture = await createCandidateImageFixture();
  const countBounded = new NarrationMediaGrantStore({
    maximumImageGrantCount: 1,
    maximumImageGrantBytes: validPng.byteLength * 2,
  });
  const byteBounded = new NarrationMediaGrantStore({
    maximumImageGrantCount: 2,
    maximumImageGrantBytes: validPng.byteLength - 1,
  });

  try {
    const first = await countBounded.grantCandidateImage(fixture.input);
    await expect(
      countBounded.grantCandidateImage(fixture.input),
    ).rejects.toThrow(/budget/u);
    countBounded.release(first.mediaUrl);
    await expect(
      countBounded.grantCandidateImage(fixture.input),
    ).resolves.toMatchObject({ byteLength: validPng.byteLength });

    await expect(
      byteBounded.grantCandidateImage(fixture.input),
    ).rejects.toThrow(/budget/u);
  } finally {
    countBounded.revokeAll();
    byteBounded.revokeAll();
    await rm(fixture.packagePath, { recursive: true, force: true });
  }
});

async function createCandidateImageFixture({
  bytes = validPng,
}: {
  bytes?: Buffer;
} = {}) {
  const packagePath = await mkdtemp(
    join(tmpdir(), "static-comic-candidate-media-"),
  );
  const episodeId = "episode_fixture_001";
  const shotId = "shot_fixture_001";
  const candidateId = "candidate_fixture_001_01";
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const relativePath =
    `episodes/${episodeId}/images/${shotId}/` + `candidate_01.${sha256}.png`;
  const shotDirectory = join(
    packagePath,
    "episodes",
    episodeId,
    "images",
    shotId,
  );
  await mkdir(shotDirectory, {
    recursive: true,
  });
  const candidatePath = join(packagePath, ...relativePath.split("/"));
  await writeFile(candidatePath, bytes);
  const root = await lstat(packagePath, { bigint: true });
  return {
    packagePath,
    shotDirectory,
    candidatePath,
    input: {
      projectIdentity: {
        packagePath,
        device: root.dev.toString(),
        inode: root.ino.toString(),
      },
      episodeId,
      shotId,
      candidateId,
      relativePath,
      sha256,
      mediaType: "image/png" as const,
      bytes: bytes.byteLength,
    },
  };
}

function solidOneBitPng(width: number, height: number): Buffer {
  const signature = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  ]);
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 1;
  header[9] = 0;
  const scanlineBytes = Math.ceil(width / 8) + 1;
  const imageData = deflateSync(Buffer.alloc(scanlineBytes * height));
  return Buffer.concat([
    signature,
    pngChunk("IHDR", header),
    pngChunk("IDAT", imageData),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBytes = Buffer.from(type, "ascii");
  const chunk = Buffer.alloc(12 + data.byteLength);
  chunk.writeUInt32BE(data.byteLength, 0);
  typeBytes.copy(chunk, 4);
  data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(Buffer.concat([typeBytes, data])), 8 + data.length);
  return chunk;
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}
