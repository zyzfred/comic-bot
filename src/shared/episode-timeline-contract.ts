import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";

import episodeSchema from "../../docs/schemas/episode.schema.json";
import narrationAlignmentSchema from "../../docs/schemas/narration-alignment.schema.json";
import timelineSchema from "../../docs/schemas/timeline.schema.json";

export const EPISODE_FPS = 30 as const;
export const MINIMUM_EPISODE_FRAMES = 9_000;

export class EpisodeTimelineContractProblem extends Error {
  constructor(
    readonly code:
      | "episode_timeline.alignment_invalid"
      | "episode_timeline.schema_invalid"
      | "episode_timeline.semantic_invalid",
    readonly issues: readonly string[] = [],
  ) {
    super(code);
    this.name = "EpisodeTimelineContractProblem";
  }
}

export interface CharacterSpan {
  startCharacter: number;
  endCharacter: number;
}

export interface EpisodeNarrationUnit {
  id: string;
  text: string;
  sourceSpan: CharacterSpan;
}

export interface EpisodeBoundaryCandidate {
  id: string;
  afterNarrationUnitId: string;
  storyCompleteness: number;
}

export interface EpisodeSourceAnalysisArtifact {
  sha256: string;
  sourceId: string;
  narrationUnits: EpisodeNarrationUnit[];
  boundaryCandidates: EpisodeBoundaryCandidate[];
}

export interface SourceNarrationTimingSegment {
  id: string;
  text: string;
  startFrame: number;
  endFrame: number;
}

export interface SourceNarrationMasterArtifact {
  id: string;
  sha256: string;
  sourceId: string;
  spokenTextSha256: string;
  durationFrames: number;
  audio: {
    path: string;
    sha256: string;
    mediaType: "audio/mpeg" | "audio/wav" | "audio/flac";
  };
  timingSegments: SourceNarrationTimingSegment[];
}

export interface VerifiedNarrationAlignmentSegment {
  timingSegmentId: string;
  narrationUnitIds: string[];
  spokenTextSpan: CharacterSpan;
  sourceSpan?: CharacterSpan;
}

export interface VerifiedNarrationAlignmentArtifact {
  schemaVersion: 1;
  kind: "verified_narration_alignment_v1";
  sourceId: string;
  bindings: {
    analysisSha256: string;
    spokenTextSha256: string;
    narrationMasterSha256: string;
  };
  segments: VerifiedNarrationAlignmentSegment[];
}

export interface CompileEpisodeTimelinesInput {
  projectId: string;
  primaryAspectRatio: "9:16" | "16:9";
  spokenText: string;
  analysis: EpisodeSourceAnalysisArtifact;
  narrationMaster: SourceNarrationMasterArtifact;
  alignment: VerifiedNarrationAlignmentArtifact;
  minimumStoryCompleteness?: number;
}

export interface NarrationAlignmentAuthorityInput {
  spokenText: string;
  analysis: EpisodeSourceAnalysisArtifact;
  narrationMaster: SourceNarrationMasterArtifact;
  alignment: VerifiedNarrationAlignmentArtifact;
}

export interface EpisodeDocument {
  schemaVersion: 1;
  id: string;
  projectId: string;
  sourceId: string;
  ordinal: number;
  status: "draft" | "processing" | "needs_attention" | "ready" | "exported";
  narrationMasterId: string;
  narrationMasterSha256: string;
  narrationMasterDurationFrames: number;
  spokenTextSha256: string;
  sourceStartFrame: number;
  sourceEndFrame: number;
  actualDurationFrames: number;
  manualPaddingFrames: number;
  endBoundaryCandidateId: string | null;
}

export interface EpisodeNarrationSegment {
  id: string;
  timingSegmentId: string;
  narrationUnitIds: string[];
  spokenText: string;
  startFrame: number;
  endFrame: number;
  spokenTextSpan: CharacterSpan;
  sourceSpan?: CharacterSpan;
}

export interface EpisodeSubtitleEvent {
  id: string;
  displayText: string;
  startFrame: number;
  endFrame: number;
  narrationSegmentIds: string[];
  spokenTextSpan: CharacterSpan;
  sourceSpan?: CharacterSpan;
  lineBreakAfterCharacter?: number;
  edited: boolean;
}

export interface EpisodeTimelineBgmClip {
  id: string;
  artifactId: string;
  startFrame: number;
  endFrame: number;
  sourceInFrame: number;
  sourceOutFrame: number;
  gainDb: number;
  ducking?: boolean;
  fadeInFrames?: number;
  fadeOutFrames?: number;
}

export interface EpisodeTimelineNormalizedRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface EpisodeTimelineArtifactRef {
  artifactId: string;
  relativePath: string;
  sha256: string;
  mediaType: string;
}

export interface EpisodeTimelineCandidate {
  id: string;
  ordinal: number;
  status: "available" | "failed";
  artifact?: EpisodeTimelineArtifactRef;
  width?: number;
  height?: number;
  downloadedAt?: string;
  failureMessage?: string;
}

export interface EpisodeTimelineShot {
  id: string;
  startFrame: number;
  endFrame: number;
  narrationSegmentIds: string[];
  narrativeBeat: string;
  visualDescription: string;
  composition?: string;
  lighting?: string;
  settingIdentityIds?: string[];
  propIdentityIds?: string[];
  characterStateIds?: string[];
  sourceRatio: "9:16" | "16:9" | "21:9" | "3:4" | "4:3";
  imageModelOverride?:
    "jimeng-4.0" | "jimeng-4.1" | "jimeng-4.5" | "jimeng-4.6";
  prompt: string;
  negativePrompt: string;
  motion: {
    type: "slow_push_in" | "slow_pull_out" | "pan_horizontal" | "pan_vertical";
    startCrop: EpisodeTimelineNormalizedRect;
    endCrop: EpisodeTimelineNormalizedRect;
    easing: "linear" | "ease_in_out";
  };
  candidates: EpisodeTimelineCandidate[];
  selectedCandidateId?: string;
  generationStatus?: "planned" | "queued" | "generating" | "ready" | "failed";
}

export interface EpisodeTimelineMarker {
  id: string;
  frame: number;
  kind:
    "story_boundary" | "beat" | "downbeat" | "section" | "warning" | "manual";
  label: string;
  data?: Record<string, unknown>;
}

export interface EpisodeTimelineDocument {
  schemaVersion: 2;
  projectId: string;
  episodeId: string;
  revision: number;
  fps: 30;
  primaryAspectRatio: "9:16" | "16:9";
  durationFrames: number;
  manualPaddingFrames: number;
  sourceId: string;
  sourceStartFrame: number;
  sourceEndFrame: number;
  narrationMaster: {
    id: string;
    sha256: string;
    spokenTextSha256: string;
    durationFrames: number;
    audio: {
      path: string;
      sha256: string;
      mediaType: "audio/mpeg" | "audio/wav" | "audio/flac";
    };
  };
  narrationSegments: EpisodeNarrationSegment[];
  subtitleEvents: EpisodeSubtitleEvent[];
  bgmClips: EpisodeTimelineBgmClip[];
  shots: EpisodeTimelineShot[];
  markers: EpisodeTimelineMarker[];
}

export interface CompiledEpisode {
  episode: EpisodeDocument;
  timeline: EpisodeTimelineDocument;
  srt: string;
}

export interface CompileEpisodeTimelinesResult {
  episodes: CompiledEpisode[];
}

const ajv = new Ajv2020({ allErrors: true, strict: true });
addFormats(ajv);
const validateEpisode = ajv.compile<EpisodeDocument>(episodeSchema);
const validateNarrationAlignment =
  ajv.compile<VerifiedNarrationAlignmentArtifact>(narrationAlignmentSchema);
const validateTimeline = ajv.compile<EpisodeTimelineDocument>(timelineSchema);

export function assertVerifiedNarrationAlignmentArtifact(
  value: unknown,
): VerifiedNarrationAlignmentArtifact {
  if (!validateNarrationAlignment(value)) {
    throw new EpisodeTimelineContractProblem(
      "episode_timeline.alignment_invalid",
      schemaIssues(validateNarrationAlignment.errors),
    );
  }
  const timingSegmentIds = new Set<string>();
  const lastSegmentByNarrationUnitId = new Map<string, number>();
  let previousSpokenTextEnd = 0;
  let previousSourceEnd = 0;
  let mappedMode: boolean | undefined;
  for (const [segmentIndex, segment] of value.segments.entries()) {
    const segmentIsMapped = segment.narrationUnitIds.length > 0;
    mappedMode ??= segmentIsMapped;
    if (
      timingSegmentIds.has(segment.timingSegmentId) ||
      segment.spokenTextSpan.startCharacter < previousSpokenTextEnd ||
      segment.spokenTextSpan.endCharacter <=
        segment.spokenTextSpan.startCharacter ||
      mappedMode !== segmentIsMapped ||
      (!segmentIsMapped && segment.sourceSpan !== undefined) ||
      (segment.sourceSpan !== undefined &&
        (segment.sourceSpan.startCharacter < previousSourceEnd ||
          segment.sourceSpan.endCharacter <=
            segment.sourceSpan.startCharacter)) ||
      segment.narrationUnitIds.some((id) => {
        const previousSegment = lastSegmentByNarrationUnitId.get(id);
        return (
          previousSegment !== undefined && previousSegment !== segmentIndex - 1
        );
      })
    ) {
      throw new EpisodeTimelineContractProblem(
        "episode_timeline.alignment_invalid",
        ["alignment.segments"],
      );
    }
    timingSegmentIds.add(segment.timingSegmentId);
    segment.narrationUnitIds.forEach((id) =>
      lastSegmentByNarrationUnitId.set(id, segmentIndex),
    );
    previousSpokenTextEnd = segment.spokenTextSpan.endCharacter;
    if (segment.sourceSpan !== undefined) {
      previousSourceEnd = segment.sourceSpan.endCharacter;
    }
  }
  return value;
}

export function deriveNarrationAlignmentSegments(
  input: Pick<
    NarrationAlignmentAuthorityInput,
    "spokenText" | "analysis" | "narrationMaster"
  >,
): VerifiedNarrationAlignmentSegment[] {
  const sourceMappedMode =
    canonicalNarrationText(
      input.analysis.narrationUnits.map(({ text }) => text).join(""),
    ) === canonicalNarrationText(input.spokenText);
  const unitRanges = [] as Array<{
    id: string;
    sourceSpan: CharacterSpan;
    canonicalStart: number;
    canonicalEnd: number;
  }>;
  let canonicalUnitCursor = 0;
  for (const unit of input.analysis.narrationUnits) {
    const canonicalStart = canonicalUnitCursor;
    canonicalUnitCursor += canonicalNarrationText(unit.text).length;
    unitRanges.push({
      id: unit.id,
      sourceSpan: unit.sourceSpan,
      canonicalStart,
      canonicalEnd: canonicalUnitCursor,
    });
  }

  const timingSpans = deriveNarrationTimingSpans(
    input.spokenText,
    input.narrationMaster.timingSegments,
  );
  let canonicalTimingCursor = 0;
  const segments = input.narrationMaster.timingSegments.map(
    (timing, timingIndex): VerifiedNarrationAlignmentSegment => {
      const { startCharacter, endCharacter } = timingSpans[timingIndex]!;
      const spokenTextSpan = {
        startCharacter,
        endCharacter,
      };
      if (!sourceMappedMode) {
        return {
          timingSegmentId: timing.id,
          narrationUnitIds: [],
          spokenTextSpan,
        };
      }

      const canonicalStart = canonicalTimingCursor;
      canonicalTimingCursor += canonicalNarrationText(timing.text).length;
      const canonicalEnd = canonicalTimingCursor;
      const mappedUnits = unitRanges.filter(
        (unit) =>
          (unit.canonicalStart < canonicalEnd &&
            unit.canonicalEnd > canonicalStart) ||
          (unit.canonicalStart === unit.canonicalEnd &&
            ((timingIndex === 0 && unit.canonicalStart === canonicalStart) ||
              (unit.canonicalStart > canonicalStart &&
                unit.canonicalEnd <= canonicalEnd))),
      );
      if (mappedUnits.length === 0) {
        throw new EpisodeTimelineContractProblem(
          "episode_timeline.alignment_invalid",
          ["segments.semanticMapping"],
        );
      }
      const firstUnit = mappedUnits[0]!;
      const lastUnit = mappedUnits.at(-1)!;
      const hasCompleteUnitBoundaries =
        firstUnit.canonicalStart === canonicalStart &&
        lastUnit.canonicalEnd === canonicalEnd;
      return {
        timingSegmentId: timing.id,
        narrationUnitIds: mappedUnits.map(({ id }) => id),
        spokenTextSpan,
        ...(hasCompleteUnitBoundaries
          ? {
              sourceSpan: {
                startCharacter: firstUnit.sourceSpan.startCharacter,
                endCharacter: lastUnit.sourceSpan.endCharacter,
              },
            }
          : {}),
      };
    },
  );
  return segments;
}

export function narrationTimingTextMatchesSpokenText(
  spokenText: string,
  timingText: string,
): boolean {
  if (spokenText === timingText) {
    return true;
  }
  const canonicalSpokenText = canonicalNarrationText(spokenText);
  return (
    canonicalSpokenText.length > 0 &&
    canonicalSpokenText === canonicalNarrationText(timingText)
  );
}

function deriveNarrationTimingSpans(
  spokenText: string,
  timings: readonly SourceNarrationTimingSegment[],
): CharacterSpan[] {
  const canonicalTimings = timings.map(({ text }) =>
    canonicalNarrationText(text),
  );
  if (
    canonicalTimings.some((text) => text.length === 0) ||
    canonicalTimings.join("") !== canonicalNarrationText(spokenText)
  ) {
    throw new EpisodeTimelineContractProblem(
      "episode_timeline.alignment_invalid",
      ["narrationMaster.timingSegments.spokenTextCoverage"],
    );
  }
  let spokenTextCursor = 0;
  const spans = canonicalTimings.map((timingText) => {
    while (
      spokenTextCursor < spokenText.length &&
      isUnicodeWhitespace(spokenText[spokenTextCursor]!)
    ) {
      spokenTextCursor += 1;
    }
    const startCharacter = spokenTextCursor;
    for (let offset = 0; offset < timingText.length; offset += 1) {
      while (
        spokenTextCursor < spokenText.length &&
        isNarrationSeparator(spokenText[spokenTextCursor]!)
      ) {
        spokenTextCursor += 1;
      }
      if (spokenText[spokenTextCursor] !== timingText[offset]) {
        throw new EpisodeTimelineContractProblem(
          "episode_timeline.alignment_invalid",
          ["narrationMaster.timingSegments.spokenTextCoverage"],
        );
      }
      spokenTextCursor += 1;
    }
    while (
      spokenTextCursor < spokenText.length &&
      isUnicodePunctuation(spokenText[spokenTextCursor]!)
    ) {
      spokenTextCursor += 1;
    }
    return { startCharacter, endCharacter: spokenTextCursor };
  });
  if (!isOnlyUnicodeWhitespace(spokenText.slice(spokenTextCursor))) {
    throw new EpisodeTimelineContractProblem(
      "episode_timeline.alignment_invalid",
      ["narrationMaster.timingSegments.spokenTextCoverage"],
    );
  }
  return spans;
}

export function assertVerifiedNarrationAlignmentAuthority(
  input: NarrationAlignmentAuthorityInput,
): VerifiedNarrationAlignmentArtifact {
  const alignment = assertVerifiedNarrationAlignmentArtifact(input.alignment);
  if (
    input.analysis.sourceId !== input.narrationMaster.sourceId ||
    input.analysis.sourceId !== alignment.sourceId
  ) {
    throw new EpisodeTimelineContractProblem(
      "episode_timeline.alignment_invalid",
      ["sourceId"],
    );
  }
  if (alignment.bindings.analysisSha256 !== input.analysis.sha256) {
    throw new EpisodeTimelineContractProblem(
      "episode_timeline.alignment_invalid",
      ["bindings.analysisSha256"],
    );
  }
  if (
    alignment.bindings.spokenTextSha256 !==
    input.narrationMaster.spokenTextSha256
  ) {
    throw new EpisodeTimelineContractProblem(
      "episode_timeline.alignment_invalid",
      ["bindings.spokenTextSha256"],
    );
  }
  if (
    alignment.bindings.narrationMasterSha256 !== input.narrationMaster.sha256
  ) {
    throw new EpisodeTimelineContractProblem(
      "episode_timeline.alignment_invalid",
      ["bindings.narrationMasterSha256"],
    );
  }
  const expectedSegments = deriveNarrationAlignmentSegments(input);
  if (!sameAlignmentSegments(alignment.segments, expectedSegments)) {
    throw new EpisodeTimelineContractProblem(
      "episode_timeline.alignment_invalid",
      ["segments.semanticMapping"],
    );
  }
  return alignment;
}

export function assertEpisodeDocument(value: unknown): EpisodeDocument {
  if (!validateEpisode(value)) {
    throw new EpisodeTimelineContractProblem(
      "episode_timeline.schema_invalid",
      schemaIssues(validateEpisode.errors),
    );
  }
  const actualDurationFrames = value.sourceEndFrame - value.sourceStartFrame;
  const expectedPadding = expectedManualPadding(
    value.sourceStartFrame,
    value.sourceEndFrame,
    value.narrationMasterDurationFrames,
  );
  if (
    ![
      value.ordinal,
      value.narrationMasterDurationFrames,
      value.sourceStartFrame,
      value.sourceEndFrame,
      value.actualDurationFrames,
      value.manualPaddingFrames,
    ].every(Number.isSafeInteger) ||
    value.sourceEndFrame <= value.sourceStartFrame ||
    value.sourceEndFrame > value.narrationMasterDurationFrames ||
    value.actualDurationFrames !== actualDurationFrames ||
    value.manualPaddingFrames !== expectedPadding ||
    (actualDurationFrames < MINIMUM_EPISODE_FRAMES &&
      !(
        value.sourceStartFrame === 0 &&
        value.sourceEndFrame === value.narrationMasterDurationFrames
      )) ||
    value.sourceEndFrame < value.narrationMasterDurationFrames !==
      (value.endBoundaryCandidateId !== null)
  ) {
    throw new EpisodeTimelineContractProblem(
      "episode_timeline.semantic_invalid",
      ["episode.authority"],
    );
  }
  return value;
}

export function assertEpisodeTimelineDocument(
  value: unknown,
): EpisodeTimelineDocument {
  if (!validateTimeline(value)) {
    throw new EpisodeTimelineContractProblem(
      "episode_timeline.schema_invalid",
      schemaIssues(validateTimeline.errors),
    );
  }
  const expectedDuration = value.sourceEndFrame - value.sourceStartFrame;
  const expectedPadding = expectedManualPadding(
    value.sourceStartFrame,
    value.sourceEndFrame,
    value.narrationMaster.durationFrames,
  );
  if (
    !timelineIntegersAreSafe(value) ||
    value.sourceEndFrame <= value.sourceStartFrame ||
    value.sourceEndFrame > value.narrationMaster.durationFrames ||
    value.durationFrames !== expectedDuration ||
    value.manualPaddingFrames !== expectedPadding ||
    (expectedDuration < MINIMUM_EPISODE_FRAMES &&
      !(
        value.sourceStartFrame === 0 &&
        value.sourceEndFrame === value.narrationMaster.durationFrames
      ))
  ) {
    throw new EpisodeTimelineContractProblem(
      "episode_timeline.semantic_invalid",
      ["timeline.authority"],
    );
  }

  assertOrderedTimelineRanges(value.narrationSegments, value.durationFrames);
  assertOrderedTimelineRanges(value.subtitleEvents, value.durationFrames);
  assertTimelineRanges(value.bgmClips, value.durationFrames);
  assertTimelineRanges(value.shots, value.durationFrames);
  const narrationSegmentIds = new Set<string>();
  const timingSegmentIds = new Set<string>();
  for (const segment of value.narrationSegments) {
    if (
      narrationSegmentIds.has(segment.id) ||
      timingSegmentIds.has(segment.timingSegmentId) ||
      segment.spokenTextSpan.endCharacter <=
        segment.spokenTextSpan.startCharacter ||
      (segment.sourceSpan !== undefined &&
        segment.sourceSpan.endCharacter <= segment.sourceSpan.startCharacter)
    ) {
      throw new EpisodeTimelineContractProblem(
        "episode_timeline.semantic_invalid",
        ["timeline.narrationSegments"],
      );
    }
    narrationSegmentIds.add(segment.id);
    timingSegmentIds.add(segment.timingSegmentId);
  }
  const subtitleIds = new Set<string>();
  for (const subtitle of value.subtitleEvents) {
    if (
      subtitleIds.has(subtitle.id) ||
      subtitle.spokenTextSpan.endCharacter <=
        subtitle.spokenTextSpan.startCharacter ||
      (subtitle.sourceSpan !== undefined &&
        subtitle.sourceSpan.endCharacter <=
          subtitle.sourceSpan.startCharacter) ||
      subtitle.narrationSegmentIds.some(
        (segmentId) => !narrationSegmentIds.has(segmentId),
      )
    ) {
      throw new EpisodeTimelineContractProblem(
        "episode_timeline.semantic_invalid",
        ["timeline.subtitleEvents"],
      );
    }
    subtitleIds.add(subtitle.id);
  }
  if (
    value.bgmClips.some(
      ({ sourceInFrame, sourceOutFrame }) => sourceOutFrame <= sourceInFrame,
    )
  ) {
    throw new EpisodeTimelineContractProblem(
      "episode_timeline.semantic_invalid",
      ["timeline.bgmClips"],
    );
  }
  if (value.markers.some(({ frame }) => frame > value.durationFrames)) {
    throw new EpisodeTimelineContractProblem(
      "episode_timeline.semantic_invalid",
      ["timeline.markers"],
    );
  }
  return value;
}

function timelineIntegersAreSafe(value: EpisodeTimelineDocument): boolean {
  const integers = [
    value.revision,
    value.durationFrames,
    value.manualPaddingFrames,
    value.sourceStartFrame,
    value.sourceEndFrame,
    value.narrationMaster.durationFrames,
    ...value.narrationSegments.flatMap((segment) => [
      segment.startFrame,
      segment.endFrame,
      segment.spokenTextSpan.startCharacter,
      segment.spokenTextSpan.endCharacter,
      ...(segment.sourceSpan === undefined
        ? []
        : [segment.sourceSpan.startCharacter, segment.sourceSpan.endCharacter]),
    ]),
    ...value.subtitleEvents.flatMap((subtitle) => [
      subtitle.startFrame,
      subtitle.endFrame,
      subtitle.spokenTextSpan.startCharacter,
      subtitle.spokenTextSpan.endCharacter,
      ...(subtitle.lineBreakAfterCharacter === undefined
        ? []
        : [subtitle.lineBreakAfterCharacter]),
      ...(subtitle.sourceSpan === undefined
        ? []
        : [
            subtitle.sourceSpan.startCharacter,
            subtitle.sourceSpan.endCharacter,
          ]),
    ]),
    ...value.bgmClips.flatMap((clip) => [
      clip.startFrame,
      clip.endFrame,
      clip.sourceInFrame,
      clip.sourceOutFrame,
      ...(clip.fadeInFrames === undefined ? [] : [clip.fadeInFrames]),
      ...(clip.fadeOutFrames === undefined ? [] : [clip.fadeOutFrames]),
    ]),
    ...value.shots.flatMap((shot) => [
      shot.startFrame,
      shot.endFrame,
      ...shot.candidates.flatMap((candidate) => [
        candidate.ordinal,
        ...(candidate.width === undefined ? [] : [candidate.width]),
        ...(candidate.height === undefined ? [] : [candidate.height]),
      ]),
    ]),
    ...value.markers.map(({ frame }) => frame),
  ];
  return integers.every(Number.isSafeInteger);
}

function assertTimelineRanges(
  ranges: readonly { startFrame: number; endFrame: number }[],
  durationFrames: number,
): void {
  for (const range of ranges) {
    if (range.endFrame <= range.startFrame || range.endFrame > durationFrames) {
      throw new EpisodeTimelineContractProblem(
        "episode_timeline.semantic_invalid",
        ["timeline.frameRanges"],
      );
    }
  }
}

function assertOrderedTimelineRanges(
  ranges: readonly { startFrame: number; endFrame: number }[],
  durationFrames: number,
): void {
  let previousEndFrame = 0;
  for (const range of ranges) {
    if (
      range.startFrame < previousEndFrame ||
      range.endFrame <= range.startFrame ||
      range.endFrame > durationFrames
    ) {
      throw new EpisodeTimelineContractProblem(
        "episode_timeline.semantic_invalid",
        ["timeline.frameRanges"],
      );
    }
    previousEndFrame = range.endFrame;
  }
}

function expectedManualPadding(
  sourceStartFrame: number,
  sourceEndFrame: number,
  masterDurationFrames: number,
): number {
  const actualDurationFrames = sourceEndFrame - sourceStartFrame;
  return sourceStartFrame === 0 &&
    sourceEndFrame === masterDurationFrames &&
    actualDurationFrames < MINIMUM_EPISODE_FRAMES
    ? MINIMUM_EPISODE_FRAMES - actualDurationFrames
    : 0;
}

function schemaIssues(
  errors:
    readonly { instancePath: string; keyword: string }[] | null | undefined,
): string[] {
  return (errors ?? []).map(
    ({ instancePath, keyword }) => `${instancePath || "/"}:${keyword}`,
  );
}

function sameAlignmentSegments(
  actual: readonly VerifiedNarrationAlignmentSegment[],
  expected: readonly VerifiedNarrationAlignmentSegment[],
): boolean {
  return (
    actual.length === expected.length &&
    actual.every((segment, index) => {
      const expectedSegment = expected[index]!;
      return (
        segment.timingSegmentId === expectedSegment.timingSegmentId &&
        sameStringSequence(
          segment.narrationUnitIds,
          expectedSegment.narrationUnitIds,
        ) &&
        sameCharacterSpan(
          segment.spokenTextSpan,
          expectedSegment.spokenTextSpan,
        ) &&
        ((segment.sourceSpan === undefined &&
          expectedSegment.sourceSpan === undefined) ||
          (segment.sourceSpan !== undefined &&
            expectedSegment.sourceSpan !== undefined &&
            sameCharacterSpan(segment.sourceSpan, expectedSegment.sourceSpan)))
      );
    })
  );
}

function sameStringSequence(
  actual: readonly string[],
  expected: readonly string[],
): boolean {
  return (
    actual.length === expected.length &&
    actual.every((value, index) => value === expected[index])
  );
}

function sameCharacterSpan(
  actual: CharacterSpan,
  expected: CharacterSpan,
): boolean {
  return (
    actual.startCharacter === expected.startCharacter &&
    actual.endCharacter === expected.endCharacter
  );
}

function isUnicodeWhitespace(value: string): boolean {
  return /^\p{White_Space}$/u.test(value);
}

function isOnlyUnicodeWhitespace(value: string): boolean {
  return /^\p{White_Space}*$/u.test(value);
}

function withoutUnicodeWhitespace(value: string): string {
  return value.replace(/\p{White_Space}/gu, "");
}

function canonicalNarrationText(value: string): string {
  return value.replace(/[\p{White_Space}\p{P}]/gu, "");
}

function isNarrationSeparator(value: string): boolean {
  return /^[\p{White_Space}\p{P}]$/u.test(value);
}

function isUnicodePunctuation(value: string): boolean {
  return /^\p{P}$/u.test(value);
}
