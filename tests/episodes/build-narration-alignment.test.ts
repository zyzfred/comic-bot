import { createHash } from "node:crypto";

import { describe, expect, test } from "vitest";

import {
  assertNarrationAlignmentArtifact,
  buildNarrationAlignment,
} from "../../src/episodes/build-narration-alignment";
import { compileEpisodeTimelines } from "../../src/episodes/compile-episode-timelines";
import type { BuildNarrationAlignmentInput } from "../../src/episodes/build-narration-alignment";

describe("Narration alignment builder", () => {
  test("builds the same hash-bound alignment artifact on every run", () => {
    const input = oneToOneFixture();

    const first = buildNarrationAlignment(input);
    const second = buildNarrationAlignment(structuredClone(input));

    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
    expect(first).toEqual({
      schemaVersion: 1,
      kind: "verified_narration_alignment_v1",
      sourceId: "source_alignment",
      bindings: {
        analysisSha256: "a".repeat(64),
        spokenTextSha256: sha256(input.spokenText),
        narrationMasterSha256: "b".repeat(64),
      },
      segments: [
        {
          timingSegmentId: "narration_timing_001",
          narrationUnitIds: ["narration_unit_001"],
          spokenTextSpan: { startCharacter: 0, endCharacter: 2 },
          sourceSpan: { startCharacter: 10, endCharacter: 12 },
        },
        {
          timingSegmentId: "narration_timing_002",
          narrationUnitIds: ["narration_unit_002"],
          spokenTextSpan: { startCharacter: 3, endCharacter: 5 },
          sourceSpan: { startCharacter: 13, endCharacter: 15 },
        },
      ],
    });
  });

  test("maps multiple narration units to one timing segment across Unicode whitespace", () => {
    const input = oneToOneFixture();
    input.spokenText = "甲。\n\u2028乙。\u00a0丙。";
    input.narrationMaster.spokenTextSha256 = sha256(input.spokenText);
    input.analysis.narrationUnits.push({
      id: "narration_unit_003",
      text: "丙。",
      sourceSpan: { startCharacter: 20, endCharacter: 22 },
    });
    input.analysis.boundaryCandidates[0]!.afterNarrationUnitId =
      "narration_unit_003";
    input.narrationMaster.timingSegments = [
      {
        id: "narration_timing_001",
        text: "甲。\n\u2028乙。",
        startFrame: 0,
        endFrame: 300,
      },
      {
        id: "narration_timing_002",
        text: "丙。",
        startFrame: 300,
        endFrame: 600,
      },
    ];

    expect(buildNarrationAlignment(input).segments).toEqual([
      {
        timingSegmentId: "narration_timing_001",
        narrationUnitIds: ["narration_unit_001", "narration_unit_002"],
        spokenTextSpan: { startCharacter: 0, endCharacter: 6 },
        sourceSpan: { startCharacter: 10, endCharacter: 15 },
      },
      {
        timingSegmentId: "narration_timing_002",
        narrationUnitIds: ["narration_unit_003"],
        spokenTextSpan: { startCharacter: 7, endCharacter: 9 },
        sourceSpan: { startCharacter: 20, endCharacter: 22 },
      },
    ]);
  });

  test("attaches a paragraph-break unit to the preceding timing boundary", () => {
    const input = oneToOneFixture();
    input.spokenText = "甲。\n\n乙。";
    input.narrationMaster.spokenTextSha256 = sha256(input.spokenText);
    input.analysis.narrationUnits = [
      input.analysis.narrationUnits[0]!,
      {
        id: "narration_unit_break",
        text: "\n\n",
        sourceSpan: { startCharacter: 12, endCharacter: 14 },
      },
      {
        ...input.analysis.narrationUnits[1]!,
        id: "narration_unit_003",
        sourceSpan: { startCharacter: 14, endCharacter: 16 },
      },
    ];
    input.analysis.boundaryCandidates[0]!.afterNarrationUnitId =
      "narration_unit_003";

    expect(buildNarrationAlignment(input).segments).toEqual([
      expect.objectContaining({
        timingSegmentId: "narration_timing_001",
        narrationUnitIds: ["narration_unit_001", "narration_unit_break"],
        sourceSpan: { startCharacter: 10, endCharacter: 14 },
      }),
      expect.objectContaining({
        timingSegmentId: "narration_timing_002",
        narrationUnitIds: ["narration_unit_003"],
        sourceSpan: { startCharacter: 14, endCharacter: 16 },
      }),
    ]);
  });

  test("fails closed when the locked Master binds different spoken text", () => {
    const input = oneToOneFixture();
    input.narrationMaster.spokenTextSha256 = "f".repeat(64);

    expect(() => buildNarrationAlignment(input)).toThrowError(
      expect.objectContaining({
        code: "narration_alignment.input_invalid",
        issues: ["narrationMaster.spokenTextSha256"],
      }),
    );
  });

  test("builds and compiles when provider timings split one narration unit", () => {
    const input = oneToOneFixture();
    input.spokenText = "甲。乙。";
    input.narrationMaster.spokenTextSha256 = sha256(input.spokenText);
    input.analysis.narrationUnits = [
      {
        id: "narration_unit_001",
        text: "甲。乙。",
        sourceSpan: { startCharacter: 10, endCharacter: 14 },
      },
    ];
    input.analysis.boundaryCandidates[0]!.afterNarrationUnitId =
      "narration_unit_001";
    input.narrationMaster.timingSegments = [
      {
        id: "narration_timing_001",
        text: "甲。",
        startFrame: 0,
        endFrame: 150,
      },
      {
        id: "narration_timing_002",
        text: "乙。",
        startFrame: 150,
        endFrame: 600,
      },
    ];

    const alignment = buildNarrationAlignment(input);
    const compiled = compileEpisodeTimelines({
      ...input,
      projectId: "project_alignment",
      primaryAspectRatio: "9:16",
      alignment,
    });

    expect(alignment.segments).toEqual([
      {
        timingSegmentId: "narration_timing_001",
        narrationUnitIds: ["narration_unit_001"],
        spokenTextSpan: { startCharacter: 0, endCharacter: 2 },
      },
      {
        timingSegmentId: "narration_timing_002",
        narrationUnitIds: ["narration_unit_001"],
        spokenTextSpan: { startCharacter: 2, endCharacter: 4 },
      },
    ]);
    expect(compiled.episodes).toMatchObject([
      {
        episode: {
          sourceStartFrame: 0,
          sourceEndFrame: 600,
          manualPaddingFrames: 8_400,
        },
        timeline: {
          narrationSegments: [
            { narrationUnitIds: ["narration_unit_001"] },
            { narrationUnitIds: ["narration_unit_001"] },
          ],
        },
      },
    ]);
  });

  test("restores source punctuation when provider timestamps omit it", () => {
    const input = oneToOneFixture();
    input.spokenText = "甲。乙。";
    input.narrationMaster.spokenTextSha256 = sha256(input.spokenText);
    input.narrationMaster.timingSegments = [
      {
        id: "narration_timing_001",
        text: "甲",
        startFrame: 0,
        endFrame: 300,
      },
      {
        id: "narration_timing_002",
        text: "乙",
        startFrame: 300,
        endFrame: 600,
      },
    ];

    const alignment = buildNarrationAlignment(input);
    const compiled = compileEpisodeTimelines({
      ...input,
      projectId: "project_alignment",
      primaryAspectRatio: "9:16",
      alignment,
    });

    expect(alignment.segments).toMatchObject([
      { spokenTextSpan: { startCharacter: 0, endCharacter: 2 } },
      { spokenTextSpan: { startCharacter: 2, endCharacter: 4 } },
    ]);
    expect(compiled.episodes[0]?.timeline.narrationSegments).toMatchObject([
      { spokenText: "甲。" },
      { spokenText: "乙。" },
    ]);
  });

  test("rejects a substantive timestamp mismatch even when punctuation is omitted", () => {
    const input = oneToOneFixture();
    input.spokenText = "甲。乙。";
    input.narrationMaster.spokenTextSha256 = sha256(input.spokenText);
    input.narrationMaster.timingSegments = [
      {
        id: "narration_timing_001",
        text: "甲",
        startFrame: 0,
        endFrame: 300,
      },
      {
        id: "narration_timing_002",
        text: "丙",
        startFrame: 300,
        endFrame: 600,
      },
    ];

    expect(() => buildNarrationAlignment(input)).toThrowError(
      expect.objectContaining({
        code: "narration_alignment.input_invalid",
        issues: ["narrationMaster.timingSegments.spokenTextCoverage"],
      }),
    );
  });

  test("builds an effective-text-only single Episode after a narration override", () => {
    const input = oneToOneFixture();
    input.spokenText = "新的旁白。";
    input.narrationMaster.spokenTextSha256 = sha256(input.spokenText);
    input.narrationMaster.timingSegments = [
      {
        id: "narration_timing_001",
        text: "新的",
        startFrame: 0,
        endFrame: 240,
      },
      {
        id: "narration_timing_002",
        text: "旁白。",
        startFrame: 240,
        endFrame: 600,
      },
    ];

    const alignment = buildNarrationAlignment(input);
    const compiled = compileEpisodeTimelines({
      ...input,
      projectId: "project_alignment",
      primaryAspectRatio: "9:16",
      alignment,
    });

    expect(alignment.segments).toEqual([
      {
        timingSegmentId: "narration_timing_001",
        narrationUnitIds: [],
        spokenTextSpan: { startCharacter: 0, endCharacter: 2 },
      },
      {
        timingSegmentId: "narration_timing_002",
        narrationUnitIds: [],
        spokenTextSpan: { startCharacter: 2, endCharacter: 5 },
      },
    ]);
    expect(compiled.episodes).toMatchObject([
      {
        episode: {
          sourceStartFrame: 0,
          sourceEndFrame: 600,
          manualPaddingFrames: 8_400,
          endBoundaryCandidateId: null,
        },
        timeline: {
          narrationSegments: [
            { narrationUnitIds: [] },
            { narrationUnitIds: [] },
          ],
          markers: [],
        },
      },
    ]);
  });

  test("rejects timing coverage that leaves spoken content unaligned", () => {
    const input = oneToOneFixture();
    input.spokenText = "甲。\u3000乙。丙。";
    input.narrationMaster.spokenTextSha256 = sha256(input.spokenText);

    expect(() => buildNarrationAlignment(input)).toThrowError(
      expect.objectContaining({
        code: "narration_alignment.input_invalid",
        issues: ["narrationMaster.timingSegments.spokenTextCoverage"],
      }),
    );
  });

  test("rejects cross-Source analysis and Narration Master inputs", () => {
    const input = oneToOneFixture();
    input.narrationMaster.sourceId = "source_other";

    expect(() => buildNarrationAlignment(input)).toThrowError(
      expect.objectContaining({
        code: "narration_alignment.input_invalid",
        issues: ["sourceId"],
      }),
    );
  });

  test("uses effective-text-only mode when analysis contains unspoken units", () => {
    const input = oneToOneFixture();
    input.analysis.narrationUnits.push({
      id: "narration_unit_003",
      text: "丙。",
      sourceSpan: { startCharacter: 20, endCharacter: 22 },
    });

    expect(buildNarrationAlignment(input).segments).toEqual([
      expect.objectContaining({ narrationUnitIds: [] }),
      expect.objectContaining({ narrationUnitIds: [] }),
    ]);
  });

  test("the bundled contract accepts portable output and rejects provider fields", () => {
    const artifact = buildNarrationAlignment(oneToOneFixture());

    expect(assertNarrationAlignmentArtifact(artifact)).toBe(artifact);
    expect(() =>
      assertNarrationAlignmentArtifact({
        ...artifact,
        providerConfidence: 0.99,
      }),
    ).toThrowError(
      expect.objectContaining({
        code: "narration_alignment.schema_invalid",
      }),
    );
  });

  test("never returns an artifact with non-portable identifiers", () => {
    const input = oneToOneFixture();
    input.narrationMaster.timingSegments[0]!.id = "../timing";

    expect(() => buildNarrationAlignment(input)).toThrowError(
      expect.objectContaining({
        code: "narration_alignment.schema_invalid",
      }),
    );
  });

  test("rejects overlapping narration-unit source spans", () => {
    const input = oneToOneFixture();
    input.analysis.narrationUnits[1]!.sourceSpan.startCharacter = 11;

    expect(() => buildNarrationAlignment(input)).toThrowError(
      expect.objectContaining({
        code: "narration_alignment.input_invalid",
        issues: ["analysis.narrationUnits"],
      }),
    );
  });
});

function oneToOneFixture(): BuildNarrationAlignmentInput {
  const spokenText = "甲。\u3000乙。";
  return {
    spokenText,
    analysis: {
      sha256: "a".repeat(64),
      sourceId: "source_alignment",
      narrationUnits: [
        {
          id: "narration_unit_001",
          text: "甲。",
          sourceSpan: { startCharacter: 10, endCharacter: 12 },
        },
        {
          id: "narration_unit_002",
          text: "乙。",
          sourceSpan: { startCharacter: 13, endCharacter: 15 },
        },
      ],
      boundaryCandidates: [
        {
          id: "boundary_terminal",
          afterNarrationUnitId: "narration_unit_002",
          storyCompleteness: 1,
        },
      ],
    },
    narrationMaster: {
      id: "narration_master_alignment",
      sha256: "b".repeat(64),
      sourceId: "source_alignment",
      spokenTextSha256: sha256(spokenText),
      durationFrames: 600,
      audio: {
        path: "sources/narration/alignment.mp3",
        sha256: "c".repeat(64),
        mediaType: "audio/mpeg",
      },
      timingSegments: [
        {
          id: "narration_timing_001",
          text: "甲。",
          startFrame: 0,
          endFrame: 300,
        },
        {
          id: "narration_timing_002",
          text: "乙。",
          startFrame: 300,
          endFrame: 600,
        },
      ],
    },
  };
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}
