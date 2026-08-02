import { deflateRawSync } from "node:zlib";

import { describe, expect, it } from "vitest";

import { decodeMiniMaxDownloadedOutput } from "../../src/narration/minimax-output-decoder";

describe("decodeMiniMaxDownloadedOutput", () => {
  it("derives real MP3 metadata from a bounded raw audio response", async () => {
    const audioBytes = fixtureMp3(10);

    await expect(
      decodeMiniMaxDownloadedOutput({
        bytes: audioBytes,
        contentType: "audio/mpeg",
        maximumOutputBytes: 8_192
      })
    ).resolves.toEqual({
      audioBytes,
      mediaType: "audio/mpeg",
      durationMilliseconds: 360,
      sampleRateHz: 32_000,
      channels: 1,
      sentenceTimings: []
    });
  });

  it("decodes the documented single-input ZIP shape into audio and ordered sentence timings", async () => {
    const audioBytes = fixtureMp3(10);
    const bundle = fixtureBundle({ audioBytes });

    await expect(
      decodeMiniMaxDownloadedOutput({
        bytes: bundle,
        contentType: "application/zip",
        maximumOutputBytes: 64 * 1024
      })
    ).resolves.toEqual({
      audioBytes,
      mediaType: "audio/mpeg",
      durationMilliseconds: 360,
      sampleRateHz: 32_000,
      channels: 1,
      sentenceTimings: [
        {
          id: "sentence_000001",
          text: "山门夜雨。",
          startMilliseconds: 0,
          endMilliseconds: 144
        },
        {
          id: "sentence_000002",
          text: "少年归来。",
          startMilliseconds: 180,
          endMilliseconds: 324
        }
      ]
    });
  });

  it("decodes the MiniMax TAR delivery shape into audio and ordered sentence timings", async () => {
    const audioBytes = fixtureMp3(10);
    const bundle = fixtureTarBundle({ audioBytes });

    await expect(
      decodeMiniMaxDownloadedOutput({
        bytes: bundle,
        contentType: "application/x-tar",
        maximumOutputBytes: 64 * 1024,
      }),
    ).resolves.toEqual({
      audioBytes,
      mediaType: "audio/mpeg",
      durationMilliseconds: 360,
      sampleRateHz: 32_000,
      channels: 1,
      sentenceTimings: [
        {
          id: "sentence_000001",
          text: "山门夜雨。",
          startMilliseconds: 0,
          endMilliseconds: 144,
        },
        {
          id: "sentence_000002",
          text: "少年归来。",
          startMilliseconds: 180,
          endMilliseconds: 324,
        },
      ],
    });
  });

  it("decodes the speech-2.8-turbo TAR shape", async () => {
    const audioBytes = fixtureMp3(10);
    const bundle = fixtureTarBundle({
      audioBytes,
      subtitles: JSON.stringify([
        {
          pronounce_text: "山门夜雨。",
          pronounce_text_begin: 0,
          pronounce_text_end: 5,
          text: "山门夜雨。",
          text_begin: 0,
          text_end: 5,
          time_begin: 0,
          time_end: 144.4,
        },
        {
          pronounce_text: "少年归来。",
          pronounce_text_begin: 5,
          pronounce_text_end: 10,
          text: "少年归来。",
          text_begin: 5,
          text_end: 10,
          time_begin: 180.2,
          time_end: 324.4,
        },
      ]),
      metadata: {
        audio_length: 360,
        audio_sample_rate: 32_000,
        audio_size: audioBytes.byteLength,
        bitrate: 128_000,
        vol: 1,
        word_count: 10,
      },
    });

    await expect(
      decodeMiniMaxDownloadedOutput({
        bytes: bundle,
        contentType: "application/x-tar",
        maximumOutputBytes: 64 * 1024,
      }),
    ).resolves.toMatchObject({
      audioBytes,
      durationMilliseconds: 360,
      sampleRateHz: 32_000,
      channels: 1,
      sentenceTimings: [
        {
          id: "sentence_000001",
          text: "山门夜雨。",
          startMilliseconds: 0,
          endMilliseconds: 144,
        },
        {
          id: "sentence_000002",
          text: "少年归来。",
          startMilliseconds: 180,
          endMilliseconds: 324,
        },
      ],
    });
  });

  it.each([
    {
      name: "a traversal entry",
      build: () =>
        buildTar([
          { name: "../narration.mp3", bytes: fixtureMp3(10) },
        ]),
    },
    {
      name: "a checksum mismatch",
      build: () => {
        const bundle = Buffer.from(fixtureTarBundle({ audioBytes: fixtureMp3(10) }));
        bundle[0] = bundle[0]! ^ 1;
        return Uint8Array.from(bundle);
      },
    },
    {
      name: "an unrecognized JSON title field",
      build: () =>
        fixtureTarBundle({
          audioBytes: fixtureMp3(10),
          subtitles: JSON.stringify([
            {
              text: "山门夜雨。",
              time_begin: 0,
              time_end: 144,
              provider_url: "https://provider.invalid",
            },
          ]),
        }),
    },
  ])("fails closed for a TAR with $name", async ({ build }) => {
    await expect(
      decodeMiniMaxDownloadedOutput({
        bytes: build(),
        contentType: "application/x-tar",
        maximumOutputBytes: 64 * 1024,
      }),
    ).rejects.toMatchObject({ code: "narration.artifact_invalid" });
  });

  it.each([
    {
      name: "a traversal entry",
      build: () =>
        fixtureBundle({
          audioName: "../narration.mp3"
        })
    },
    {
      name: "more than one audio file",
      build: () =>
        fixtureBundle({
          additionalEntries: [
            { name: "duplicate.mp3", bytes: fixtureMp3(10) }
          ]
        })
    },
    {
      name: "an extension-spoofed audio file",
      build: () =>
        fixtureBundle({
          audioBytes: Uint8Array.from([0x49, 0x44, 0x33, 0, 0, 0, 0, 0, 0, 0])
        })
    },
    {
      name: "metadata that disagrees with the audio",
      build: () =>
        fixtureBundle({
          metadata: {
            audio_length: 360,
            audio_sample_rate: 44_100,
            audio_channel: 1,
            audio_format: "mp3",
            audio_size: fixtureMp3(10).byteLength
          }
        })
    },
    {
      name: "overlapping sentence timings",
      build: () =>
        fixtureBundle({
          subtitles:
            "1\n00:00:00,000 --> 00:00:00,200\n山门夜雨。\n\n" +
            "2\n00:00:00,180 --> 00:00:00,324\n少年归来。\n"
        })
    }
  ])("fails closed for $name", async ({ build }) => {
    await expect(
      decodeMiniMaxDownloadedOutput({
        bytes: build(),
        contentType: "application/zip",
        maximumOutputBytes: 64 * 1024
      })
    ).rejects.toMatchObject({
      code: "narration.artifact_invalid",
      retryable: false
    });
  });

  it("rejects a compressed bundle whose expanded entries exceed the declared bound", async () => {
    const audioBytes = fixtureMp3(10);
    const oversizedSubtitles =
      "1\n00:00:00,000 --> 00:00:00,144\n" +
      `${"山".repeat(8_000)}\n`;
    const bundle = fixtureBundle({
      audioBytes,
      subtitles: oversizedSubtitles
    });
    expect(bundle.byteLength).toBeLessThan(6_000);

    await expect(
      decodeMiniMaxDownloadedOutput({
        bytes: bundle,
        contentType: "application/zip",
        maximumOutputBytes: 6_000
      })
    ).rejects.toMatchObject({
      code: "narration.artifact_invalid"
    });
  });

  it.each([
    {
      name: "an unknown container",
      bytes: Uint8Array.from([1, 2, 3, 4]),
      contentType: "application/octet-stream"
    },
    {
      name: "a mismatched raw-audio content type",
      bytes: fixtureMp3(10),
      contentType: "application/json"
    },
    {
      name: "an unproven extra metadata field",
      bytes: fixtureBundle({
        metadata: {
          audio_length: 360,
          audio_sample_rate: 32_000,
          audio_channel: 1,
          audio_format: "mp3",
          audio_size: fixtureMp3(10).byteLength,
          download_url: "https://provider.invalid"
        }
      }),
      contentType: "application/zip"
    }
  ])("fails closed for $name", async ({ bytes, contentType }) => {
    await expect(
      decodeMiniMaxDownloadedOutput({
        bytes,
        contentType,
        maximumOutputBytes: 64 * 1024
      })
    ).rejects.toMatchObject({
      code: "narration.artifact_invalid"
    });
  });

  it("verifies ZIP CRC values before parsing provider output", async () => {
    const bundle = fixtureBundle();
    const corrupted = Buffer.from(bundle);
    const centralOffset = corrupted.readUInt32LE(corrupted.byteLength - 6);
    corrupted.writeUInt32LE(0, 14);
    corrupted.writeUInt32LE(0, centralOffset + 16);

    await expect(
      decodeMiniMaxDownloadedOutput({
        bytes: Uint8Array.from(corrupted),
        contentType: "application/zip",
        maximumOutputBytes: 64 * 1024
      })
    ).rejects.toMatchObject({
      code: "narration.artifact_invalid"
    });
  });
});

interface FixtureBundleOptions {
  audioBytes?: Uint8Array;
  audioName?: string;
  subtitles?: string;
  metadata?: Record<string, unknown>;
  additionalEntries?: Array<{ name: string; bytes: Uint8Array }>;
}

function fixtureBundle(options: FixtureBundleOptions = {}): Uint8Array {
  const audioBytes = options.audioBytes ?? fixtureMp3(10);
  const subtitles =
    options.subtitles ??
    "1\n00:00:00,000 --> 00:00:00,144\n山门夜雨。\n\n" +
      "2\n00:00:00,180 --> 00:00:00,324\n少年归来。\n";
  const metadata = options.metadata ?? {
    audio_length: 360,
    audio_sample_rate: 32_000,
    audio_channel: 1,
    audio_format: "mp3",
    audio_size: audioBytes.byteLength,
    bitrate: 128_000,
    usage_characters: 10
  };
  return buildZip([
    {
      name: options.audioName ?? "narration.mp3",
      bytes: audioBytes
    },
    {
      name: "narration.srt",
      bytes: new TextEncoder().encode(subtitles)
    },
    {
      name: "narration.extra.json",
      bytes: new TextEncoder().encode(JSON.stringify(metadata))
    },
    ...(options.additionalEntries ?? [])
  ]);
}

function fixtureMp3(frameCount: number): Uint8Array {
  const frameLength = 576;
  const bytes = new Uint8Array(frameLength * frameCount);
  for (let frame = 0; frame < frameCount; frame += 1) {
    const offset = frame * frameLength;
    bytes.set([0xff, 0xfb, 0x98, 0xc0], offset);
    bytes.fill(frame & 0xff, offset + 4, offset + frameLength);
  }
  return bytes;
}

function buildZip(entries: Array<{ name: string; bytes: Uint8Array }>): Uint8Array {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let localOffset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, "utf8");
    const original = Buffer.from(entry.bytes);
    const compressed = deflateRawSync(original);
    const crc = crc32(original);
    const local = Buffer.alloc(30 + name.byteLength);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.byteLength, 18);
    local.writeUInt32LE(original.byteLength, 22);
    local.writeUInt16LE(name.byteLength, 26);
    name.copy(local, 30);
    localParts.push(local, compressed);

    const central = Buffer.alloc(46 + name.byteLength);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(0x0314, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.byteLength, 20);
    central.writeUInt32LE(original.byteLength, 24);
    central.writeUInt16LE(name.byteLength, 28);
    central.writeUInt32LE((0o100644 << 16) >>> 0, 38);
    central.writeUInt32LE(localOffset, 42);
    name.copy(central, 46);
    centralParts.push(central);
    localOffset += local.byteLength + compressed.byteLength;
  }

  const central = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(central.byteLength, 12);
  end.writeUInt32LE(localOffset, 16);
  return Uint8Array.from(Buffer.concat([...localParts, central, end]));
}

function fixtureTarBundle(options: {
  audioBytes: Uint8Array;
  metadata?: Record<string, unknown>;
  subtitles?: string;
}): Uint8Array {
  const subtitles = options.subtitles ??
    "1\n00:00:00,000 --> 00:00:00,144\n山门夜雨。\n\n" +
    "2\n00:00:00,180 --> 00:00:00,324\n少年归来。\n";
  return buildTar([
    { name: "narration.mp3", bytes: options.audioBytes },
    {
      name: "narration.titles",
      bytes: new TextEncoder().encode(subtitles),
    },
    {
      name: "narration.extra",
      bytes: new TextEncoder().encode(
        JSON.stringify(options.metadata ?? {
          audio_length: 360,
          audio_sample_rate: 32_000,
          audio_channel: 1,
          audio_format: "mp3",
          audio_size: options.audioBytes.byteLength,
          bitrate: 128_000,
          usage_characters: 10,
        }),
      ),
    },
  ]);
}

function buildTar(entries: Array<{ name: string; bytes: Uint8Array }>): Uint8Array {
  const blocks: Buffer[] = [];
  for (const entry of entries) {
    const header = Buffer.alloc(512);
    Buffer.from(entry.name, "utf8").copy(header, 0);
    writeTarOctal(header, 100, 8, 0o644);
    writeTarOctal(header, 108, 8, 0);
    writeTarOctal(header, 116, 8, 0);
    writeTarOctal(header, 124, 12, entry.bytes.byteLength);
    writeTarOctal(header, 136, 12, 0);
    header.fill(0x20, 148, 156);
    header[156] = 0x30;
    header.write("ustar\0", 257, "ascii");
    header.write("00", 263, "ascii");
    writeTarChecksum(header);
    const contents = Buffer.from(entry.bytes);
    const padding = (512 - (contents.byteLength % 512)) % 512;
    blocks.push(header, contents, Buffer.alloc(padding));
  }
  blocks.push(Buffer.alloc(1_024));
  return Uint8Array.from(Buffer.concat(blocks));
}

function writeTarOctal(
  target: Buffer,
  offset: number,
  length: number,
  value: number,
): void {
  const encoded = value.toString(8).padStart(length - 1, "0");
  target.write(`${encoded}\0`, offset, length, "ascii");
}

function writeTarChecksum(header: Buffer): void {
  const checksum = header.reduce((total, byte) => total + byte, 0);
  header.write(`${checksum.toString(8).padStart(6, "0")}\0 `, 148, 8, "ascii");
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
