import { deflateSync } from "node:zlib";

import { expect, test } from "vitest";

import { inspectCandidateImage } from "../../src/images/candidate-image-file";

test("a Candidate Image rejects a compact PNG whose decoded pixel area exceeds the preview budget", () => {
  const oversized = solidOneBitPng(8_192, 8_192);

  expect(oversized.byteLength).toBeLessThan(64 * 1024);
  expect(inspectCandidateImage(oversized)).toBeNull();
});

test("a Candidate Image rejects a JPEG with an invalid Start of Scan header", () => {
  const invalidScanHeader = Buffer.from([
    0xff, 0xd8,
    0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x01, 0x00, 0x01, 0x01, 0x01,
    0x11, 0x00,
    0xff, 0xda, 0x00, 0x02,
    0x01,
    0xff, 0xd9,
  ]);

  expect(inspectCandidateImage(invalidScanHeader)).toBeNull();
});

test("a Candidate Image rejects WebP metadata followed by an invalid image chunk", () => {
  const riff = Buffer.alloc(48);
  riff.write("RIFF", 0, "ascii");
  riff.writeUInt32LE(riff.byteLength - 8, 4);
  riff.write("WEBP", 8, "ascii");
  riff.write("VP8X", 12, "ascii");
  riff.writeUInt32LE(10, 16);
  riff.write("VP8 ", 30, "ascii");
  riff.writeUInt32LE(10, 34);

  expect(inspectCandidateImage(riff)).toBeNull();
});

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
