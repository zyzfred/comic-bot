import type {
  CandidateImageMediaType,
  CandidateImageOrdinal,
} from "./candidate-image-contract";
import { isImageStylePrefix } from "./image-generation-style";

export type CandidateImageBrowserModel =
  | "jimeng-4.0"
  | "jimeng-4.1"
  | "jimeng-4.5"
  | "jimeng-4.6"
  | "jimeng-5.0-lite";
export type CandidateImageSourceRatio =
  | "9:16"
  | "16:9"
  | "21:9"
  | "3:4"
  | "4:3";

export type CandidateImageShotStatus =
  | "not_started"
  | "running"
  | "waiting_for_user"
  | "partial"
  | "ready"
  | "failed"
  | "stale";

export type EpisodeCandidateImagesStatus =
  | "not_started"
  | "running"
  | "waiting_for_user"
  | "partial"
  | "ready"
  | "failed"
  | "stale";

export interface CandidateImageProjection {
  id: string;
  ordinal: CandidateImageOrdinal;
  sha256: string;
  mediaType: CandidateImageMediaType;
  bytes: number;
  width: number;
  height: number;
}

export interface CandidateImageSelectionProjection {
  candidateId: string;
  ordinal: CandidateImageOrdinal;
  sha256: string;
  mode: "default" | "manual";
}

export interface CandidateImageShotProjection {
  shotId: string;
  prompt: string;
  negativePrompt: string;
  model: CandidateImageBrowserModel;
  sourceRatio: CandidateImageSourceRatio;
  generationInputSha256: string;
  status: CandidateImageShotStatus;
  attempts: number;
  candidates: CandidateImageProjection[];
  failedOrdinals: CandidateImageOrdinal[];
  selection: CandidateImageSelectionProjection | null;
  canContinueSubmittedTask?: boolean;
  problem: null | { code: string; retryable: boolean };
}

export interface CandidateImagesHumanInteraction {
  id: string;
  shotId: string;
  kind: "login_required" | "verification_required" | "recovery_required";
}

export interface EpisodeCandidateImagesSnapshot {
  projectRevision: string;
  projectImageModel: CandidateImageBrowserModel;
  projectImageStylePrefix?: string;
  episodeId: string;
  promptManifestRevision: number | null;
  candidateManifestRevision: number | null;
  selectionManifestRevision: number | null;
  status: EpisodeCandidateImagesStatus;
  requestedCandidates: 4;
  totalShotCount: number;
  completedShotCount: number;
  shots: CandidateImageShotProjection[];
  interaction: CandidateImagesHumanInteraction | null;
}

export function assertValidEpisodeCandidateImagesSnapshot(
  value: unknown,
  expectedEpisodeId: string,
): EpisodeCandidateImagesSnapshot {
  if (
    !isRecord(value) ||
    ![
      [
        "candidateManifestRevision",
        "completedShotCount",
        "episodeId",
        "interaction",
        "projectImageModel",
        "projectRevision",
        "promptManifestRevision",
        "requestedCandidates",
        "selectionManifestRevision",
        "shots",
        "status",
        "totalShotCount",
      ],
      [
        "candidateManifestRevision",
        "completedShotCount",
        "episodeId",
        "interaction",
        "projectImageModel",
        "projectImageStylePrefix",
        "projectRevision",
        "promptManifestRevision",
        "requestedCandidates",
        "selectionManifestRevision",
        "shots",
        "status",
        "totalShotCount",
      ],
    ].some((keys) => hasExactKeys(value, keys)) ||
    !/^episode_[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/u.test(expectedEpisodeId) ||
    !isSha256(value.projectRevision) ||
    !browserModel(value.projectImageModel) ||
    ("projectImageStylePrefix" in value &&
      !isImageStylePrefix(value.projectImageStylePrefix)) ||
    value.episodeId !== expectedEpisodeId ||
    value.requestedCandidates !== 4 ||
    !Number.isSafeInteger(value.totalShotCount) ||
    Number(value.totalShotCount) < 0 ||
    Number(value.totalShotCount) > 4_096 ||
    !Number.isSafeInteger(value.completedShotCount) ||
    Number(value.completedShotCount) < 0 ||
    Number(value.completedShotCount) > Number(value.totalShotCount) ||
    !isExactArray(value.shots) ||
    value.shots.length !== value.totalShotCount ||
    !candidateRevision(value.promptManifestRevision) ||
    !candidateRevision(value.candidateManifestRevision) ||
    !candidateRevision(value.selectionManifestRevision) ||
    !episodeStatus(value.status)
  ) {
    throw new TypeError("Invalid Episode Candidate Images snapshot.");
  }

  const shots: CandidateImageShotProjection[] = [];
  for (const shot of value.shots) {
    assertCandidateShot(shot);
    shots.push(shot);
  }
  if (new Set(shots.map(({ shotId }) => shotId)).size !== shots.length) {
    throw new TypeError("Invalid Episode Candidate Images snapshot.");
  }
  if (
    (value.selectionManifestRevision !== null &&
      value.candidateManifestRevision === null) ||
    (value.candidateManifestRevision !== null &&
      value.promptManifestRevision === null) ||
    (value.candidateManifestRevision === null &&
      shots.some(({ candidates }) => candidates.length > 0)) ||
    (value.promptManifestRevision === null && shots.length > 0)
  ) {
    throw new TypeError("Invalid Candidate Images authority hierarchy.");
  }
  if (
    value.selectionManifestRevision === null &&
    shots.some(({ selection }) => selection !== null)
  ) {
    throw new TypeError("Invalid Candidate Images selection authority.");
  }
  if (
    value.selectionManifestRevision !== null &&
    shots.some(
      ({ candidates, selection }) =>
        (candidates.length > 0) !== (selection !== null),
    )
  ) {
    throw new TypeError("Invalid Candidate Images selection coverage.");
  }
  const completedShotCount = shots.filter(
    ({ status }) => status === "ready" || status === "partial",
  ).length;
  if (
    value.completedShotCount !== completedShotCount ||
    value.status !== aggregateEpisodeStatus(shots)
  ) {
    throw new TypeError("Invalid Candidate Images progress.");
  }

  if (!isInteractionProjection(value.interaction)) {
    throw new TypeError("Invalid Candidate Images interaction.");
  }
  const interaction = value.interaction;
  if (
    interaction !== null &&
    !shots.some(
      ({ shotId, status }) =>
        shotId === interaction.shotId && status === "waiting_for_user",
    )
  ) {
    throw new TypeError("Invalid Candidate Images interaction.");
  }
  if (
    (value.status === "waiting_for_user") !== (interaction !== null) ||
    shots.filter(({ status }) => status === "waiting_for_user").length > 1
  ) {
    throw new TypeError("Invalid Candidate Images takeover state.");
  }
  return {
    projectRevision: value.projectRevision,
    projectImageModel: value.projectImageModel,
    ...("projectImageStylePrefix" in value
      ? { projectImageStylePrefix: value.projectImageStylePrefix as string }
      : {}),
    episodeId: value.episodeId,
    promptManifestRevision: value.promptManifestRevision as number | null,
    candidateManifestRevision: value.candidateManifestRevision as number | null,
    selectionManifestRevision: value.selectionManifestRevision as number | null,
    status: value.status,
    requestedCandidates: 4,
    totalShotCount: value.totalShotCount as number,
    completedShotCount: value.completedShotCount as number,
    shots: shots.map((shot) => ({
      shotId: shot.shotId,
      prompt: shot.prompt,
      negativePrompt: shot.negativePrompt,
      model: shot.model,
      sourceRatio: shot.sourceRatio,
      generationInputSha256: shot.generationInputSha256,
      status: shot.status,
      attempts: shot.attempts,
      candidates: shot.candidates.map((candidate) => ({
        id: candidate.id,
        ordinal: candidate.ordinal,
        sha256: candidate.sha256,
        mediaType: candidate.mediaType,
        bytes: candidate.bytes,
        width: candidate.width,
        height: candidate.height,
      })),
      failedOrdinals: [...shot.failedOrdinals],
      selection:
        shot.selection === null
          ? null
          : {
              candidateId: shot.selection.candidateId,
              ordinal: shot.selection.ordinal,
              sha256: shot.selection.sha256,
              mode: shot.selection.mode,
            },
      ...(shot.canContinueSubmittedTask === undefined
        ? {}
        : { canContinueSubmittedTask: shot.canContinueSubmittedTask }),
      problem:
        shot.problem === null
          ? null
          : {
              code: shot.problem.code,
              retryable: shot.problem.retryable,
            },
    })),
    interaction:
      interaction === null
        ? null
        : {
            id: interaction.id,
            shotId: interaction.shotId,
            kind: interaction.kind,
          },
  };
}

function assertCandidateShot(
  shot: unknown,
): asserts shot is CandidateImageShotProjection {
  if (
    !isRecord(shot) ||
    ![
      [
        "attempts",
        "candidates",
        "failedOrdinals",
        "generationInputSha256",
        "model",
        "negativePrompt",
        "problem",
        "prompt",
        "selection",
        "shotId",
        "sourceRatio",
        "status",
      ],
      [
        "attempts",
        "candidates",
        "canContinueSubmittedTask",
        "failedOrdinals",
        "generationInputSha256",
        "model",
        "negativePrompt",
        "problem",
        "prompt",
        "selection",
        "shotId",
        "sourceRatio",
        "status",
      ],
    ].some((keys) => hasExactKeys(shot, keys)) ||
    typeof shot.shotId !== "string" ||
    !/^shot_[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/u.test(shot.shotId) ||
    !isSha256(shot.generationInputSha256) ||
    typeof shot.prompt !== "string" ||
    shot.prompt.length < 1 ||
    shot.prompt.length > 8_192 ||
    shot.negativePrompt !== "" ||
    !browserModel(shot.model) ||
    !sourceRatio(shot.sourceRatio) ||
    !shotStatus(shot.status) ||
    !Number.isSafeInteger(shot.attempts) ||
    Number(shot.attempts) < 0 ||
    Number(shot.attempts) > 10 ||
    !isExactArray(shot.candidates) ||
    shot.candidates.length > 4 ||
    !isExactArray(shot.failedOrdinals) ||
    shot.failedOrdinals.length > 4 ||
    !shot.failedOrdinals.every(isCandidateOrdinal) ||
    !isCandidateImageSelectionProjection(shot.selection)
  ) {
    throw new TypeError("Invalid Candidate Images Shot.");
  }

  if (
    "canContinueSubmittedTask" in shot &&
    typeof shot.canContinueSubmittedTask !== "boolean"
  ) {
    throw new TypeError("Invalid Candidate Images continuation capability.");
  }

  const candidates: CandidateImageProjection[] = [];
  const shotId = shot.shotId as string;
  for (const candidate of shot.candidates) {
    assertCandidateImage(candidate);
    candidates.push(candidate);
  }
  const selection = shot.selection as
    | CandidateImageSelectionProjection
    | null;
  if (!isProblemProjection(shot.problem)) {
    throw new TypeError("Invalid Candidate Images problem.");
  }

  if (
    shot.canContinueSubmittedTask === true &&
    (shot.status !== "failed" ||
      shot.problem === null ||
      shot.problem.retryable !== true)
  ) {
    throw new TypeError("Invalid Candidate Images continuation state.");
  }

  const ordinals = candidates.map(({ ordinal }) => ordinal);
  if (
    new Set(ordinals).size !== ordinals.length ||
    candidates.some(
      ({ id, ordinal }) =>
        id !==
        `candidate_${shotId.slice("shot_".length)}_${String(ordinal).padStart(2, "0")}`,
    ) ||
    new Set(shot.failedOrdinals).size !== shot.failedOrdinals.length ||
    shot.failedOrdinals.some((ordinal) => ordinals.includes(ordinal)) ||
    (selection !== null &&
      !candidates.some(
        (candidate) =>
          candidate.id === selection.candidateId &&
          candidate.ordinal === selection.ordinal &&
          candidate.sha256 === selection.sha256,
      )) ||
    (selection?.mode === "default" &&
      selection.ordinal !== Math.min(...ordinals))
  ) {
    throw new TypeError("Invalid Candidate Images Shot.");
  }

  const successfulOrdinals = new Set(candidates.map(({ ordinal }) => ordinal));
  const missingOrdinals = [1, 2, 3, 4].filter(
    (ordinal) => !successfulOrdinals.has(ordinal as CandidateImageOrdinal),
  );
  if (
    (shot.status === "ready" &&
      (candidates.length !== 4 || shot.failedOrdinals.length !== 0)) ||
    (shot.status === "partial" &&
      (candidates.length < 1 ||
        candidates.length > 3 ||
        shot.failedOrdinals.join(",") !== missingOrdinals.join(","))) ||
    (!["ready", "partial"].includes(shot.status) &&
      (candidates.length !== 0 || shot.failedOrdinals.length !== 0)) ||
    (shot.status === "failed" && shot.problem === null) ||
    (shot.problem !== null &&
      shot.status !== "failed" &&
      shot.status !== "partial")
  ) {
    throw new TypeError("Invalid Candidate Images Shot state.");
  }
}

function isCandidateImageSelectionProjection(
  value: unknown,
): value is CandidateImageSelectionProjection | null {
  return (
    value === null ||
    (isRecord(value) &&
      hasExactKeys(value, ["candidateId", "mode", "ordinal", "sha256"]) &&
      typeof value.candidateId === "string" &&
      /^candidate_[A-Za-z0-9][A-Za-z0-9._-]{0,191}$/u.test(
        value.candidateId,
      ) &&
      isCandidateOrdinal(value.ordinal) &&
      isSha256(value.sha256) &&
      (value.mode === "default" || value.mode === "manual"))
  );
}

function assertCandidateImage(
  candidate: unknown,
): asserts candidate is CandidateImageProjection {
  if (
    !isRecord(candidate) ||
    !hasExactKeys(candidate, [
      "bytes",
      "height",
      "id",
      "mediaType",
      "ordinal",
      "sha256",
      "width",
    ]) ||
    typeof candidate.id !== "string" ||
    !/^candidate_[A-Za-z0-9][A-Za-z0-9._-]{0,191}$/u.test(candidate.id) ||
    !isCandidateOrdinal(candidate.ordinal) ||
    !isSha256(candidate.sha256) ||
    (candidate.mediaType !== "image/png" &&
      candidate.mediaType !== "image/jpeg" &&
      candidate.mediaType !== "image/webp") ||
    !Number.isSafeInteger(candidate.bytes) ||
    Number(candidate.bytes) < 1 ||
    Number(candidate.bytes) > 32 * 1024 * 1024 ||
    !Number.isSafeInteger(candidate.width) ||
    Number(candidate.width) < 1 ||
    Number(candidate.width) > 8_192 ||
    !Number.isSafeInteger(candidate.height) ||
    Number(candidate.height) < 1 ||
    Number(candidate.height) > 8_192
  ) {
    throw new TypeError("Invalid Candidate Image projection.");
  }
}

function aggregateEpisodeStatus(
  shots: readonly CandidateImageShotProjection[],
): EpisodeCandidateImagesStatus {
  if (shots.length === 0) return "not_started";
  if (shots.some(({ status }) => status === "waiting_for_user")) {
    return "waiting_for_user";
  }
  if (shots.some(({ status }) => status === "running")) return "running";
  const completed = shots.filter(
    ({ status }) => status === "ready" || status === "partial",
  ).length;
  if (shots.some(({ status }) => status === "failed")) {
    return completed > 0 ? "partial" : "failed";
  }
  if (shots.some(({ status }) => status === "stale")) return "stale";
  if (completed === shots.length) {
    return shots.every(({ status }) => status === "ready")
      ? "ready"
      : "partial";
  }
  return completed > 0 ? "partial" : "not_started";
}

function isProblemProjection(
  value: unknown,
): value is CandidateImageShotProjection["problem"] {
  return (
    value === null ||
    (isRecord(value) &&
      hasExactKeys(value, ["code", "retryable"]) &&
      typeof value.code === "string" &&
      /^[a-z][a-z0-9_.-]{0,127}$/u.test(value.code) &&
      typeof value.retryable === "boolean")
  );
}

function isInteractionProjection(
  value: unknown,
): value is CandidateImagesHumanInteraction | null {
  return (
    value === null ||
    (isRecord(value) &&
      hasExactKeys(value, ["id", "kind", "shotId"]) &&
      typeof value.id === "string" &&
      /^interaction_[A-Za-z0-9._-]{1,192}$/u.test(value.id) &&
      typeof value.shotId === "string" &&
      /^shot_[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/u.test(value.shotId) &&
      (value.kind === "login_required" ||
        value.kind === "verification_required" ||
        value.kind === "recovery_required"))
  );
}

function candidateRevision(value: unknown): boolean {
  return value === null || (Number.isSafeInteger(value) && Number(value) >= 1);
}

function shotStatus(value: unknown): value is CandidateImageShotStatus {
  return (
    value === "not_started" ||
    value === "running" ||
    value === "waiting_for_user" ||
    value === "partial" ||
    value === "ready" ||
    value === "failed" ||
    value === "stale"
  );
}

function episodeStatus(value: unknown): value is EpisodeCandidateImagesStatus {
  return shotStatus(value);
}

function browserModel(value: unknown): value is CandidateImageBrowserModel {
  return (
    value === "jimeng-4.0" ||
    value === "jimeng-4.1" ||
    value === "jimeng-4.5" ||
    value === "jimeng-4.6" ||
    value === "jimeng-5.0-lite"
  );
}

function sourceRatio(value: unknown): value is CandidateImageSourceRatio {
  return (
    value === "9:16" ||
    value === "16:9" ||
    value === "21:9" ||
    value === "3:4" ||
    value === "4:3"
  );
}

function isCandidateOrdinal(value: unknown): value is CandidateImageOrdinal {
  return value === 1 || value === 2 || value === 3 || value === 4;
}

function isSha256(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isExactArray(value: unknown): value is unknown[] {
  if (
    !Array.isArray(value) ||
    Reflect.ownKeys(value).length !== value.length + 1
  ) {
    return false;
  }
  for (let index = 0; index < value.length; index += 1) {
    if (!Object.hasOwn(value, index)) return false;
  }
  return true;
}

function hasExactKeys(
  value: Record<string, unknown>,
  keys: readonly string[],
): boolean {
  return Object.keys(value).sort().join(",") === [...keys].sort().join(",");
}
