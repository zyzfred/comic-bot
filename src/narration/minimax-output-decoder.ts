import { inflateRawSync } from "node:zlib";

import {
  NarrationAdapterProblem,
  validateNarrationArtifact,
  type NarrationDownloadedArtifact,
  type NarrationSentenceTiming
} from "./narration-adapter";
import type { MiniMaxDownloadedOutput } from "./minimax-narration-adapter";

const maximumSupportedBytes = 64 * 1024 * 1024;
const maximumZipEntries = 16;
const maximumTarEntries = 16;
const maximumSidecarBytes = 16 * 1024 * 1024;
const maximumSentenceCount = 50_000;
const zipLocalHeaderSignature = 0x04034b50;
const zipCentralHeaderSignature = 0x02014b50;
const zipEndSignature = 0x06054b50;
const tarBlockSize = 512;

interface DecodedBundleEntry {
  name: string;
  bytes: Uint8Array;
  directory: boolean;
}

interface ParsedMp3 {
  durationMilliseconds: number;
  sampleRateHz: number;
  channels: 1 | 2;
  maximumFrameDurationMilliseconds: number;
}

interface MiniMaxExtraMetadata {
  audio_length: number;
  audio_sample_rate: number;
  audio_channel?: 1 | 2;
  audio_format?: "mp3";
  audio_size: number;
}

export async function decodeMiniMaxDownloadedOutput(
  output: MiniMaxDownloadedOutput
): Promise<NarrationDownloadedArtifact> {
  try {
    return decodeOutput(output);
  } catch {
    throw new NarrationAdapterProblem(
      "narration.artifact_invalid",
      false
    );
  }
}

function decodeOutput(
  output: MiniMaxDownloadedOutput
): NarrationDownloadedArtifact {
  if (
    !(output.bytes instanceof Uint8Array) ||
    output.bytes.byteLength === 0 ||
    !Number.isSafeInteger(output.maximumOutputBytes) ||
    output.maximumOutputBytes <= 0 ||
    output.maximumOutputBytes > maximumSupportedBytes ||
    output.bytes.byteLength > output.maximumOutputBytes ||
    (output.contentType !== null && typeof output.contentType !== "string")
  ) {
    throw new Error("Invalid downloaded output.");
  }
  const contentType = normalizeContentType(output.contentType);
  if (startsWithUInt32(output.bytes, zipLocalHeaderSignature)) {
    if (!isAllowedZipContentType(contentType)) {
      throw new Error("Unexpected ZIP media type.");
    }
    return decodeZipBundle(output.bytes, output.maximumOutputBytes);
  }
  if (isUstarTar(output.bytes)) {
    if (!isAllowedTarContentType(contentType)) {
      throw new Error("Unexpected TAR media type.");
    }
    return decodeTarBundle(output.bytes, output.maximumOutputBytes);
  }
  if (!isAllowedMp3ContentType(contentType)) {
    throw new Error("Unexpected audio media type.");
  }
  const audioBytes = byteView(output.bytes);
  const audio = parseMp3(audioBytes);
  return validateNarrationArtifact(
    {
      audioBytes,
      mediaType: "audio/mpeg",
      durationMilliseconds: audio.durationMilliseconds,
      sampleRateHz: audio.sampleRateHz,
      channels: audio.channels,
      // The official API may return raw audio, but a raw MP3 contains no
      // documented sentence sidecar. The formal lock path still requires
      // timings and therefore fails closed until a real provider fixture
      // proves an embedded timing representation.
      sentenceTimings: []
    },
    { requireSentenceTimings: false, cloneAudioBytes: false }
  );
}

function decodeZipBundle(
  bytes: Uint8Array,
  maximumOutputBytes: number
): NarrationDownloadedArtifact {
  return decodeBundleEntries(
    extractZipEntries(bytes, maximumOutputBytes).filter(
      ({ directory }) => !directory
    ),
  );
}

function decodeTarBundle(
  bytes: Uint8Array,
  maximumOutputBytes: number,
): NarrationDownloadedArtifact {
  return decodeBundleEntries(
    extractTarEntries(bytes, maximumOutputBytes).filter(
      ({ directory }) => !directory,
    ),
  );
}

function decodeBundleEntries(
  entries: readonly DecodedBundleEntry[],
): NarrationDownloadedArtifact {
  if (entries.length !== 3) {
    throw new Error("Unexpected MiniMax bundle entry count.");
  }
  // MiniMax documents the three output roles for one TXT input. Its regional
  // endpoints may deliver the same three-role bundle as ZIP or POSIX TAR.
  const audioEntries = entries.filter(({ name }) =>
    name.toLowerCase().endsWith(".mp3")
  );
  const subtitleEntries = entries.filter(({ name }) =>
    isMiniMaxSubtitleEntry(name),
  );
  const metadataEntries = entries.filter(({ name }) =>
    isMiniMaxMetadataEntry(name),
  );
  if (
    audioEntries.length !== 1 ||
    subtitleEntries.length !== 1 ||
    metadataEntries.length !== 1
  ) {
    throw new Error("MiniMax bundle is ambiguous.");
  }
  const audioEntry = audioEntries[0]!;
  const subtitleEntry = subtitleEntries[0]!;
  const metadataEntry = metadataEntries[0]!;
  const directory = directoryName(audioEntry.name);
  if (
    directoryName(subtitleEntry.name) !== directory ||
    directoryName(metadataEntry.name) !== directory
  ) {
    throw new Error("MiniMax bundle sidecars do not share one directory.");
  }
  if (
    subtitleEntry.bytes.byteLength > maximumSidecarBytes ||
    metadataEntry.bytes.byteLength > maximumSidecarBytes
  ) {
    throw new Error("MiniMax sidecar is too large.");
  }

  const audioBytes = audioEntry.bytes;
  const audio = parseMp3(audioBytes);
  const metadata = parseExtraMetadata(metadataEntry.bytes);
  validateExtraMetadata(metadata, audio, audioBytes.byteLength);
  const sentenceTimings = parseMiniMaxSubtitleSidecar(
    subtitleEntry.bytes,
    audio.durationMilliseconds
  );
  return validateNarrationArtifact(
    {
      audioBytes,
      mediaType: "audio/mpeg",
      durationMilliseconds: audio.durationMilliseconds,
      sampleRateHz: audio.sampleRateHz,
      channels: audio.channels,
      sentenceTimings
    },
    { requireSentenceTimings: true, cloneAudioBytes: false }
  );
}

function isMiniMaxSubtitleEntry(name: string): boolean {
  const normalized = name.toLowerCase();
  return normalized.endsWith(".srt") || normalized.endsWith(".titles");
}

function isMiniMaxMetadataEntry(name: string): boolean {
  const normalized = name.toLowerCase();
  return normalized.endsWith(".json") || normalized.endsWith(".extra");
}

function extractZipEntries(
  bytes: Uint8Array,
  maximumOutputBytes: number
): DecodedBundleEntry[] {
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const endOffset = findZipEnd(buffer);
  requireRange(buffer, endOffset, 22);
  const diskNumber = buffer.readUInt16LE(endOffset + 4);
  const centralDisk = buffer.readUInt16LE(endOffset + 6);
  const diskEntryCount = buffer.readUInt16LE(endOffset + 8);
  const entryCount = buffer.readUInt16LE(endOffset + 10);
  const centralSize = buffer.readUInt32LE(endOffset + 12);
  const centralOffset = buffer.readUInt32LE(endOffset + 16);
  const commentLength = buffer.readUInt16LE(endOffset + 20);
  if (
    diskNumber !== 0 ||
    centralDisk !== 0 ||
    diskEntryCount !== entryCount ||
    entryCount === 0 ||
    entryCount > maximumZipEntries ||
    endOffset + 22 + commentLength !== buffer.byteLength ||
    centralOffset + centralSize !== endOffset ||
    centralOffset > endOffset
  ) {
    throw new Error("Unsupported ZIP structure.");
  }

  const entries: DecodedBundleEntry[] = [];
  const canonicalNames = new Set<string>();
  const occupiedLocalRanges: Array<{ start: number; end: number }> = [];
  let totalExpandedBytes = 0;
  let cursor = centralOffset;
  for (let index = 0; index < entryCount; index += 1) {
    requireRange(buffer, cursor, 46);
    if (buffer.readUInt32LE(cursor) !== zipCentralHeaderSignature) {
      throw new Error("Invalid ZIP central directory.");
    }
    const versionMadeBy = buffer.readUInt16LE(cursor + 4);
    const versionNeeded = buffer.readUInt16LE(cursor + 6);
    const flags = buffer.readUInt16LE(cursor + 8);
    const compressionMethod = buffer.readUInt16LE(cursor + 10);
    const expectedCrc = buffer.readUInt32LE(cursor + 16);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const expandedSize = buffer.readUInt32LE(cursor + 24);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const entryCommentLength = buffer.readUInt16LE(cursor + 32);
    const startDisk = buffer.readUInt16LE(cursor + 34);
    const externalAttributes = buffer.readUInt32LE(cursor + 38);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    const centralEntryLength =
      46 + nameLength + extraLength + entryCommentLength;
    requireRange(buffer, cursor, centralEntryLength);
    if (
      versionNeeded > 20 ||
      startDisk !== 0 ||
      compressedSize === 0xffffffff ||
      expandedSize === 0xffffffff ||
      localOffset === 0xffffffff ||
      !isAllowedZipFlags(flags) ||
      (compressionMethod !== 0 && compressionMethod !== 8) ||
      isUnixSymbolicLink(versionMadeBy, externalAttributes)
    ) {
      throw new Error("Unsupported ZIP entry.");
    }
    const name = decodeZipName(
      buffer.subarray(cursor + 46, cursor + 46 + nameLength),
      flags
    );
    const directory = name.endsWith("/");
    assertSafeArchivePath(name, directory);
    const canonicalName = name.normalize("NFC").toLowerCase();
    if (canonicalNames.has(canonicalName)) {
      throw new Error("Duplicate ZIP entry.");
    }
    canonicalNames.add(canonicalName);
    totalExpandedBytes += expandedSize;
    if (
      !Number.isSafeInteger(totalExpandedBytes) ||
      totalExpandedBytes > maximumOutputBytes ||
      (directory && expandedSize !== 0)
    ) {
      throw new Error("ZIP expansion exceeds its bound.");
    }

    const extracted = extractLocalEntry(buffer, {
      name,
      flags,
      compressionMethod,
      expectedCrc,
      compressedSize,
      expandedSize,
      localOffset,
      centralOffset,
      maximumOutputBytes,
      occupiedLocalRanges
    });
    entries.push({ name, bytes: extracted, directory });
    cursor += centralEntryLength;
  }
  if (cursor !== endOffset) {
    throw new Error("ZIP central directory length mismatch.");
  }
  return entries;
}

function extractTarEntries(
  bytes: Uint8Array,
  maximumOutputBytes: number,
): DecodedBundleEntry[] {
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (
    buffer.byteLength < tarBlockSize * 2 ||
    buffer.byteLength % tarBlockSize !== 0
  ) {
    throw new Error("TAR archive has an invalid length.");
  }
  const entries: DecodedBundleEntry[] = [];
  const canonicalNames = new Set<string>();
  let totalExpandedBytes = 0;
  let cursor = 0;
  while (cursor < buffer.byteLength) {
    const header = buffer.subarray(cursor, cursor + tarBlockSize);
    if (header.every((byte) => byte === 0)) {
      const secondEnd = cursor + tarBlockSize * 2;
      if (
        secondEnd > buffer.byteLength ||
        !buffer.subarray(cursor + tarBlockSize, secondEnd).every(
          (byte) => byte === 0,
        ) ||
        !buffer.subarray(secondEnd).every((byte) => byte === 0)
      ) {
        throw new Error("TAR archive has an invalid end marker.");
      }
      return entries;
    }
    if (entries.length >= maximumTarEntries || !isUstarTarHeader(header)) {
      throw new Error("Unsupported TAR entry.");
    }
    assertTarChecksum(header);
    const name = tarEntryName(header);
    const type = header[156]!;
    const directory = type === 0x35;
    if ((type !== 0 && type !== 0x30 && !directory) || (directory && !name.endsWith("/"))) {
      throw new Error("Unsupported TAR entry type.");
    }
    const size = parseTarOctal(header.subarray(124, 136));
    if (directory && size !== 0) {
      throw new Error("TAR directory has data.");
    }
    assertSafeArchivePath(name, directory);
    const canonicalName = name.normalize("NFC").toLowerCase();
    if (canonicalNames.has(canonicalName)) {
      throw new Error("Duplicate TAR entry.");
    }
    canonicalNames.add(canonicalName);
    totalExpandedBytes += size;
    if (
      !Number.isSafeInteger(totalExpandedBytes) ||
      totalExpandedBytes > maximumOutputBytes
    ) {
      throw new Error("TAR expansion exceeds its bound.");
    }
    const dataOffset = cursor + tarBlockSize;
    const paddedSize = Math.ceil(size / tarBlockSize) * tarBlockSize;
    requireRange(buffer, dataOffset, paddedSize);
    entries.push({
      name,
      bytes: byteView(buffer.subarray(dataOffset, dataOffset + size)),
      directory,
    });
    cursor = dataOffset + paddedSize;
  }
  throw new Error("TAR archive has no end marker.");
}

function tarEntryName(header: Buffer): string {
  const name = readTarString(header.subarray(0, 100));
  const prefix = readTarString(header.subarray(345, 500));
  if (name.length === 0) {
    throw new Error("TAR entry name is empty.");
  }
  return prefix.length === 0 ? name : `${prefix}/${name}`;
}

function readTarString(bytes: Uint8Array): string {
  const terminator = bytes.indexOf(0);
  const value = terminator < 0 ? bytes : bytes.subarray(0, terminator);
  const remainder = terminator < 0 ? Uint8Array.of() : bytes.subarray(terminator + 1);
  if (remainder.some((byte) => byte !== 0 && byte !== 0x20)) {
    throw new Error("TAR text field is invalid.");
  }
  return value.byteLength === 0 ? "" : decodeUtf8(value);
}

function parseTarOctal(bytes: Uint8Array): number {
  const end = bytes.findIndex((byte) => byte === 0 || byte === 0x20);
  const value = end < 0 ? bytes : bytes.subarray(0, end);
  const remainder = end < 0 ? Uint8Array.of() : bytes.subarray(end + 1);
  if (
    value.byteLength === 0 ||
    !value.every((byte) => byte >= 0x30 && byte <= 0x37) ||
    remainder.some((byte) => byte !== 0 && byte !== 0x20)
  ) {
    throw new Error("TAR octal field is invalid.");
  }
  const parsed = Number.parseInt(Buffer.from(value).toString("ascii"), 8);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new Error("TAR octal value is invalid.");
  }
  return parsed;
}

function assertTarChecksum(header: Buffer): void {
  const expected = parseTarOctal(header.subarray(148, 156));
  let actual = 0;
  for (let index = 0; index < header.byteLength; index += 1) {
    actual += index >= 148 && index < 156 ? 0x20 : header[index]!;
  }
  if (actual !== expected) {
    throw new Error("TAR checksum is invalid.");
  }
}

interface LocalEntryInput {
  name: string;
  flags: number;
  compressionMethod: number;
  expectedCrc: number;
  compressedSize: number;
  expandedSize: number;
  localOffset: number;
  centralOffset: number;
  maximumOutputBytes: number;
  occupiedLocalRanges: Array<{ start: number; end: number }>;
}

function extractLocalEntry(
  buffer: Buffer,
  input: LocalEntryInput
): Uint8Array {
  requireRange(buffer, input.localOffset, 30);
  if (buffer.readUInt32LE(input.localOffset) !== zipLocalHeaderSignature) {
    throw new Error("Invalid ZIP local header.");
  }
  const localFlags = buffer.readUInt16LE(input.localOffset + 6);
  const localMethod = buffer.readUInt16LE(input.localOffset + 8);
  const localCrc = buffer.readUInt32LE(input.localOffset + 14);
  const localCompressedSize = buffer.readUInt32LE(input.localOffset + 18);
  const localExpandedSize = buffer.readUInt32LE(input.localOffset + 22);
  const localNameLength = buffer.readUInt16LE(input.localOffset + 26);
  const localExtraLength = buffer.readUInt16LE(input.localOffset + 28);
  const dataOffset =
    input.localOffset + 30 + localNameLength + localExtraLength;
  const dataEnd = dataOffset + input.compressedSize;
  requireRange(
    buffer,
    input.localOffset,
    30 + localNameLength + localExtraLength + input.compressedSize
  );
  if (
    dataEnd > input.centralOffset ||
    localFlags !== input.flags ||
    localMethod !== input.compressionMethod ||
    ((input.flags & 0x0008) === 0
      ? localCrc !== input.expectedCrc ||
        localCompressedSize !== input.compressedSize ||
        localExpandedSize !== input.expandedSize
      : (localCrc !== 0 && localCrc !== input.expectedCrc) ||
        (localCompressedSize !== 0 &&
          localCompressedSize !== input.compressedSize) ||
        (localExpandedSize !== 0 &&
          localExpandedSize !== input.expandedSize))
  ) {
    throw new Error("ZIP local header does not match central directory.");
  }
  const localName = decodeZipName(
    buffer.subarray(
      input.localOffset + 30,
      input.localOffset + 30 + localNameLength
    ),
    input.flags
  );
  if (localName !== input.name) {
    throw new Error("ZIP entry name mismatch.");
  }
  const occupiedEnd =
    (input.flags & 0x0008) === 0
      ? dataEnd
      : validateZipDataDescriptor(buffer, dataEnd, input);
  if (occupiedEnd > input.centralOffset) {
    throw new Error("ZIP data descriptor overlaps the central directory.");
  }
  for (const range of input.occupiedLocalRanges) {
    if (input.localOffset < range.end && occupiedEnd > range.start) {
      throw new Error("Overlapping ZIP entries.");
    }
  }
  input.occupiedLocalRanges.push({
    start: input.localOffset,
    end: occupiedEnd
  });

  const compressed = buffer.subarray(dataOffset, dataEnd);
  let expanded: Buffer;
  if (input.compressionMethod === 0) {
    if (input.compressedSize !== input.expandedSize) {
      throw new Error("Stored ZIP size mismatch.");
    }
    expanded = compressed;
  } else {
    expanded = inflateRawSync(compressed, {
      maxOutputLength: Math.min(
        input.maximumOutputBytes,
        input.expandedSize + 1
      )
    });
  }
  if (
    expanded.byteLength !== input.expandedSize ||
    crc32(expanded) !== input.expectedCrc
  ) {
    throw new Error("ZIP entry integrity check failed.");
  }
  return byteView(expanded);
}

function byteView(bytes: Uint8Array): Uint8Array {
  return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function validateZipDataDescriptor(
  buffer: Buffer,
  offset: number,
  input: LocalEntryInput
): number {
  requireRange(buffer, offset, 12);
  const hasSignature = buffer.readUInt32LE(offset) === 0x08074b50;
  const valueOffset = hasSignature ? offset + 4 : offset;
  requireRange(buffer, valueOffset, 12);
  if (
    buffer.readUInt32LE(valueOffset) !== input.expectedCrc ||
    buffer.readUInt32LE(valueOffset + 4) !== input.compressedSize ||
    buffer.readUInt32LE(valueOffset + 8) !== input.expandedSize
  ) {
    throw new Error("ZIP data descriptor is invalid.");
  }
  return valueOffset + 12;
}

function parseMp3(bytes: Uint8Array): ParsedMp3 {
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let cursor = skipId3v2(buffer);
  let audioEnd = buffer.byteLength;
  if (
    audioEnd - cursor >= 128 &&
    buffer.subarray(audioEnd - 128, audioEnd - 125).toString("ascii") === "TAG"
  ) {
    audioEnd -= 128;
  }
  let sampleRateHz: number | null = null;
  let channels: 1 | 2 | null = null;
  let totalSamples = 0;
  let frameCount = 0;
  let maximumFrameDurationMilliseconds = 0;
  while (cursor < audioEnd) {
    requireRange(buffer, cursor, 4, audioEnd);
    const first = buffer[cursor]!;
    const second = buffer[cursor + 1]!;
    const third = buffer[cursor + 2]!;
    const fourth = buffer[cursor + 3]!;
    if (first !== 0xff || (second & 0xe0) !== 0xe0) {
      throw new Error("Invalid MP3 frame sync.");
    }
    const versionBits = (second >> 3) & 0x03;
    const layerBits = (second >> 1) & 0x03;
    const bitrateIndex = (third >> 4) & 0x0f;
    const sampleRateIndex = (third >> 2) & 0x03;
    const padding = (third >> 1) & 0x01;
    if (
      versionBits === 1 ||
      layerBits !== 1 ||
      bitrateIndex === 0 ||
      bitrateIndex === 15 ||
      sampleRateIndex === 3
    ) {
      throw new Error("Unsupported MP3 frame.");
    }
    const version = versionBits === 3 ? 1 : versionBits === 2 ? 2 : 2.5;
    const baseSampleRates = [44_100, 48_000, 32_000] as const;
    const frameSampleRate = Math.round(
      baseSampleRates[sampleRateIndex]! /
        (version === 1 ? 1 : version === 2 ? 2 : 4)
    );
    const mpeg1Layer3Bitrates = [
      0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256,
      320
    ] as const;
    const mpeg2Layer3Bitrates = [
      0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160
    ] as const;
    const bitrateKilobits =
      (version === 1 ? mpeg1Layer3Bitrates : mpeg2Layer3Bitrates)[
        bitrateIndex
      ]!;
    const samplesPerFrame = version === 1 ? 1_152 : 576;
    const frameLength =
      Math.floor(
        ((version === 1 ? 144 : 72) * bitrateKilobits * 1_000) /
          frameSampleRate
      ) + padding;
    if (frameLength <= 4 || cursor + frameLength > audioEnd) {
      throw new Error("Truncated MP3 frame.");
    }
    const frameChannels: 1 | 2 = (fourth >> 6) === 3 ? 1 : 2;
    if (
      (sampleRateHz !== null && sampleRateHz !== frameSampleRate) ||
      (channels !== null && channels !== frameChannels)
    ) {
      throw new Error("Inconsistent MP3 stream parameters.");
    }
    sampleRateHz = frameSampleRate;
    channels = frameChannels;
    totalSamples += samplesPerFrame;
    maximumFrameDurationMilliseconds = Math.max(
      maximumFrameDurationMilliseconds,
      Math.ceil((samplesPerFrame / frameSampleRate) * 1_000)
    );
    frameCount += 1;
    cursor += frameLength;
  }
  if (
    frameCount < 2 ||
    sampleRateHz === null ||
    channels === null ||
    cursor !== audioEnd
  ) {
    throw new Error("MP3 stream is incomplete.");
  }
  const durationMilliseconds = Math.round(
    (totalSamples / sampleRateHz) * 1_000
  );
  if (!Number.isSafeInteger(durationMilliseconds) || durationMilliseconds <= 0) {
    throw new Error("MP3 duration is invalid.");
  }
  return {
    durationMilliseconds,
    sampleRateHz,
    channels,
    maximumFrameDurationMilliseconds
  };
}

function skipId3v2(buffer: Buffer): number {
  if (
    buffer.byteLength < 3 ||
    buffer.subarray(0, 3).toString("ascii") !== "ID3"
  ) {
    return 0;
  }
  requireRange(buffer, 0, 10);
  const majorVersion = buffer[3]!;
  const flags = buffer[5]!;
  if (majorVersion < 2 || majorVersion > 4) {
    throw new Error("Unsupported ID3 version.");
  }
  const sizeBytes = buffer.subarray(6, 10);
  if (sizeBytes.some((byte) => (byte & 0x80) !== 0)) {
    throw new Error("Invalid ID3 size.");
  }
  const tagSize =
    (sizeBytes[0]! << 21) |
    (sizeBytes[1]! << 14) |
    (sizeBytes[2]! << 7) |
    sizeBytes[3]!;
  const footerSize = majorVersion === 4 && (flags & 0x10) !== 0 ? 10 : 0;
  const end = 10 + tagSize + footerSize;
  if (end >= buffer.byteLength) {
    throw new Error("Truncated ID3 tag.");
  }
  return end;
}

function parseExtraMetadata(bytes: Uint8Array): MiniMaxExtraMetadata {
  const value: unknown = JSON.parse(decodeUtf8(bytes));
  if (!isRecord(value)) {
    throw new Error("MiniMax extra metadata is invalid.");
  }
  const allowedKeys = new Set([
    "audio_length",
    "audio_sample_rate",
    "audio_channel",
    "audio_format",
    "audio_size",
    "bitrate",
    "vol",
    "word_count",
    "invisible_character_ratio",
    "usage_characters"
  ]);
  if (Object.keys(value).some((key) => !allowedKeys.has(key))) {
    throw new Error("MiniMax extra metadata contains unknown fields.");
  }
  if (
    !isPositiveSafeInteger(value.audio_length) ||
    !isPositiveSafeInteger(value.audio_sample_rate) ||
    (value.audio_channel !== undefined &&
      value.audio_channel !== 1 &&
      value.audio_channel !== 2) ||
    (value.audio_format !== undefined && value.audio_format !== "mp3") ||
    !isPositiveSafeInteger(value.audio_size) ||
    (value.bitrate !== undefined && !isPositiveSafeInteger(value.bitrate)) ||
    (value.vol !== undefined &&
      (typeof value.vol !== "number" ||
        !Number.isFinite(value.vol) ||
        value.vol < 0 ||
        value.vol > 10)) ||
    (value.word_count !== undefined && !isNonNegativeSafeInteger(value.word_count)) ||
    (value.usage_characters !== undefined &&
      !isNonNegativeSafeInteger(value.usage_characters)) ||
    (value.invisible_character_ratio !== undefined &&
      (typeof value.invisible_character_ratio !== "number" ||
        !Number.isFinite(value.invisible_character_ratio) ||
        value.invisible_character_ratio < 0 ||
        value.invisible_character_ratio > 1))
  ) {
    throw new Error("MiniMax extra metadata values are invalid.");
  }
  return {
    audio_length: value.audio_length,
    audio_sample_rate: value.audio_sample_rate,
    audio_size: value.audio_size,
    ...(value.audio_channel === undefined
      ? {}
      : { audio_channel: value.audio_channel }),
    ...(value.audio_format === undefined
      ? {}
      : { audio_format: value.audio_format }),
  };
}

function validateExtraMetadata(
  metadata: MiniMaxExtraMetadata,
  audio: ParsedMp3,
  byteLength: number
): void {
  if (
    (metadata.audio_format !== undefined && metadata.audio_format !== "mp3") ||
    metadata.audio_size !== byteLength ||
    metadata.audio_sample_rate !== audio.sampleRateHz ||
    (metadata.audio_channel !== undefined &&
      metadata.audio_channel !== audio.channels) ||
    Math.abs(metadata.audio_length - audio.durationMilliseconds) >
      audio.maximumFrameDurationMilliseconds
  ) {
    throw new Error("MiniMax metadata does not match decoded audio.");
  }
}

function parseMiniMaxSubtitleSidecar(
  bytes: Uint8Array,
  durationMilliseconds: number,
): NarrationSentenceTiming[] {
  const text = decodeUtf8(bytes);
  if (text.replace(/^\ufeff/u, "").trimStart().startsWith("[")) {
    return parseMiniMaxTitlesJson(text, durationMilliseconds);
  }
  return parseSrtText(text, durationMilliseconds);
}

function parseSrtText(
  decodedText: string,
  durationMilliseconds: number
): NarrationSentenceTiming[] {
  let text = decodedText;
  if (text.startsWith("\ufeff")) {
    text = text.slice(1);
  }
  text = text.replace(/\r\n?/gu, "\n").trim();
  if (
    text.length === 0 ||
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(text)
  ) {
    throw new Error("Subtitle text is invalid.");
  }
  const blocks = text.split(/\n{2,}/u);
  if (blocks.length === 0 || blocks.length > maximumSentenceCount) {
    throw new Error("Subtitle count is invalid.");
  }
  const timings: NarrationSentenceTiming[] = [];
  let previousEnd = 0;
  for (const [offset, block] of blocks.entries()) {
    const lines = block.split("\n");
    const index = offset + 1;
    if (lines.length < 3 || lines[0] !== String(index)) {
      throw new Error("Subtitle index is invalid.");
    }
    const match =
      /^(\d{2,3}):(\d{2}):(\d{2}),(\d{3}) --> (\d{2,3}):(\d{2}):(\d{2}),(\d{3})$/u.exec(
        lines[1]!
      );
    if (match === null) {
      throw new Error("Subtitle timestamp is invalid.");
    }
    const startMilliseconds = srtTimestampToMilliseconds(match, 1);
    const endMilliseconds = srtTimestampToMilliseconds(match, 5);
    const sentenceText = lines.slice(2).join("\n").trim();
    if (
      sentenceText.length === 0 ||
      sentenceText.length > 50_000 ||
      startMilliseconds < previousEnd ||
      endMilliseconds <= startMilliseconds ||
      endMilliseconds > durationMilliseconds
    ) {
      throw new Error("Subtitle timing is invalid.");
    }
    timings.push({
      id: `sentence_${String(index).padStart(6, "0")}`,
      text: sentenceText,
      startMilliseconds,
      endMilliseconds
    });
    previousEnd = endMilliseconds;
  }
  return timings;
}

function parseMiniMaxTitlesJson(
  decodedText: string,
  durationMilliseconds: number,
): NarrationSentenceTiming[] {
  const value: unknown = JSON.parse(decodedText.replace(/^\ufeff/u, ""));
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    value.length > maximumSentenceCount
  ) {
    throw new Error("MiniMax title count is invalid.");
  }
  const allowedKeys = new Set([
    "pronounce_text",
    "pronounce_text_begin",
    "pronounce_text_end",
    "text",
    "text_begin",
    "text_end",
    "time_begin",
    "time_end",
  ]);
  const timings: NarrationSentenceTiming[] = [];
  let previousEnd = 0;
  for (const [offset, entry] of value.entries()) {
    if (
      !isRecord(entry) ||
      Object.keys(entry).some((key) => !allowedKeys.has(key)) ||
      !isValidSubtitleText(entry.text) ||
      !isFiniteSubtitleTime(entry.time_begin) ||
      !isFiniteSubtitleTime(entry.time_end)
    ) {
      throw new Error("MiniMax title is invalid.");
    }
    const startMilliseconds = Math.round(entry.time_begin);
    const endMilliseconds = Math.round(entry.time_end);
    if (
      !Number.isSafeInteger(startMilliseconds) ||
      !Number.isSafeInteger(endMilliseconds) ||
      startMilliseconds < previousEnd ||
      endMilliseconds <= startMilliseconds ||
      endMilliseconds > durationMilliseconds
    ) {
      throw new Error("MiniMax title timing is invalid.");
    }
    timings.push({
      id: `sentence_${String(offset + 1).padStart(6, "0")}`,
      text: entry.text,
      startMilliseconds,
      endMilliseconds,
    });
    previousEnd = endMilliseconds;
  }
  return timings;
}

function isFiniteSubtitleTime(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isValidSubtitleText(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    value.length <= 50_000 &&
    !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value)
  );
}

function srtTimestampToMilliseconds(
  match: RegExpExecArray,
  offset: number
): number {
  const hours = Number(match[offset]);
  const minutes = Number(match[offset + 1]);
  const seconds = Number(match[offset + 2]);
  const milliseconds = Number(match[offset + 3]);
  const value =
    ((hours * 60 * 60 + minutes * 60 + seconds) * 1_000) + milliseconds;
  if (
    !Number.isSafeInteger(value) ||
    minutes > 59 ||
    seconds > 59 ||
    value < 0
  ) {
    throw new Error("Subtitle timestamp is out of range.");
  }
  return value;
}

function findZipEnd(buffer: Buffer): number {
  const minimum = Math.max(0, buffer.byteLength - 22 - 65_535);
  for (let cursor = buffer.byteLength - 22; cursor >= minimum; cursor -= 1) {
    if (buffer.readUInt32LE(cursor) === zipEndSignature) {
      return cursor;
    }
  }
  throw new Error("ZIP end record is missing.");
}

function decodeZipName(bytes: Uint8Array, flags: number): string {
  if (bytes.byteLength === 0 || bytes.byteLength > 1_024) {
    throw new Error("ZIP entry name is invalid.");
  }
  if ((flags & 0x0800) === 0 && bytes.some((byte) => byte > 0x7f)) {
    throw new Error("Unsupported ZIP filename encoding.");
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

function assertSafeArchivePath(name: string, directory: boolean): void {
  if (
    name.length === 0 ||
    name !== name.normalize("NFC") ||
    name.startsWith("/") ||
    name.includes("\\") ||
    name.includes("\u0000") ||
    /[\u0000-\u001f\u007f]/u.test(name) ||
    /^[A-Za-z]:/u.test(name)
  ) {
    throw new Error("Unsafe archive path.");
  }
  const path = directory ? name.slice(0, -1) : name;
  const segments = path.split("/");
  if (
    segments.length === 0 ||
    segments.some(
      (segment) =>
        segment.length === 0 ||
        segment.length > 255 ||
        segment === "." ||
        segment === ".."
    )
  ) {
    throw new Error("Unsafe archive path segments.");
  }
}

function isAllowedZipFlags(flags: number): boolean {
  const allowedFlags = 0x0800 | 0x0008 | 0x0006;
  return (flags & ~allowedFlags) === 0;
}

function isUnixSymbolicLink(
  versionMadeBy: number,
  externalAttributes: number
): boolean {
  const host = versionMadeBy >> 8;
  const mode = (externalAttributes >>> 16) & 0xffff;
  return host === 3 && (mode & 0xf000) === 0xa000;
}

function directoryName(name: string): string {
  const separator = name.lastIndexOf("/");
  return separator < 0 ? "" : name.slice(0, separator);
}

function requireRange(
  buffer: Buffer,
  offset: number,
  length: number,
  limit = buffer.byteLength
): void {
  if (
    !Number.isSafeInteger(offset) ||
    !Number.isSafeInteger(length) ||
    offset < 0 ||
    length < 0 ||
    offset > limit ||
    length > limit - offset ||
    limit > buffer.byteLength
  ) {
    throw new Error("Binary range is invalid.");
  }
}

function startsWithUInt32(bytes: Uint8Array, value: number): boolean {
  return (
    bytes.byteLength >= 4 &&
    new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0, true) === value
  );
}

function isUstarTar(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= tarBlockSize &&
    isUstarTarHeader(
      Buffer.from(bytes.buffer, bytes.byteOffset, tarBlockSize),
    )
  );
}

function isUstarTarHeader(header: Uint8Array): boolean {
  return (
    header.byteLength === tarBlockSize &&
    (Buffer.from(header.subarray(257, 263)).equals(Buffer.from("ustar\0")) ||
      Buffer.from(header.subarray(257, 263)).equals(Buffer.from("ustar ")))
  );
}

function normalizeContentType(value: string | null): string | null {
  if (value === null) {
    return null;
  }
  const normalized = value.split(";", 1)[0]!.trim().toLowerCase();
  if (normalized.length === 0 || normalized.length > 256) {
    throw new Error("Content type is invalid.");
  }
  return normalized;
}

function isAllowedZipContentType(value: string | null): boolean {
  return (
    value === null ||
    value === "application/zip" ||
    value === "application/x-zip-compressed" ||
    value === "application/octet-stream"
  );
}

function isAllowedTarContentType(value: string | null): boolean {
  return (
    value === null ||
    value === "application/x-tar" ||
    value === "application/tar" ||
    value === "application/x-gtar" ||
    value === "application/octet-stream"
  );
}

function isAllowedMp3ContentType(value: string | null): boolean {
  return (
    value === null ||
    value === "audio/mpeg" ||
    value === "audio/mp3" ||
    value === "application/octet-stream"
  );
}

function decodeUtf8(bytes: Uint8Array): string {
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc = (crc >>> 8) ^ crc32Table[(crc ^ byte) & 0xff]!;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

const crc32Table = Uint32Array.from({ length: 256 }, (_, value) => {
  let crc = value;
  for (let bit = 0; bit < 8; bit += 1) {
    crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return crc >>> 0;
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPositiveSafeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) > 0;
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}
