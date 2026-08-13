import type { BrowserImageRecoveryStage } from "../shared/browser-image-recovery-stage";
import type { CandidateImageIncompleteReason } from "../shared/candidate-image-contract";

export type BrowserImageModel =
  | "jimeng-4.0"
  | "jimeng-4.1"
  | "jimeng-4.5"
  | "jimeng-4.6"
  | "jimeng-5.0-lite";

export type BrowserImageSourceRatio = "9:16" | "16:9" | "21:9" | "3:4" | "4:3";
export type BrowserImageMediaType = "image/png" | "image/jpeg" | "image/webp";

export type { BrowserImageRecoveryStage } from "../shared/browser-image-recovery-stage";

/** Portable Project identity. Main resolves the package path from its open Project. */
export interface BrowserImageProjectIdentity {
  projectId: string;
  device: string;
  inode: string;
}

/** A Project-contained Local Reference. Never put a host path in this value. */
export interface BrowserImageReferenceArtifact {
  artifactId: string;
  relativePath: string;
  sha256: string;
  bytes: number;
  mediaType: BrowserImageMediaType;
}

interface BrowserImageGenerationParameters {
  shotId: string;
  generationInputSha256: string;
  model: BrowserImageModel;
  quality: "2k";
  sourceRatio: BrowserImageSourceRatio;
  prompt: string;
  negativePrompt: string;
  requestedCandidates: 4;
}

/** Stable Engine/remote boundary. It contains only portable Project data. */
export interface BrowserImageGenerationRequest
  extends BrowserImageGenerationParameters {
  projectIdentity: BrowserImageProjectIdentity;
  referenceArtifacts: readonly BrowserImageReferenceArtifact[];
}

export interface BrowserImageReferenceUploadCapability {
  adapterVersion: "jimeng-browser/v1";
  token: string;
}

/** Main-only browser automation boundary after Project artifacts were verified. */
export interface JimengBrowserAutomationGenerationRequest
  extends BrowserImageGenerationParameters {
  referenceUploads: readonly BrowserImageReferenceUploadCapability[];
}

interface BrowserImageGenerationCheckpointBase {
  adapterVersion: "jimeng-browser/v1";
  shotId: string;
  generationInputSha256: string;
}

export interface BrowserImageSubmittingCheckpoint
  extends BrowserImageGenerationCheckpointBase {
  phase: "submitting";
  baselineSubmissionIds: string[];
  startedAt: string;
}

export interface BrowserImageSubmittedCheckpoint
  extends BrowserImageGenerationCheckpointBase {
  phase: "submitted";
  submissionId: string;
}

export type BrowserImageGenerationCheckpoint =
  | BrowserImageSubmittingCheckpoint
  | BrowserImageSubmittedCheckpoint;

export interface BrowserImageCandidateDownload {
  ordinal: 1 | 2 | 3 | 4;
  stagingToken: string;
  stagingPath: string;
  byteLength: number;
  sha256: string;
  mediaType: BrowserImageMediaType;
  width: number;
  height: number;
}

export type BrowserImageIncompleteReason = CandidateImageIncompleteReason;

export type BrowserImageGenerationOutcome =
  | {
      status: "login_required";
    }
  | {
      status: "submitting";
      checkpoint: BrowserImageSubmittingCheckpoint;
    }
  | {
      status: "submitted";
      checkpoint: BrowserImageSubmittedCheckpoint;
    }
  | {
      status: "resynchronized";
      checkpoint: BrowserImageSubmittedCheckpoint;
    }
  | {
      status: "recovery_required";
      checkpoint: BrowserImageSubmittingCheckpoint;
    }
  | {
      status: "verification_required";
      checkpoint: BrowserImageGenerationCheckpoint;
    }
  | {
      status: "completed";
      submissionId: string;
      candidates: BrowserImageCandidateDownload[];
      failedOrdinals: Array<1 | 2 | 3 | 4>;
      incompleteReason?: BrowserImageIncompleteReason;
    };

export type BrowserImageSessionState = {
  status: "login_required" | "verification_required" | "ready";
};

export interface BrowserImageGenerator {
  readonly adapterVersion: "jimeng-browser/v1";
  open(signal?: AbortSignal): Promise<BrowserImageSessionState>;
  acknowledgeHumanTakeover(signal?: AbortSignal): Promise<BrowserImageSessionState>;
  generate(
    request: BrowserImageGenerationRequest,
    checkpoint?: BrowserImageGenerationCheckpoint,
    signal?: AbortSignal,
  ): Promise<BrowserImageGenerationOutcome>;
  releaseStagedCandidate(stagingToken: string): Promise<void>;
  close(): Promise<void>;
}

export type BrowserImageReferenceUploadId = `reference_upload_${string}`;

/** Main-only verified bytes. This value never crosses the Utility protocol. */
export interface BrowserImageReferenceUploadGrant {
  uploadId: BrowserImageReferenceUploadId;
  expectedSha256: string;
  byteLength: number;
  mediaType: BrowserImageMediaType;
  bytes: Uint8Array;
}

export interface JimengBrowserAutomation {
  readonly adapterVersion: "jimeng-browser/v1";
  open(signal?: AbortSignal): Promise<BrowserImageSessionState>;
  acknowledgeHumanTakeover(signal?: AbortSignal): Promise<BrowserImageSessionState>;
  authorizeReferenceUpload(
    grant: BrowserImageReferenceUploadGrant,
    signal?: AbortSignal,
  ): Promise<BrowserImageReferenceUploadCapability>;
  releaseReferenceUpload(token: string): Promise<void>;
  generate(
    request: JimengBrowserAutomationGenerationRequest,
    checkpoint?: BrowserImageGenerationCheckpoint,
    signal?: AbortSignal,
  ): Promise<BrowserImageGenerationOutcome>;
  releaseStagedCandidate(stagingToken: string): Promise<void>;
  close(): Promise<void>;
}

export class BrowserImageGeneratorProblem extends Error {
  readonly recoveryStage: BrowserImageRecoveryStage;

  constructor(
    readonly code:
      | "browser.profile_invalid"
      | "browser.chrome_unavailable"
      | "browser.page_unavailable"
      | "browser.provider_busy"
      | "browser.generation_failed"
      | "browser.result_invalid"
      | "browser.history_limit"
      | "browser.page_state_invalid"
      | "browser.request_invalid"
      | "browser.response_invalid"
      | "browser.reference_invalid"
      | "browser.operation_in_progress"
      | "browser.resource_limit"
      | "browser.aborted",
    readonly retryable: boolean,
    options?: ErrorOptions & { recoveryStage?: BrowserImageRecoveryStage },
  ) {
    super(code, options);
    this.name = "BrowserImageGeneratorProblem";
    this.recoveryStage = options?.recoveryStage ?? "unknown";
  }
}
