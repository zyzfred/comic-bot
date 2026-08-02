import { createHash } from "node:crypto";

import type {
  CompileEpisodeTimelinesInput,
  CompileEpisodeTimelinesResult,
  CompiledEpisode,
  EpisodeDocument,
  EpisodeTimelineDocument,
  SourceNarrationTimingSegment,
  VerifiedNarrationAlignmentSegment,
} from "../shared/episode-timeline-contract";
import {
  EPISODE_FPS,
  EpisodeTimelineContractProblem,
  MINIMUM_EPISODE_FRAMES,
  assertEpisodeDocument,
  assertEpisodeTimelineDocument,
  assertVerifiedNarrationAlignmentAuthority,
  narrationTimingTextMatchesSpokenText,
} from "../shared/episode-timeline-contract";
import { renderEpisodeSrt } from "./srt";

interface EpisodeRange {
  startFrame: number;
  endFrame: number;
  endBoundaryCandidateId: string | null;
  endBoundaryStoryCompleteness: number | null;
}

interface AlignedTimingSegment {
  alignment: VerifiedNarrationAlignmentSegment;
  timing: SourceNarrationTimingSegment;
  sourceSequence: number;
}

export function compileEpisodeTimelines(
  input: CompileEpisodeTimelinesInput,
): CompileEpisodeTimelinesResult {
  const minimumStoryCompleteness = input.minimumStoryCompleteness ?? 0.8;
  if (
    !Number.isFinite(minimumStoryCompleteness) ||
    minimumStoryCompleteness < 0 ||
    minimumStoryCompleteness > 1
  ) {
    throw new EpisodeTimelineContractProblem(
      "episode_timeline.semantic_invalid",
      ["minimumStoryCompleteness"],
    );
  }
  if (
    input.alignment.schemaVersion !== 1 ||
    input.alignment.kind !== "verified_narration_alignment_v1"
  ) {
    throw new EpisodeTimelineContractProblem(
      "episode_timeline.alignment_invalid",
      ["alignment.contract"],
    );
  }
  assertPortableIdentifiers(input);
  assertCanonicalHashes(input);
  if (
    input.analysis.sourceId !== input.narrationMaster.sourceId ||
    input.analysis.sourceId !== input.alignment.sourceId
  ) {
    throw new EpisodeTimelineContractProblem(
      "episode_timeline.alignment_invalid",
      ["sourceId"],
    );
  }
  if (input.alignment.bindings.analysisSha256 !== input.analysis.sha256) {
    throw new EpisodeTimelineContractProblem(
      "episode_timeline.alignment_invalid",
      ["bindings.analysisSha256"],
    );
  }
  if (
    input.alignment.bindings.spokenTextSha256 !==
    input.narrationMaster.spokenTextSha256
  ) {
    throw new EpisodeTimelineContractProblem(
      "episode_timeline.alignment_invalid",
      ["bindings.spokenTextSha256"],
    );
  }
  if (
    input.alignment.bindings.narrationMasterSha256 !==
    input.narrationMaster.sha256
  ) {
    throw new EpisodeTimelineContractProblem(
      "episode_timeline.alignment_invalid",
      ["bindings.narrationMasterSha256"],
    );
  }
  if (sha256(input.spokenText) !== input.narrationMaster.spokenTextSha256) {
    throw new EpisodeTimelineContractProblem(
      "episode_timeline.alignment_invalid",
      ["spokenTextSha256"],
    );
  }
  let previousTimingEnd = 0;
  const timingIds = new Set<string>();
  if (
    !Number.isSafeInteger(input.narrationMaster.durationFrames) ||
    input.narrationMaster.durationFrames <= 0 ||
    input.narrationMaster.timingSegments.length === 0
  ) {
    throw new EpisodeTimelineContractProblem(
      "episode_timeline.alignment_invalid",
      ["narrationMaster.timingSegments"],
    );
  }
  for (const timing of input.narrationMaster.timingSegments) {
    if (
      timingIds.has(timing.id) ||
      timing.text.length === 0 ||
      !Number.isSafeInteger(timing.startFrame) ||
      !Number.isSafeInteger(timing.endFrame) ||
      timing.startFrame < previousTimingEnd ||
      timing.endFrame <= timing.startFrame ||
      timing.endFrame > input.narrationMaster.durationFrames
    ) {
      throw new EpisodeTimelineContractProblem(
        "episode_timeline.alignment_invalid",
        ["narrationMaster.timingSegments"],
      );
    }
    timingIds.add(timing.id);
    previousTimingEnd = timing.endFrame;
  }
  const unitPositionById = new Map<string, number>();
  let previousUnitSourceEnd = 0;
  for (const [index, unit] of input.analysis.narrationUnits.entries()) {
    if (
      unitPositionById.has(unit.id) ||
      unit.text.length === 0 ||
      !Number.isSafeInteger(unit.sourceSpan.startCharacter) ||
      !Number.isSafeInteger(unit.sourceSpan.endCharacter) ||
      unit.sourceSpan.startCharacter < previousUnitSourceEnd ||
      unit.sourceSpan.endCharacter <= unit.sourceSpan.startCharacter
    ) {
      throw new EpisodeTimelineContractProblem(
        "episode_timeline.alignment_invalid",
        ["analysis.narrationUnits"],
      );
    }
    unitPositionById.set(unit.id, index);
    previousUnitSourceEnd = unit.sourceSpan.endCharacter;
  }
  let previousBoundaryUnitPosition = -1;
  const candidateIds = new Set<string>();
  for (const candidate of input.analysis.boundaryCandidates) {
    const unitPosition = unitPositionById.get(candidate.afterNarrationUnitId);
    if (
      candidateIds.has(candidate.id) ||
      unitPosition === undefined ||
      unitPosition <= previousBoundaryUnitPosition ||
      !Number.isFinite(candidate.storyCompleteness) ||
      candidate.storyCompleteness < 0 ||
      candidate.storyCompleteness > 1
    ) {
      throw new EpisodeTimelineContractProblem(
        "episode_timeline.alignment_invalid",
        ["analysis.boundaryCandidates.order"],
      );
    }
    candidateIds.add(candidate.id);
    previousBoundaryUnitPosition = unitPosition;
  }
  const finalUnitId = input.analysis.narrationUnits.at(-1)?.id;
  if (
    finalUnitId === undefined ||
    input.analysis.boundaryCandidates.at(-1)?.afterNarrationUnitId !==
      finalUnitId
  ) {
    throw new EpisodeTimelineContractProblem(
      "episode_timeline.alignment_invalid",
      ["analysis.boundaryCandidates.order"],
    );
  }
  const alignedUnitIds = input.alignment.segments.flatMap(
    ({ narrationUnitIds }) => narrationUnitIds,
  );
  const expectedUnitIds = input.analysis.narrationUnits.map(({ id }) => id);
  const alignedTimingIds = input.alignment.segments.map(
    ({ timingSegmentId }) => timingSegmentId,
  );
  const expectedTimingIds = input.narrationMaster.timingSegments.map(
    ({ id }) => id,
  );
  const sourceMappedMode = input.alignment.segments.every(
    ({ narrationUnitIds }) => narrationUnitIds.length > 0,
  );
  const effectiveTextOnlyMode = input.alignment.segments.every(
    ({ narrationUnitIds }) => narrationUnitIds.length === 0,
  );
  if (
    !sameSequence(alignedTimingIds, expectedTimingIds) ||
    (!sourceMappedMode && !effectiveTextOnlyMode) ||
    (sourceMappedMode &&
      !sameSequence(
        collapseAdjacentDuplicates(alignedUnitIds),
        expectedUnitIds,
      ))
  ) {
    throw new EpisodeTimelineContractProblem(
      "episode_timeline.alignment_invalid",
      ["segments.coverage"],
    );
  }
  for (const segment of input.alignment.segments) {
    if (segment.sourceSpan === undefined) {
      continue;
    }
    const firstUnitPosition = unitPositionById.get(
      segment.narrationUnitIds[0]!,
    );
    const lastUnitPosition = unitPositionById.get(
      segment.narrationUnitIds.at(-1)!,
    );
    const firstUnit =
      firstUnitPosition === undefined
        ? undefined
        : input.analysis.narrationUnits[firstUnitPosition];
    const lastUnit =
      lastUnitPosition === undefined
        ? undefined
        : input.analysis.narrationUnits[lastUnitPosition];
    if (
      firstUnit === undefined ||
      lastUnit === undefined ||
      segment.sourceSpan.startCharacter !==
        firstUnit.sourceSpan.startCharacter ||
      segment.sourceSpan.endCharacter !== lastUnit.sourceSpan.endCharacter
    ) {
      throw new EpisodeTimelineContractProblem(
        "episode_timeline.alignment_invalid",
        ["segments.sourceSpan"],
      );
    }
  }
  const timingById = new Map(
    input.narrationMaster.timingSegments.map((segment) => [
      segment.id,
      segment,
    ]),
  );
  let previousSpokenTextEnd = 0;
  for (const segment of input.alignment.segments) {
    const { startCharacter, endCharacter } = segment.spokenTextSpan;
    const timing = timingById.get(segment.timingSegmentId);
    if (
      !Number.isSafeInteger(startCharacter) ||
      !Number.isSafeInteger(endCharacter) ||
      startCharacter < previousSpokenTextEnd ||
      endCharacter <= startCharacter ||
      endCharacter > input.spokenText.length ||
      !isOnlyUnicodeWhitespace(
        input.spokenText.slice(previousSpokenTextEnd, startCharacter),
      ) ||
      timing === undefined ||
      !narrationTimingTextMatchesSpokenText(
        input.spokenText.slice(startCharacter, endCharacter),
        timing.text,
      )
    ) {
      throw new EpisodeTimelineContractProblem(
        "episode_timeline.alignment_invalid",
        ["segments.spokenTextSpan"],
      );
    }
    previousSpokenTextEnd = endCharacter;
  }
  if (!isOnlyUnicodeWhitespace(input.spokenText.slice(previousSpokenTextEnd))) {
    throw new EpisodeTimelineContractProblem(
      "episode_timeline.alignment_invalid",
      ["segments.spokenTextSpan"],
    );
  }
  assertVerifiedNarrationAlignmentAuthority(input);
  const alignmentByUnitId = new Map<
    string,
    VerifiedNarrationAlignmentSegment
  >();
  for (const segment of input.alignment.segments) {
    for (const unitId of segment.narrationUnitIds) {
      alignmentByUnitId.set(unitId, segment);
    }
  }
  const ranges: EpisodeRange[] = [];
  let currentStartFrame = 0;
  for (const candidate of input.analysis.boundaryCandidates) {
    const alignment = alignmentByUnitId.get(candidate.afterNarrationUnitId);
    const timing = alignment && timingById.get(alignment.timingSegmentId);
    if (
      timing === undefined ||
      timing.endFrame < currentStartFrame + MINIMUM_EPISODE_FRAMES ||
      candidate.storyCompleteness < minimumStoryCompleteness
    ) {
      continue;
    }

    const isTerminal = candidate.afterNarrationUnitId === finalUnitId;
    const endFrame = isTerminal
      ? input.narrationMaster.durationFrames
      : timing.endFrame;
    ranges.push({
      startFrame: currentStartFrame,
      endFrame,
      endBoundaryCandidateId: isTerminal ? null : candidate.id,
      endBoundaryStoryCompleteness: isTerminal
        ? null
        : candidate.storyCompleteness,
    });
    currentStartFrame = endFrame;
    if (isTerminal) {
      break;
    }
  }

  if (currentStartFrame < input.narrationMaster.durationFrames) {
    ranges.push({
      startFrame: currentStartFrame,
      endFrame: input.narrationMaster.durationFrames,
      endBoundaryCandidateId: null,
      endBoundaryStoryCompleteness: null,
    });
  }

  const finalRange = ranges.at(-1);
  if (
    ranges.length > 1 &&
    finalRange !== undefined &&
    finalRange.endFrame - finalRange.startFrame < MINIMUM_EPISODE_FRAMES
  ) {
    ranges.pop();
    const previousRange = ranges.at(-1)!;
    previousRange.endFrame = finalRange.endFrame;
    previousRange.endBoundaryCandidateId = null;
    previousRange.endBoundaryStoryCompleteness = null;
  }

  const segmentsByRange = ranges.map(() => [] as AlignedTimingSegment[]);
  let rangeIndex = 0;
  for (const [
    sourceSequence,
    alignment,
  ] of input.alignment.segments.entries()) {
    const timing = timingById.get(alignment.timingSegmentId)!;
    while (
      rangeIndex < ranges.length &&
      timing.startFrame >= ranges[rangeIndex]!.endFrame
    ) {
      rangeIndex += 1;
    }
    const range = ranges[rangeIndex];
    if (
      range === undefined ||
      timing.startFrame < range.startFrame ||
      timing.endFrame > range.endFrame
    ) {
      throw new EpisodeTimelineContractProblem(
        "episode_timeline.alignment_invalid",
        ["segments.episodeRange"],
      );
    }
    segmentsByRange[rangeIndex]!.push({
      alignment,
      timing,
      sourceSequence,
    });
  }

  return {
    episodes: ranges.map((range, index) =>
      compileEpisode(input, range, index, segmentsByRange[index]!),
    ),
  };
}

function assertPortableIdentifiers(input: CompileEpisodeTimelinesInput): void {
  const projectId = /^project_[A-Za-z0-9_-]{1,128}$/u;
  const sourceId = /^source_[A-Za-z0-9_-]{1,128}$/u;
  const masterId = /^narration_master_[A-Za-z0-9_-]{1,128}$/u;
  const unitId = /^narration_unit_[A-Za-z0-9_-]{1,128}$/u;
  const boundaryId = /^boundary_[A-Za-z0-9_-]{1,128}$/u;
  const timingId = /^narration_timing_[A-Za-z0-9_-]{1,128}$/u;
  const identifiersAreValid =
    projectId.test(input.projectId) &&
    sourceId.test(input.analysis.sourceId) &&
    sourceId.test(input.narrationMaster.sourceId) &&
    sourceId.test(input.alignment.sourceId) &&
    masterId.test(input.narrationMaster.id) &&
    input.analysis.narrationUnits.every(({ id }) => unitId.test(id)) &&
    input.analysis.boundaryCandidates.every(
      ({ id, afterNarrationUnitId }) =>
        boundaryId.test(id) && unitId.test(afterNarrationUnitId),
    ) &&
    input.narrationMaster.timingSegments.every(({ id }) => timingId.test(id)) &&
    input.alignment.segments.every(
      ({ timingSegmentId, narrationUnitIds }) =>
        timingId.test(timingSegmentId) &&
        narrationUnitIds.every((id) => unitId.test(id)),
    );
  if (!identifiersAreValid) {
    throw new EpisodeTimelineContractProblem(
      "episode_timeline.alignment_invalid",
      ["identifiers"],
    );
  }
}

function assertCanonicalHashes(input: CompileEpisodeTimelinesInput): void {
  const canonicalSha256 = /^[a-f0-9]{64}$/u;
  const hashes = [
    input.analysis.sha256,
    input.narrationMaster.sha256,
    input.narrationMaster.spokenTextSha256,
    input.narrationMaster.audio.sha256,
    input.alignment.bindings.analysisSha256,
    input.alignment.bindings.spokenTextSha256,
    input.alignment.bindings.narrationMasterSha256,
  ];
  if (!hashes.every((value) => canonicalSha256.test(value))) {
    throw new EpisodeTimelineContractProblem(
      "episode_timeline.alignment_invalid",
      ["hashes"],
    );
  }
}

function compileEpisode(
  input: CompileEpisodeTimelinesInput,
  range: EpisodeRange,
  index: number,
  alignedTimings: readonly AlignedTimingSegment[],
): CompiledEpisode {
  const ordinal = index + 1;
  const episodeId = episodeIdFor(input.analysis.sourceId, ordinal);
  const actualDurationFrames = range.endFrame - range.startFrame;
  const manualPaddingFrames =
    range.startFrame === 0 &&
    range.endFrame === input.narrationMaster.durationFrames &&
    actualDurationFrames < MINIMUM_EPISODE_FRAMES
      ? MINIMUM_EPISODE_FRAMES - actualDurationFrames
      : 0;
  const episode: EpisodeDocument = {
    schemaVersion: 1,
    id: episodeId,
    projectId: input.projectId,
    sourceId: input.analysis.sourceId,
    ordinal,
    status: "draft",
    narrationMasterId: input.narrationMaster.id,
    narrationMasterSha256: input.narrationMaster.sha256,
    narrationMasterDurationFrames: input.narrationMaster.durationFrames,
    spokenTextSha256: input.narrationMaster.spokenTextSha256,
    sourceStartFrame: range.startFrame,
    sourceEndFrame: range.endFrame,
    actualDurationFrames,
    manualPaddingFrames,
    endBoundaryCandidateId: range.endBoundaryCandidateId,
  };

  const narrationSegments = alignedTimings.map(
    ({ alignment: alignedSegment, timing, sourceSequence }) => {
      return {
        id: `narration_segment_${ordinal}_${sourceSequence + 1}`,
        timingSegmentId: timing.id,
        narrationUnitIds: [...alignedSegment.narrationUnitIds],
        spokenText: input.spokenText.slice(
          alignedSegment.spokenTextSpan.startCharacter,
          alignedSegment.spokenTextSpan.endCharacter,
        ),
        startFrame: timing.startFrame - range.startFrame,
        endFrame: timing.endFrame - range.startFrame,
        spokenTextSpan: { ...alignedSegment.spokenTextSpan },
        ...(alignedSegment.sourceSpan === undefined
          ? {}
          : { sourceSpan: { ...alignedSegment.sourceSpan } }),
      };
    },
  );
  const subtitleEvents = narrationSegments.map((segment, segmentIndex) => ({
    id: `subtitle_${ordinal}_${segmentIndex + 1}`,
    displayText: segment.spokenText,
    startFrame: segment.startFrame,
    endFrame: segment.endFrame,
    narrationSegmentIds: [segment.id],
    spokenTextSpan: { ...segment.spokenTextSpan },
    ...(segment.sourceSpan === undefined
      ? {}
      : { sourceSpan: { ...segment.sourceSpan } }),
    edited: false,
  }));
  const timeline: EpisodeTimelineDocument = {
    schemaVersion: 2,
    projectId: input.projectId,
    episodeId,
    revision: 1,
    fps: EPISODE_FPS,
    primaryAspectRatio: input.primaryAspectRatio,
    durationFrames: actualDurationFrames,
    manualPaddingFrames,
    sourceId: input.analysis.sourceId,
    sourceStartFrame: range.startFrame,
    sourceEndFrame: range.endFrame,
    narrationMaster: {
      id: input.narrationMaster.id,
      sha256: input.narrationMaster.sha256,
      spokenTextSha256: input.narrationMaster.spokenTextSha256,
      durationFrames: input.narrationMaster.durationFrames,
      audio: { ...input.narrationMaster.audio },
    },
    narrationSegments,
    subtitleEvents,
    bgmClips: [],
    shots: [],
    markers:
      range.endBoundaryCandidateId === null
        ? []
        : [
            {
              id: `marker_boundary_${ordinal}`,
              frame: actualDurationFrames,
              kind: "story_boundary",
              label: range.endBoundaryCandidateId,
              data: {
                storyCompleteness: range.endBoundaryStoryCompleteness,
              },
            },
          ],
  };

  return {
    episode: assertEpisodeDocument(episode),
    timeline: assertEpisodeTimelineDocument(timeline),
    srt: renderEpisodeSrt(
      timeline.subtitleEvents.map(({ startFrame, endFrame, displayText }) => ({
        startFrame,
        endFrame,
        text: displayText,
      })),
    ),
  };
}

function episodeIdFor(sourceId: string, ordinal: number): string {
  const sourceSuffix = sourceId.startsWith("source_")
    ? sourceId.slice("source_".length)
    : sourceId;
  return `episode_${sourceSuffix}_${ordinal.toString().padStart(3, "0")}`;
}

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function sameSequence(
  actual: readonly string[],
  expected: readonly string[],
): boolean {
  return (
    actual.length === expected.length &&
    actual.every((value, index) => value === expected[index])
  );
}

function collapseAdjacentDuplicates(values: readonly string[]): string[] {
  return values.filter(
    (value, index) => index === 0 || value !== values[index - 1],
  );
}

function isOnlyUnicodeWhitespace(value: string): boolean {
  return /^\p{White_Space}*$/u.test(value);
}
