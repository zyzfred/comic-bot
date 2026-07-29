export type EpisodeRenderTarget = "preview" | "final";

export interface StartEpisodeRenderInput {
  episodeId: string;
  target: EpisodeRenderTarget;
  expectedProjectRevision: string;
  expectedTimelineRevision: number;
  expectedCandidateManifestRevision: number;
  expectedSelectionManifestRevision: number;
}

export interface CancelEpisodeRenderInput {
  episodeId: string;
  runId: string;
}

export type EpisodeRenderStatus =
  | "not_started"
  | "ready"
  | "preparing"
  | "running"
  | "failed"
  | "cancelled"
  | "complete";

export interface EpisodeFinalTimelineSummary {
  revision: number;
  durationFrames: number;
  fps: 30;
  width: 1_440 | 2_560;
  height: 1_440 | 2_560;
  subtitleCount: number;
  shotCount: number;
}

/** Main/Utility-only authority reference. Never expose relativePath to Renderer. */
export interface EpisodeRenderMediaReference {
  episodeId: string;
  kind: EpisodeRenderTarget;
  projectRevision: string;
  timelineRevision: number;
  renderManifestRevision: number;
  relativePath: string;
  sha256: string;
  bytes: number;
  mediaType: "video/mp4";
}

export interface EpisodeRenderOutputSummary {
  kind: EpisodeRenderTarget;
  sha256: string;
  bytes: number;
  frameCount: number;
  fps: 30;
  width: 1_440 | 2_560;
  height: 1_440 | 2_560;
}

export interface EpisodeRenderManualPaddingWarning {
  code: "render.manual_padding";
  frames: number;
  seconds: number;
  blocking: false;
}

export interface EpisodeRenderSnapshot {
  projectRevision: string;
  timelineRevision: number;
  episodeId: string;
  runId: string | null;
  status: EpisodeRenderStatus;
  activeTarget: EpisodeRenderTarget | null;
  /** Terminal failed/cancelled target that may be started again. */
  retryTarget: EpisodeRenderTarget | null;
  completedShotCount: number;
  totalShotCount: number;
  finalTimeline: EpisodeFinalTimelineSummary | null;
  preview: EpisodeRenderOutputSummary | null;
  final: EpisodeRenderOutputSummary | null;
  warning: EpisodeRenderManualPaddingWarning | null;
  problem: null | {
    code: string;
    retryable: boolean;
  };
}

export class RenderApiProblem extends Error {
  constructor(
    readonly code:
      | "render.snapshot_invalid"
      | "render.media_reference_invalid",
  ) {
    super(code);
    this.name = "RenderApiProblem";
  }
}

const sha256Pattern = /^[a-f0-9]{64}$/u;
const episodeIdPattern = /^episode_[A-Za-z0-9_-]{1,152}$/u;
const runIdPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,255}$/u;
const problemCodePattern = /^render\.[a-z0-9_.-]{1,120}$/u;
const maximumDurationFrames = 30 * 60 * 60 * 12;
const maximumOutputBytes = 64 * 1024 * 1024 * 1024;
const maximumShots = 4_096;
const maximumSubtitles = 100_000;
const maximumRevision = Number.MAX_SAFE_INTEGER;

export function assertValidEpisodeRenderSnapshot(
  value: unknown,
  expectedEpisodeId: string,
): EpisodeRenderSnapshot {
  const invalid = () => {
    throw new RenderApiProblem("render.snapshot_invalid");
  };
  assertRenderApiResourceBudget(value, invalid);
  if (
    !episodeIdPattern.test(expectedEpisodeId) ||
    !hasExactKeys(value, [
      "projectRevision",
      "timelineRevision",
      "episodeId",
      "runId",
      "status",
      "activeTarget",
      "retryTarget",
      "completedShotCount",
      "totalShotCount",
      "finalTimeline",
      "preview",
      "final",
      "warning",
      "problem",
    ])
  ) {
    return invalid();
  }
  const snapshot = value as Record<string, unknown>;
  const status = snapshot.status;
  const active = status === "preparing" || status === "running";
  const retryableTerminal = status === "failed" || status === "cancelled";
  if (
    !matches(sha256Pattern, snapshot.projectRevision) ||
    !integerInRange(snapshot.timelineRevision, 1, maximumRevision) ||
    snapshot.episodeId !== expectedEpisodeId ||
    !isRenderStatus(status) ||
    (active
      ? !matches(runIdPattern, snapshot.runId) ||
        !isRenderTarget(snapshot.activeTarget) ||
        snapshot.retryTarget !== null
      : retryableTerminal
        ? snapshot.runId !== null ||
          snapshot.activeTarget !== null ||
          !isRenderTarget(snapshot.retryTarget)
        : snapshot.runId !== null ||
          snapshot.activeTarget !== null ||
          snapshot.retryTarget !== null) ||
    !integerInRange(snapshot.completedShotCount, 0, maximumShots) ||
    !integerInRange(snapshot.totalShotCount, 0, maximumShots) ||
    (snapshot.completedShotCount as number) >
      (snapshot.totalShotCount as number)
  ) {
    return invalid();
  }

  const finalTimeline = validateFinalTimelineSummary(
    snapshot.finalTimeline,
    invalid,
  );
  if (
    (finalTimeline === null &&
      (snapshot.totalShotCount !== 0 ||
        snapshot.completedShotCount !== 0 ||
        !["not_started", "ready", "preparing"].includes(status))) ||
    (finalTimeline !== null &&
      (snapshot.totalShotCount !== finalTimeline.shotCount ||
        (status === "not_started" && snapshot.totalShotCount !== 0)))
  ) {
    return invalid();
  }
  const preview = validateOutputSummary(
    snapshot.preview,
    "preview",
    finalTimeline,
    invalid,
  );
  const final = validateOutputSummary(
    snapshot.final,
    "final",
    finalTimeline,
    invalid,
  );
  if (
    (status === "complete" && final === null) ||
    (finalTimeline === null && (preview !== null || final !== null))
  ) {
    return invalid();
  }
  validateManualPaddingWarning(snapshot.warning, invalid);
  validateRenderProblem(snapshot.problem, status, invalid);
  return value as unknown as EpisodeRenderSnapshot;
}

export function assertValidEpisodeRenderMediaReference(
  value: unknown,
  expected: Readonly<{
    episodeId: string;
    kind: EpisodeRenderTarget;
  }>,
): EpisodeRenderMediaReference {
  const invalid = () => {
    throw new RenderApiProblem("render.media_reference_invalid");
  };
  assertRenderApiResourceBudget(value, invalid);
  if (
    !episodeIdPattern.test(expected.episodeId) ||
    !isRenderTarget(expected.kind) ||
    !hasExactKeys(value, [
      "episodeId",
      "kind",
      "projectRevision",
      "timelineRevision",
      "renderManifestRevision",
      "relativePath",
      "sha256",
      "bytes",
      "mediaType",
    ])
  ) {
    return invalid();
  }
  const reference = value as Record<string, unknown>;
  if (
    reference.episodeId !== expected.episodeId ||
    reference.kind !== expected.kind ||
    !matches(sha256Pattern, reference.projectRevision) ||
    !integerInRange(reference.timelineRevision, 1, maximumRevision) ||
    !integerInRange(reference.renderManifestRevision, 1, maximumRevision) ||
    reference.relativePath !==
      `episodes/${expected.episodeId}/renders/${expected.kind}.mp4` ||
    !matches(sha256Pattern, reference.sha256) ||
    !integerInRange(reference.bytes, 1, maximumOutputBytes) ||
    reference.mediaType !== "video/mp4"
  ) {
    return invalid();
  }
  return value as unknown as EpisodeRenderMediaReference;
}

function validateFinalTimelineSummary(
  value: unknown,
  invalid: () => never,
): EpisodeFinalTimelineSummary | null {
  if (value === null) return null;
  if (
    !hasExactKeys(value, [
      "revision",
      "durationFrames",
      "fps",
      "width",
      "height",
      "subtitleCount",
      "shotCount",
    ])
  ) {
    return invalid();
  }
  const summary = value as Record<string, unknown>;
  if (
    !integerInRange(summary.revision, 1, maximumRevision) ||
    !integerInRange(summary.durationFrames, 1, maximumDurationFrames) ||
    summary.fps !== 30 ||
    !validRenderDimensions(summary.width, summary.height) ||
    !integerInRange(summary.subtitleCount, 0, maximumSubtitles) ||
    !integerInRange(summary.shotCount, 1, maximumShots)
  ) {
    return invalid();
  }
  return value as unknown as EpisodeFinalTimelineSummary;
}

function validateOutputSummary(
  value: unknown,
  expectedKind: EpisodeRenderTarget,
  finalTimeline: EpisodeFinalTimelineSummary | null,
  invalid: () => never,
): EpisodeRenderOutputSummary | null {
  if (value === null) return null;
  if (
    finalTimeline === null ||
    !hasExactKeys(value, [
      "kind",
      "sha256",
      "bytes",
      "frameCount",
      "fps",
      "width",
      "height",
    ])
  ) {
    return invalid();
  }
  const output = value as Record<string, unknown>;
  if (
    output.kind !== expectedKind ||
    !matches(sha256Pattern, output.sha256) ||
    !integerInRange(output.bytes, 1, maximumOutputBytes) ||
    output.frameCount !== finalTimeline.durationFrames ||
    output.fps !== 30 ||
    output.width !== finalTimeline.width ||
    output.height !== finalTimeline.height
  ) {
    return invalid();
  }
  return value as unknown as EpisodeRenderOutputSummary;
}

function validateManualPaddingWarning(
  value: unknown,
  invalid: () => never,
): void {
  if (value === null) return;
  if (
    !hasExactKeys(value, ["code", "frames", "seconds", "blocking"])
  ) {
    return invalid();
  }
  const warning = value as Record<string, unknown>;
  if (
    warning.code !== "render.manual_padding" ||
    !integerInRange(warning.frames, 1, maximumDurationFrames) ||
    warning.seconds !== (warning.frames as number) / 30 ||
    warning.blocking !== false
  ) {
    return invalid();
  }
}

function validateRenderProblem(
  value: unknown,
  status: EpisodeRenderStatus,
  invalid: () => never,
): void {
  const terminalProblem = status === "failed" || status === "cancelled";
  if (value === null) {
    if (terminalProblem) return invalid();
    return;
  }
  if (!terminalProblem || !hasExactKeys(value, ["code", "retryable"])) {
    return invalid();
  }
  const problem = value as Record<string, unknown>;
  if (
    !matches(problemCodePattern, problem.code) ||
    typeof problem.retryable !== "boolean" ||
    (status === "cancelled" &&
      problem.code !== "render.cancelled" &&
      problem.code !== "render.interrupted")
  ) {
    return invalid();
  }
}

function validRenderDimensions(width: unknown, height: unknown): boolean {
  return (
    (width === 2_560 && height === 1_440) ||
    (width === 1_440 && height === 2_560)
  );
}

function isRenderTarget(value: unknown): value is EpisodeRenderTarget {
  return value === "preview" || value === "final";
}

function isRenderStatus(value: unknown): value is EpisodeRenderStatus {
  return [
    "not_started",
    "ready",
    "preparing",
    "running",
    "failed",
    "cancelled",
    "complete",
  ].includes(value as EpisodeRenderStatus);
}

function integerInRange(
  value: unknown,
  minimum: number,
  maximum: number,
): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= minimum &&
    value <= maximum
  );
}

function hasExactKeys(
  value: unknown,
  expectedKeys: readonly string[],
): value is Record<string, unknown> {
  if (!isPlainRecord(value)) return false;
  const actualKeys = Object.keys(value).sort(compareCodeUnits);
  const sortedExpected = [...expectedKeys].sort(compareCodeUnits);
  return (
    actualKeys.length === sortedExpected.length &&
    actualKeys.every((key, index) => key === sortedExpected[index])
  );
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value) as unknown;
  return prototype === Object.prototype || prototype === null;
}

function assertRenderApiResourceBudget(
  value: unknown,
  invalid: () => never,
): void {
  const stack: Array<{ value: unknown; depth: number }> = [
    { value, depth: 0 },
  ];
  const seen = new Set<object>();
  let nodes = 0;
  let stringCharacters = 0;
  while (stack.length > 0) {
    const current = stack.pop()!;
    nodes += 1;
    if (nodes > 256 || current.depth > 8) return invalid();
    if (typeof current.value === "string") {
      stringCharacters += current.value.length;
      if (stringCharacters > 16_384) return invalid();
      continue;
    }
    if (typeof current.value !== "object" || current.value === null) continue;
    if (seen.has(current.value)) return invalid();
    seen.add(current.value);
    if (Array.isArray(current.value)) {
      if (current.value.length > 256) return invalid();
      for (const item of current.value) {
        stack.push({ value: item, depth: current.depth + 1 });
      }
      continue;
    }
    if (!isPlainRecord(current.value)) return invalid();
    const keys = Object.keys(current.value);
    if (keys.length > 64) return invalid();
    for (const key of keys) {
      const descriptor = Object.getOwnPropertyDescriptor(current.value, key);
      if (
        descriptor === undefined ||
        descriptor.get !== undefined ||
        descriptor.set !== undefined
      ) {
        return invalid();
      }
      stringCharacters += key.length;
      if (stringCharacters > 16_384) return invalid();
      stack.push({ value: descriptor.value, depth: current.depth + 1 });
    }
  }
}

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function matches(pattern: RegExp, value: unknown): value is string {
  return typeof value === "string" && pattern.test(value);
}
