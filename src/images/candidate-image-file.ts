import {
  CANDIDATE_IMAGE_CONTRACT_LIMITS,
  type CandidateImageMediaType,
} from "../shared/candidate-image-contract";

export interface InspectedCandidateImage {
  mediaType: CandidateImageMediaType;
  width: number;
  height: number;
}

export function inspectCandidateImage(
  bytes: Buffer,
): InspectedCandidateImage | null {
  return (
    inspectCandidatePng(bytes) ??
    inspectCandidateJpeg(bytes) ??
    inspectCandidateWebp(bytes)
  );
}

function inspectCandidatePng(
  bytes: Buffer,
): { mediaType: "image/png"; width: number; height: number } | null {
  if (
    bytes.length < 45 ||
    !bytes.subarray(0, 8).equals(
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    )
  ) {
    return null;
  }
  let offset = 8;
  let dimensions: { width: number; height: number } | null = null;
  let sawImageData = false;
  while (offset < bytes.length) {
    if (offset + 12 > bytes.length) return null;
    const length = bytes.readUInt32BE(offset);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    const chunkEnd = dataEnd + 4;
    if (dataEnd < dataStart || chunkEnd > bytes.length) return null;
    const typeBytes = bytes.subarray(offset + 4, offset + 8);
    if (
      !typeBytes.every(
        (value) =>
          (value >= 0x41 && value <= 0x5a) ||
          (value >= 0x61 && value <= 0x7a),
      ) ||
      candidateImageCrc32(bytes.subarray(offset + 4, dataEnd)) !==
        bytes.readUInt32BE(dataEnd)
    ) {
      return null;
    }
    const type = typeBytes.toString("ascii");
    if (dimensions === null) {
      if (type !== "IHDR" || length !== 13) return null;
      const width = bytes.readUInt32BE(dataStart);
      const height = bytes.readUInt32BE(dataStart + 4);
      const bitDepth = bytes[dataStart + 8];
      const colorType = bytes[dataStart + 9];
      if (
        !validCandidateImageDimensions(width, height) ||
        bitDepth === undefined ||
        colorType === undefined ||
        !candidatePngColorModeIsValid(bitDepth, colorType) ||
        bytes[dataStart + 10] !== 0 ||
        bytes[dataStart + 11] !== 0 ||
        ![0, 1].includes(bytes[dataStart + 12] ?? -1)
      ) {
        return null;
      }
      dimensions = { width, height };
    } else if (type === "IHDR") {
      return null;
    } else if (type === "IDAT") {
      sawImageData = true;
    } else if (type === "IEND") {
      return length === 0 && sawImageData && chunkEnd === bytes.length
        ? { mediaType: "image/png", ...dimensions }
        : null;
    }
    offset = chunkEnd;
  }
  return null;
}

function candidatePngColorModeIsValid(
  bitDepth: number,
  colorType: number,
): boolean {
  const allowed = new Map<number, readonly number[]>([
    [0, [1, 2, 4, 8, 16]],
    [2, [8, 16]],
    [3, [1, 2, 4, 8]],
    [4, [8, 16]],
    [6, [8, 16]],
  ]);
  return allowed.get(colorType)?.includes(bitDepth) ?? false;
}

function inspectCandidateJpeg(
  bytes: Buffer,
): { mediaType: "image/jpeg"; width: number; height: number } | null {
  if (bytes.length < 14 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    return null;
  }
  let offset = 2;
  let dimensions: { width: number; height: number } | null = null;
  let sawScan = false;
  while (offset < bytes.length) {
    if (bytes[offset] !== 0xff) return null;
    while (bytes[offset] === 0xff) offset += 1;
    const marker = bytes[offset];
    offset += 1;
    if (marker === undefined || marker === 0x00 || marker === 0xd8) return null;
    if (marker === 0xd9) {
      return dimensions !== null && sawScan && offset === bytes.length
        ? { mediaType: "image/jpeg", ...dimensions }
        : null;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (offset + 2 > bytes.length) return null;
    const segmentLength = bytes.readUInt16BE(offset);
    if (segmentLength < 2 || offset + segmentLength > bytes.length) return null;
    const segmentData = offset + 2;
    if (candidateJpegMarkerIsStartOfFrame(marker)) {
      if (segmentLength < 8 || dimensions !== null) return null;
      const height = bytes.readUInt16BE(segmentData + 1);
      const width = bytes.readUInt16BE(segmentData + 3);
      const components = bytes[segmentData + 5] ?? 0;
      if (
        !validCandidateImageDimensions(width, height) ||
        components < 1 ||
        components > 4 ||
        segmentLength !== 8 + 3 * components
      ) {
        return null;
      }
      dimensions = { width, height };
    }
    if (marker === 0xda) {
      const scanComponents = bytes[segmentData];
      if (
        scanComponents === undefined ||
        scanComponents < 1 ||
        scanComponents > 4 ||
        segmentLength !== 6 + 2 * scanComponents
      ) {
        return null;
      }
    }
    offset += segmentLength;
    if (marker !== 0xda) continue;
    sawScan = true;
    let foundMarker = false;
    while (offset < bytes.length) {
      if (bytes[offset] !== 0xff) {
        offset += 1;
        continue;
      }
      const scanMarkerStart = offset;
      while (bytes[offset] === 0xff) offset += 1;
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
    if (!foundMarker) return null;
  }
  return null;
}

function candidateJpegMarkerIsStartOfFrame(marker: number): boolean {
  return (
    marker >= 0xc0 &&
    marker <= 0xcf &&
    ![0xc4, 0xc8, 0xcc].includes(marker)
  );
}

function inspectCandidateWebp(
  bytes: Buffer,
): { mediaType: "image/webp"; width: number; height: number } | null {
  if (
    bytes.length < 30 ||
    bytes.subarray(0, 4).toString("ascii") !== "RIFF" ||
    bytes.subarray(8, 12).toString("ascii") !== "WEBP" ||
    bytes.readUInt32LE(4) !== bytes.length - 8
  ) {
    return null;
  }
  let offset = 12;
  let dimensions: { width: number; height: number } | null = null;
  let sawImageData = false;
  while (offset < bytes.length) {
    if (offset + 8 > bytes.length) return null;
    const type = bytes.subarray(offset, offset + 4).toString("ascii");
    const size = bytes.readUInt32LE(offset + 4);
    const dataStart = offset + 8;
    const dataEnd = dataStart + size;
    const chunkEnd = dataEnd + (size % 2);
    if (dataEnd < dataStart || chunkEnd > bytes.length) return null;
    let next: { width: number; height: number } | null = null;
    if (type === "VP8 ") {
      next = candidateVp8Dimensions(bytes.subarray(dataStart, dataEnd));
      if (next === null) return null;
      sawImageData = true;
    } else if (type === "VP8L") {
      next = candidateVp8lDimensions(bytes.subarray(dataStart, dataEnd));
      if (next === null) return null;
      sawImageData = true;
    } else if (type === "VP8X") {
      if (size !== 10) return null;
      next = {
        width: 1 + candidateReadUInt24LE(bytes, dataStart + 4),
        height: 1 + candidateReadUInt24LE(bytes, dataStart + 7),
      };
    }
    if (
      next !== null &&
      (!validCandidateImageDimensions(next.width, next.height) ||
        (dimensions !== null &&
          (dimensions.width !== next.width ||
            dimensions.height !== next.height)))
    ) {
      return null;
    }
    if (next !== null) dimensions = next;
    offset = chunkEnd;
  }
  return offset === bytes.length && sawImageData && dimensions !== null
    ? { mediaType: "image/webp", ...dimensions }
    : null;
}

function candidateVp8Dimensions(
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

function candidateVp8lDimensions(
  bytes: Buffer,
): { width: number; height: number } | null {
  if (bytes.length < 5 || bytes[0] !== 0x2f) return null;
  return {
    width: 1 + bytes[1]! + ((bytes[2]! & 0x3f) << 8),
    height:
      1 + (bytes[2]! >> 6) + (bytes[3]! << 2) + ((bytes[4]! & 0x0f) << 10),
  };
}

function candidateReadUInt24LE(bytes: Buffer, offset: number): number {
  return (
    bytes[offset]! + (bytes[offset + 1]! << 8) + (bytes[offset + 2]! << 16)
  );
}

function validCandidateImageDimensions(width: number, height: number): boolean {
  return (
    Number.isSafeInteger(width) &&
    Number.isSafeInteger(height) &&
    width > 0 &&
    height > 0 &&
    width <= CANDIDATE_IMAGE_CONTRACT_LIMITS.imageDimensionPixels &&
    height <= CANDIDATE_IMAGE_CONTRACT_LIMITS.imageDimensionPixels &&
    width * height <= CANDIDATE_IMAGE_CONTRACT_LIMITS.imageAreaPixels
  );
}

const candidateImageCrcTable = Uint32Array.from(
  { length: 256 },
  (_, value) => {
    let crc = value;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
    return crc >>> 0;
  },
);

function candidateImageCrc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc =
      (crc >>> 8) ^ candidateImageCrcTable[(crc ^ byte) & 0xff]!;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
