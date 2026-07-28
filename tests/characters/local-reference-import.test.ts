import {
  link,
  mkdir,
  mkdtemp,
  open,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, test } from "vitest";

import {
  LocalReferenceImportProblem,
  maximumLocalReferenceBytes,
  maximumLocalReferenceDimension,
  maximumLocalReferencePixels,
  readLocalReferenceCandidate,
} from "../../src/characters/local-reference-import";

const temporaryRoots: string[] = [];
const validPng = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);
const validJpeg = Buffer.from(
  "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////2wBDAf//////////////////////////////////////////////////////////////////////////////////////wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIQAxAAAAF//8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABBQJ//8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAgBAwEBPwF//8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAgBAgEBPwF//8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQAGPwJ//8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPyF//9oADAMBAAIAAwAAABD/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oACAEDAQE/EH//xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oACAECAQE/EH//xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oACAEBAAE/EH//2Q==",
  "base64",
);
const validWebp = Buffer.from(
  "UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA",
  "base64",
);

afterEach(async () => {
  await Promise.all(
    temporaryRoots
      .splice(0)
      .map((root) => rm(root, { recursive: true, force: true })),
  );
});

test.each([
  {
    filename: "reference.any",
    bytes: validPng,
    mediaType: "image/png",
    extension: "png",
  },
  {
    filename: "reference.bin",
    bytes: validJpeg,
    mediaType: "image/jpeg",
    extension: "jpg",
  },
  {
    filename: "reference.jpg",
    bytes: validWebp,
    mediaType: "image/webp",
    extension: "webp",
  },
])(
  "detects $mediaType from bounded bytes instead of the filename",
  async ({ filename, bytes, mediaType, extension }) => {
    const root = await temporaryRoot();
    const path = join(root, filename);
    await writeFile(path, bytes);

    await expect(readLocalReferenceCandidate(path)).resolves.toMatchObject({
      bytes,
      mediaType,
      extension,
    });
  },
);

test("rejects extension spoofing, symbolic links, non-files, and multiply linked files", async () => {
  const root = await temporaryRoot();
  const spoofed = join(root, "spoofed.png");
  const real = join(root, "real.png");
  const linked = join(root, "linked.png");
  const hardLinked = join(root, "hard-linked.png");
  const directory = join(root, "directory.png");
  await writeFile(spoofed, Buffer.from("not an image"));
  await writeFile(
    real,
    validPng,
  );
  await symlink(real, linked);
  await link(real, hardLinked);
  await mkdir(directory);

  for (const path of [spoofed, linked, hardLinked, directory]) {
    await expect(readLocalReferenceCandidate(path)).rejects.toMatchObject({
      code: "character_reference.invalid",
    } satisfies Partial<LocalReferenceImportProblem>);
  }
});

test("rejects truncated or signature-only image containers", async () => {
  const root = await temporaryRoot();
  const malformed = [
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    validPng.subarray(0, -1),
    validJpeg.subarray(0, -2),
    validWebp.subarray(0, -2),
  ];
  for (const [index, bytes] of malformed.entries()) {
    const path = join(root, `malformed-${index}.bin`);
    await writeFile(path, bytes);
    await expect(readLocalReferenceCandidate(path)).rejects.toMatchObject({
      code: "character_reference.invalid",
    });
  }
});

test("rejects image dimensions and decoded pixel counts beyond the preview budget", async () => {
  expect(maximumLocalReferencePixels).toBeLessThanOrEqual(16 * 1024 * 1024);
  const root = await temporaryRoot();
  const overDimension = pngWithDimensions(
    maximumLocalReferenceDimension + 1,
    1,
  );
  const pixelWidth = Math.floor(Math.sqrt(maximumLocalReferencePixels)) + 1;
  const overPixels = pngWithDimensions(pixelWidth, pixelWidth);
  for (const [name, bytes] of [
    ["over-dimension", overDimension],
    ["over-pixels", overPixels],
  ] as const) {
    const path = join(root, `${name}.png`);
    await writeFile(path, bytes);
    await expect(readLocalReferenceCandidate(path)).rejects.toMatchObject({
      code: "character_reference.invalid",
    });
  }
});

test("rejects invalid PNG chunk names even when their CRC and container boundaries are valid", async () => {
  const root = await temporaryRoot();
  const invalidChunk = pngWithInsertedEmptyChunk(
    Buffer.from([0x5b, 0x61, 0x61, 0x61]),
  );
  const path = join(root, "invalid-chunk.png");
  await writeFile(path, invalidChunk);

  await expect(readLocalReferenceCandidate(path)).rejects.toMatchObject({
    code: "character_reference.invalid",
  });
});

test("rejects a WebP whose extended canvas hides conflicting oversized frame dimensions", async () => {
  const root = await temporaryRoot();
  const conflicting = webpWithConflictingDimensions(10_000, 10_000);
  const path = join(root, "conflicting.webp");
  await writeFile(path, conflicting);

  await expect(readLocalReferenceCandidate(path)).rejects.toMatchObject({
    code: "character_reference.invalid",
  });
});

test("rejects a JPEG frame segment truncated before its component descriptors", async () => {
  const root = await temporaryRoot();
  const truncatedFrame = Buffer.from([
    0xff, 0xd8,
    0xff, 0xc0, 0x00, 0x08, 0x08, 0x00, 0x01, 0x00, 0x01, 0x01,
    0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00,
    0x00, 0xff, 0xd9,
  ]);
  const path = join(root, "truncated-frame.jpg");
  await writeFile(path, truncatedFrame);

  await expect(readLocalReferenceCandidate(path)).rejects.toMatchObject({
    code: "character_reference.invalid",
  });
});

test("rejects an oversized Local Reference before it can enter the Project", async () => {
  const root = await temporaryRoot();
  const path = join(root, "oversized.png");
  const handle = await open(path, "w");
  try {
    await handle.truncate(maximumLocalReferenceBytes + 1);
  } finally {
    await handle.close();
  }

  await expect(readLocalReferenceCandidate(path)).rejects.toMatchObject({
    code: "character_reference.too_large",
  } satisfies Partial<LocalReferenceImportProblem>);
});

async function temporaryRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "static-comic-reference-"));
  temporaryRoots.push(root);
  return root;
}

function pngWithDimensions(width: number, height: number): Buffer {
  const bytes = Buffer.from(validPng);
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  bytes.writeUInt32BE(crc32(bytes.subarray(12, 29)), 29);
  return bytes;
}

function pngWithInsertedEmptyChunk(type: Buffer): Buffer {
  const iendOffset = validPng.length - 12;
  const chunk = Buffer.alloc(12);
  type.copy(chunk, 4);
  chunk.writeUInt32BE(crc32(type), 8);
  return Buffer.concat([
    validPng.subarray(0, iendOffset),
    chunk,
    validPng.subarray(iendOffset),
  ]);
}

function webpWithConflictingDimensions(width: number, height: number): Buffer {
  const extendedHeader = Buffer.alloc(18);
  extendedHeader.write("VP8X", 0, "ascii");
  extendedHeader.writeUInt32LE(10, 4);
  const frameChunk = Buffer.from(validWebp.subarray(12));
  frameChunk.writeUInt16LE(width, 14);
  frameChunk.writeUInt16LE(height, 16);
  const bytes = Buffer.concat([
    Buffer.from("RIFF\0\0\0\0WEBP", "binary"),
    extendedHeader,
    frameChunk,
  ]);
  bytes.writeUInt32LE(bytes.length - 8, 4);
  return bytes;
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
