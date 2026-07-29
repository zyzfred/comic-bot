export interface ExportEpisodeDeliveryInput {
  episodeId: string;
  expectedProjectRevision: string;
  expectedTimelineRevision: number;
  expectedFinalVideoSha256: string;
  expectedRenderManifestRevision?: number;
}

export type EpisodeDeliveryStatus =
  | "not_ready"
  | "ready"
  | "exporting"
  | "complete"
  | "failed";

export interface EpisodeDeliveryVerification {
  schemasValid: boolean;
  filesPresent: boolean;
  videoPlayable: boolean;
  videoPropertiesMatch: boolean;
  secretsScanPassed: boolean;
}

export interface EpisodeDeliveryManualPaddingWarning {
  code: "delivery.manual_padding_required";
  frames: number;
  seconds: number;
  blocking: false;
}

export interface EpisodeDeliverySnapshot {
  projectRevision: string;
  timelineRevision: number;
  episodeId: string;
  status: EpisodeDeliveryStatus;
  bundleId: string | null;
  bundleName: string | null;
  fileCount: number;
  totalBytes: number;
  verification: EpisodeDeliveryVerification | null;
  warning: EpisodeDeliveryManualPaddingWarning | null;
  problem: null | {
    code: string;
    retryable: boolean;
  };
}

export class DeliveryApiProblem extends Error {
  constructor(readonly code: "delivery.snapshot_invalid") {
    super(code);
    this.name = "DeliveryApiProblem";
  }
}

const sha256Pattern = /^[a-f0-9]{64}$/u;
const episodeIdPattern = /^episode_[A-Za-z0-9_-]{1,152}$/u;
const bundleIdPattern = /^delivery_[a-f0-9]{64}$/u;
const problemCodePattern = /^delivery\.[a-z0-9_.-]{1,120}$/u;
const maximumRevision = Number.MAX_SAFE_INTEGER;
const maximumFiles = 250_000;
const maximumBundleBytes = 256 * 1024 * 1024 * 1024;

export function assertValidEpisodeDeliverySnapshot(
  value: unknown,
  expectedEpisodeId: string,
): EpisodeDeliverySnapshot {
  const invalid = (): never => {
    throw new DeliveryApiProblem("delivery.snapshot_invalid");
  };
  if (
    !episodeIdPattern.test(expectedEpisodeId) ||
    !hasExactKeys(value, [
      "projectRevision",
      "timelineRevision",
      "episodeId",
      "status",
      "bundleId",
      "bundleName",
      "fileCount",
      "totalBytes",
      "verification",
      "warning",
      "problem",
    ])
  ) {
    return invalid();
  }
  const snapshot = value as Record<string, unknown>;
  if (
    !matches(sha256Pattern, snapshot.projectRevision) ||
    !integerInRange(snapshot.timelineRevision, 1, maximumRevision) ||
    snapshot.episodeId !== expectedEpisodeId ||
    ![
      "not_ready",
      "ready",
      "exporting",
      "complete",
      "failed",
    ].includes(String(snapshot.status)) ||
    !integerInRange(snapshot.fileCount, 0, maximumFiles) ||
    !integerInRange(snapshot.totalBytes, 0, maximumBundleBytes)
  ) {
    return invalid();
  }
  validateWarning(snapshot.warning, invalid);

  if (snapshot.status === "complete") {
    if (
      !matches(bundleIdPattern, snapshot.bundleId) ||
      !validBundleName(snapshot.bundleName, snapshot.bundleId as string) ||
      (snapshot.fileCount as number) < 1 ||
      (snapshot.totalBytes as number) < 1 ||
      !validSuccessfulVerification(snapshot.verification) ||
      snapshot.problem !== null
    ) {
      return invalid();
    }
  } else {
    if (
      snapshot.bundleId !== null ||
      snapshot.bundleName !== null ||
      snapshot.fileCount !== 0 ||
      snapshot.totalBytes !== 0 ||
      snapshot.verification !== null ||
      (snapshot.status === "failed"
        ? !validProblem(snapshot.problem)
        : snapshot.problem !== null)
    ) {
      return invalid();
    }
  }
  return value as unknown as EpisodeDeliverySnapshot;
}

function validateWarning(value: unknown, invalid: () => never): void {
  if (value === null) return;
  if (
    !hasExactKeys(value, ["code", "frames", "seconds", "blocking"])
  ) {
    return invalid();
  }
  const warning = value as Record<string, unknown>;
  if (
    warning.code !== "delivery.manual_padding_required" ||
    !integerInRange(warning.frames, 1, 30 * 60 * 60 * 12) ||
    typeof warning.seconds !== "number" ||
    !Number.isFinite(warning.seconds) ||
    warning.seconds !== Number(warning.frames) / 30 ||
    warning.blocking !== false
  ) {
    return invalid();
  }
}

function validSuccessfulVerification(
  value: unknown,
): value is EpisodeDeliveryVerification {
  return (
    hasExactKeys(value, [
      "schemasValid",
      "filesPresent",
      "videoPlayable",
      "videoPropertiesMatch",
      "secretsScanPassed",
    ]) &&
    Object.values(value as Record<string, unknown>).every(
      (candidate) => candidate === true,
    )
  );
}

function validProblem(value: unknown): boolean {
  return (
    hasExactKeys(value, ["code", "retryable"]) &&
    matches(problemCodePattern, (value as Record<string, unknown>).code) &&
    typeof (value as Record<string, unknown>).retryable === "boolean"
  );
}

function validBundleName(value: unknown, bundleId: string): boolean {
  return (
    typeof value === "string" &&
    value.length >= 1 &&
    value.length <= 255 &&
    !/[\\/\u0000-\u001f\u007f]/u.test(value) &&
    value.endsWith(`.${bundleId.slice(0, 21)}.staticcomic-delivery`)
  );
}

function hasExactKeys(
  value: unknown,
  keys: readonly string[],
): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype &&
    Object.keys(value).sort().join(",") === [...keys].sort().join(",")
  );
}

function matches(pattern: RegExp, value: unknown): value is string {
  return typeof value === "string" && pattern.test(value);
}

function integerInRange(value: unknown, minimum: number, maximum: number) {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= minimum &&
    value <= maximum
  );
}
