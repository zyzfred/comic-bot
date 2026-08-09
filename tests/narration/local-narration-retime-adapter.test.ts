import { expect, test } from "vitest";

import { narrationRetimeFfmpegArguments } from "../../src/narration/local-narration-retime-adapter";

test("the local narration retimer uses FFmpeg atempo so speed changes preserve pitch", () => {
  const args = narrationRetimeFfmpegArguments(
    {
      audioBytes: Uint8Array.from([0x49, 0x44, 0x33]),
      mediaType: "audio/mpeg",
      format: "mp3",
      sampleRateHz: 32_000,
      channels: 1,
      bitrateBitsPerSecond: 128_000,
      speedRatio: 1.2,
    },
    "/tmp/input.mp3",
    "/tmp/output.mp3",
  );

  expect(args).toContain("atempo=1.2");
  expect(args).not.toContain(expect.stringContaining("asetrate"));
  expect(args).toEqual(
    expect.arrayContaining([
      "-map_metadata",
      "-1",
      "-codec:a",
      "libmp3lame",
      "-b:a",
      "128000",
      "-ar",
      "32000",
      "-ac",
      "1",
      "/tmp/output.mp3",
    ]),
  );
});

test("the local narration retimer rejects speed values outside the product range", () => {
  expect(() =>
    narrationRetimeFfmpegArguments(
      {
        audioBytes: new Uint8Array(1),
        mediaType: "audio/wav",
        format: "wav",
        sampleRateHz: 48_000,
        channels: 2,
        bitrateBitsPerSecond: 1_536_000,
        speedRatio: 1.5,
      },
      "/tmp/input.wav",
      "/tmp/output.wav",
    ),
  ).toThrow();
});
