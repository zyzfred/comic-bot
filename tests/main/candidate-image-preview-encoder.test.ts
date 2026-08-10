import { deflateSync } from "node:zlib";

import { expect, test, vi } from "vitest";

import { inspectCandidateImage } from "../../src/images/candidate-image-file";
import {
  createCandidateImagePreview,
  createNativeImageCandidateImagePreviewEncoder,
  candidateImagePreviewTargetFor,
} from "../../src/main/candidate-image-preview-encoder";

test("2K 候选图在 Main 中保持比例缩小为 512 px 长边预览", async () => {
  const original = solidOneBitPng(2_560, 1_440);
  const previewBytes = solidOneBitPng(512, 288);
  const toPNG = vi.fn(() => previewBytes);
  const resize = vi.fn(() => ({ toPNG }));
  const createFromBuffer = vi.fn(() => ({
    isEmpty: () => false,
    resize,
  }));
  const encoder = createNativeImageCandidateImagePreviewEncoder({
    createFromBuffer,
  });

  const preview = await createCandidateImagePreview({
    source: {
      bytes: original,
      mediaType: "image/png",
      width: 2_560,
      height: 1_440,
    },
    encoder,
  });

  expect(createFromBuffer).toHaveBeenCalledWith(original);
  expect(resize).toHaveBeenCalledWith({
    width: 512,
    height: 288,
    quality: "good",
  });
  expect(preview).toMatchObject({
    bytes: previewBytes,
    mediaType: "image/png",
    width: 512,
    height: 288,
  });
  expect(inspectCandidateImage(preview.bytes)).toEqual({
    mediaType: "image/png",
    width: 512,
    height: 288,
  });
});

test("横竖候选图都只缩短边，不改变原始比例方向", () => {
  expect(candidateImagePreviewTargetFor(2_560, 1_440)).toEqual({
    width: 512,
    height: 288,
  });
  expect(candidateImagePreviewTargetFor(1_440, 2_560)).toEqual({
    width: 288,
    height: 512,
  });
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
