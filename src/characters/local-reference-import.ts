import { createHash } from "node:crypto";

import {
  BoundedRegularFileProblem,
  readBoundedRegularFileBytes,
} from "../node/bounded-regular-file";
import type { LocalReference } from "../shared/character-design-contract";

export const maximumLocalReferenceBytes = 24 * 1024 * 1024;
export const maximumLocalReferenceDimension = 16_384;
export const maximumLocalReferencePixels = 16 * 1024 * 1024;

export interface LocalReferenceCandidate {
  bytes: Buffer;
  extension: "jpg" | "png" | "webp";
  mediaType: LocalReference["mediaType"];
  sha256: string;
}

export class LocalReferenceImportProblem extends Error {
  constructor(
    readonly code:
      | "character_reference.invalid"
      | "character_reference.too_large",
    options?: ErrorOptions,
  ) {
    super(code, options);
    this.name = "LocalReferenceImportProblem";
  }
}

export async function readLocalReferenceCandidate(
  sourcePath: string,
): Promise<LocalReferenceCandidate> {
  let bytes: Buffer;
  try {
    bytes = await readBoundedRegularFileBytes(
      sourcePath,
      maximumLocalReferenceBytes,
      { requireSingleLink: true },
    );
  } catch (error) {
    throw new LocalReferenceImportProblem(
      error instanceof BoundedRegularFileProblem && error.reason === "too_large"
        ? "character_reference.too_large"
        : "character_reference.invalid",
      { cause: error },
    );
  }
  return inspectLocalReferenceBytes(bytes);
}

export function inspectLocalReferenceBytes(
  bytes: Buffer,
): LocalReferenceCandidate {
  if (bytes.byteLength > maximumLocalReferenceBytes) {
    throw new LocalReferenceImportProblem("character_reference.too_large");
  }
  const format = imageFormat(bytes);
  if (format === null) {
    throw new LocalReferenceImportProblem("character_reference.invalid");
  }
  return {
    bytes,
    ...format,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
}

function imageFormat(
  bytes: Buffer,
): Pick<LocalReferenceCandidate, "extension" | "mediaType"> | null {
  if (validPng(bytes)) {
    return { extension: "png", mediaType: "image/png" };
  }
  if (validJpeg(bytes)) {
    return { extension: "jpg", mediaType: "image/jpeg" };
  }
  if (validWebp(bytes)) {
    return { extension: "webp", mediaType: "image/webp" };
  }
  return null;
}

function validPng(bytes: Buffer): boolean {
  if (
    bytes.length < 45 ||
    !bytes.subarray(0, 8).equals(
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    )
  ) {
    return false;
  }
  let offset = 8;
  let sawHeader = false;
  let sawImageData = false;
  while (offset < bytes.length) {
    if (offset + 12 > bytes.length) {
      return false;
    }
    const length = bytes.readUInt32BE(offset);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    const chunkEnd = dataEnd + 4;
    if (dataEnd < dataStart || chunkEnd > bytes.length) {
      return false;
    }
    const typeBytes = bytes.subarray(offset + 4, offset + 8);
    if (
      !typeBytes.every(
        (value) =>
          (value >= 0x41 && value <= 0x5a) ||
          (value >= 0x61 && value <= 0x7a),
      )
    ) {
      return false;
    }
    if (
      crc32(bytes.subarray(offset + 4, dataEnd)) !==
      bytes.readUInt32BE(dataEnd)
    ) {
      return false;
    }
    const type = typeBytes.toString("ascii");
    if (!sawHeader) {
      if (type !== "IHDR" || length !== 13) {
        return false;
      }
      const width = bytes.readUInt32BE(dataStart);
      const height = bytes.readUInt32BE(dataStart + 4);
      const bitDepth = bytes[dataStart + 8];
      const colorType = bytes[dataStart + 9];
      if (
        !validImageDimensions(width, height) ||
        bitDepth === undefined ||
        colorType === undefined ||
        !validPngColorMode(bitDepth, colorType) ||
        bytes[dataStart + 10] !== 0 ||
        bytes[dataStart + 11] !== 0 ||
        ![0, 1].includes(bytes[dataStart + 12] ?? -1)
      ) {
        return false;
      }
      sawHeader = true;
    } else if (type === "IHDR") {
      return false;
    } else if (type === "IDAT") {
      sawImageData = true;
    } else if (type === "IEND") {
      return length === 0 && sawImageData && chunkEnd === bytes.length;
    }
    offset = chunkEnd;
  }
  return false;
}

function validPngColorMode(bitDepth: number, colorType: number): boolean {
  const allowed = new Map<number, readonly number[]>([
    [0, [1, 2, 4, 8, 16]],
    [2, [8, 16]],
    [3, [1, 2, 4, 8]],
    [4, [8, 16]],
    [6, [8, 16]],
  ]);
  return allowed.get(colorType)?.includes(bitDepth) ?? false;
}

function validJpeg(bytes: Buffer): boolean {
  if (
    bytes.length < 14 ||
    bytes[0] !== 0xff ||
    bytes[1] !== 0xd8
  ) {
    return false;
  }
  let offset = 2;
  let sawFrame = false;
  let sawScan = false;
  while (offset < bytes.length) {
    const markerStart = offset;
    if (bytes[offset] !== 0xff) {
      return false;
    }
    while (bytes[offset] === 0xff) {
      offset += 1;
    }
    const marker = bytes[offset];
    offset += 1;
    if (marker === undefined || marker === 0x00 || marker === 0xd8) {
      return false;
    }
    if (marker === 0xd9) {
      return sawFrame && sawScan && offset === bytes.length;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      continue;
    }
    if (offset + 2 > bytes.length) {
      return false;
    }
    const segmentLength = bytes.readUInt16BE(offset);
    if (segmentLength < 2 || offset + segmentLength > bytes.length) {
      return false;
    }
    const segmentData = offset + 2;
    if (isJpegStartOfFrame(marker)) {
      if (segmentLength < 8) {
        return false;
      }
      const height = bytes.readUInt16BE(segmentData + 1);
      const width = bytes.readUInt16BE(segmentData + 3);
      const components = bytes[segmentData + 5] ?? 0;
      if (
        !validImageDimensions(width, height) ||
        components < 1 ||
        components > 4 ||
        segmentLength !== 8 + 3 * components
      ) {
        return false;
      }
      sawFrame = true;
    }
    offset += segmentLength;
    if (marker !== 0xda) {
      continue;
    }
    sawScan = true;
    let foundMarker = false;
    while (offset < bytes.length) {
      if (bytes[offset] !== 0xff) {
        offset += 1;
        continue;
      }
      const scanMarkerStart = offset;
      while (bytes[offset] === 0xff) {
        offset += 1;
      }
      const scanMarker = bytes[offset];
      if (scanMarker === 0x00) {
        offset += 1;
        continue;
      }
      if (scanMarker !== undefined && scanMarker >= 0xd0 && scanMarker <= 0xd7) {
        offset += 1;
        continue;
      }
      offset = scanMarkerStart;
      foundMarker = true;
      break;
    }
    if (!foundMarker || offset === markerStart) {
      return false;
    }
  }
  return false;
}

function isJpegStartOfFrame(marker: number): boolean {
  return (
    marker >= 0xc0 &&
    marker <= 0xcf &&
    ![0xc4, 0xc8, 0xcc].includes(marker)
  );
}

function validWebp(bytes: Buffer): boolean {
  if (
    bytes.length < 30 ||
    bytes.subarray(0, 4).toString("ascii") !== "RIFF" ||
    bytes.subarray(8, 12).toString("ascii") !== "WEBP" ||
    bytes.readUInt32LE(4) !== bytes.length - 8
  ) {
    return false;
  }
  let offset = 12;
  let dimensions: { width: number; height: number } | null = null;
  let sawImageData = false;
  while (offset < bytes.length) {
    if (offset + 8 > bytes.length) {
      return false;
    }
    const type = bytes.subarray(offset, offset + 4).toString("ascii");
    const size = bytes.readUInt32LE(offset + 4);
    const dataStart = offset + 8;
    const dataEnd = dataStart + size;
    const chunkEnd = dataEnd + (size % 2);
    if (dataEnd < dataStart || chunkEnd > bytes.length) {
      return false;
    }
    if (type === "VP8 ") {
      const next = vp8Dimensions(bytes.subarray(dataStart, dataEnd));
      if (
        next === null ||
        !validImageDimensions(next.width, next.height) ||
        (dimensions !== null &&
          (dimensions.width !== next.width || dimensions.height !== next.height))
      ) {
        return false;
      }
      dimensions = next;
      sawImageData = true;
    } else if (type === "VP8L") {
      const next = vp8lDimensions(bytes.subarray(dataStart, dataEnd));
      if (
        next === null ||
        !validImageDimensions(next.width, next.height) ||
        (dimensions !== null &&
          (dimensions.width !== next.width || dimensions.height !== next.height))
      ) {
        return false;
      }
      dimensions = next;
      sawImageData = true;
    } else if (type === "VP8X") {
      if (size !== 10) {
        return false;
      }
      const next = {
        width: 1 + readUInt24LE(bytes, dataStart + 4),
        height: 1 + readUInt24LE(bytes, dataStart + 7),
      };
      if (
        !validImageDimensions(next.width, next.height) ||
        (dimensions !== null &&
          (dimensions.width !== next.width || dimensions.height !== next.height))
      ) {
        return false;
      }
      dimensions = next;
    }
    offset = chunkEnd;
  }
  return (
    offset === bytes.length &&
    sawImageData &&
    dimensions !== null &&
    validImageDimensions(dimensions.width, dimensions.height)
  );
}

function vp8Dimensions(
  bytes: Buffer,
): { width: number; height: number } | null {
  if (
    bytes.length < 10 ||
    bytes[3] !== 0x9d ||
    bytes[4] !== 0x01 ||
    bytes[5] !== 0x2a
  ) {
    return null;
  }
  return {
    width: bytes.readUInt16LE(6) & 0x3fff,
    height: bytes.readUInt16LE(8) & 0x3fff,
  };
}

function vp8lDimensions(
  bytes: Buffer,
): { width: number; height: number } | null {
  if (bytes.length < 5 || bytes[0] !== 0x2f) {
    return null;
  }
  return {
    width: 1 + bytes[1]! + ((bytes[2]! & 0x3f) << 8),
    height:
      1 + (bytes[2]! >> 6) + (bytes[3]! << 2) + ((bytes[4]! & 0x0f) << 10),
  };
}

function readUInt24LE(bytes: Buffer, offset: number): number {
  return bytes[offset]! + (bytes[offset + 1]! << 8) + (bytes[offset + 2]! << 16);
}

function validImageDimensions(width: number, height: number): boolean {
  return (
    Number.isSafeInteger(width) &&
    Number.isSafeInteger(height) &&
    width > 0 &&
    height > 0 &&
    width <= maximumLocalReferenceDimension &&
    height <= maximumLocalReferenceDimension &&
    width * height <= maximumLocalReferencePixels
  );
}

const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  let crc = value;
  for (let bit = 0; bit < 8; bit += 1) {
    crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return crc >>> 0;
});

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 0xff]!;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
