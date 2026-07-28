import { expect, test } from "vitest";

import {
  assertNarrationMasterDocument,
  NarrationMasterContractProblem,
  type NarrationMasterDocument,
} from "../../src/shared/narration-contract";

test("a locked Narration Master preserves audio checksum, actual duration, voice, and timing metadata", () => {
  const document = narrationMasterFixture();

  expect(assertNarrationMasterDocument(document)).toBe(document);
  expect(document).toMatchObject({
    spokenTextSha256: "a".repeat(64),
    durationFrames: 9_000,
    voice: { id: "fantasy-male-contract", gender: "male" },
    audio: { sha256: "b".repeat(64) },
    timestamps: {
      sha256: "c".repeat(64),
      segments: [
        { id: "narration_timing_001", startFrame: 0, endFrame: 90 },
        { id: "narration_timing_002", startFrame: 93, endFrame: 180 },
      ],
    },
  });
});

test("a locked Narration Master rejects timing beyond the actual audio duration", () => {
  const document = narrationMasterFixture();
  document.timestamps.segments[1]!.endFrame = document.durationFrames + 1;

  expect(() => assertNarrationMasterDocument(document)).toThrowError(
    expect.objectContaining<Partial<NarrationMasterContractProblem>>({
      code: "narration_master.semantic_invalid",
      issues: ["timestamps.segments[1].endFrame"],
    }),
  );
});

test("a locked Narration Master rejects overlapping timing while allowing pauses", () => {
  const document = narrationMasterFixture();
  document.timestamps.segments[1]!.startFrame = 89;

  expect(() => assertNarrationMasterDocument(document)).toThrowError(
    expect.objectContaining<Partial<NarrationMasterContractProblem>>({
      code: "narration_master.semantic_invalid",
      issues: ["timestamps.segments[1].startFrame"],
    }),
  );
});

test("a locked Narration Master rejects an empty timing range", () => {
  const document = narrationMasterFixture();
  document.timestamps.segments[1]!.endFrame =
    document.timestamps.segments[1]!.startFrame;

  expect(() => assertNarrationMasterDocument(document)).toThrowError(
    expect.objectContaining<Partial<NarrationMasterContractProblem>>({
      code: "narration_master.semantic_invalid",
      issues: ["timestamps.segments[1].endFrame"],
    }),
  );
});

test("a locked Narration Master rejects duplicate timing identifiers", () => {
  const document = narrationMasterFixture();
  document.timestamps.segments[1]!.id =
    document.timestamps.segments[0]!.id;

  expect(() => assertNarrationMasterDocument(document)).toThrowError(
    expect.objectContaining<Partial<NarrationMasterContractProblem>>({
      code: "narration_master.semantic_invalid",
      issues: ["timestamps.segments[1].id"],
    }),
  );
});

test("a locked Narration Master rejects mismatched audio format metadata", () => {
  const document = narrationMasterFixture();
  document.audio.mediaType = "audio/wav";

  expect(() => assertNarrationMasterDocument(document)).toThrowError(
    expect.objectContaining<Partial<NarrationMasterContractProblem>>({
      code: "narration_master.semantic_invalid",
      issues: ["audio.mediaType"],
    }),
  );
});

test("a locked Narration Master rejects a malformed audio checksum", () => {
  const document = narrationMasterFixture();
  document.audio.sha256 = "B".repeat(64);

  expect(() => assertNarrationMasterDocument(document)).toThrowError(
    expect.objectContaining<Partial<NarrationMasterContractProblem>>({
      code: "narration_master.schema_invalid",
      issues: ["/audio/sha256:pattern"],
    }),
  );
});

function narrationMasterFixture(): NarrationMasterDocument {
  return {
    schemaVersion: 1,
    id: "narration_master_contract",
    projectId: "project_contract",
    sourceId: "source_contract",
    spokenTextSha256: "a".repeat(64),
    lockedAt: "2026-07-28T00:00:00.000Z",
    fps: 30,
    durationFrames: 9_000,
    provider: "minimax",
    model: "speech-2.8-hd",
    voice: { id: "fantasy-male-contract", gender: "male" },
    charactersPerMinute: 320,
    pausesSeconds: {
      intraSentence: 0.1,
      interSentence: 0.1,
      paragraph: 0.1,
    },
    audio: {
      path: "narration/source_contract/master.mp3",
      sha256: "b".repeat(64),
      mediaType: "audio/mpeg",
      format: "mp3",
      sampleRateHz: 32_000,
      channels: 1,
    },
    timestamps: {
      path: "narration/source_contract/provider-timestamps.json",
      sha256: "c".repeat(64),
      format: "normalized_frames_v1",
      segments: [
        {
          id: "narration_timing_001",
          text: "天地初开。",
          startFrame: 0,
          endFrame: 90,
        },
        {
          id: "narration_timing_002",
          text: "少年醒来。",
          startFrame: 93,
          endFrame: 180,
        },
      ],
    },
  };
}
