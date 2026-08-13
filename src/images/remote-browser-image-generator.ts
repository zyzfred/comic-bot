import { randomUUID } from "node:crypto";
import { isAbsolute } from "node:path";

import type {
  ProductionUtilityBrowserImageCancel,
  ProductionUtilityBrowserImageRequest,
  ProductionUtilityBrowserImageResponse,
  ProductionUtilityBrowserImageStagedCandidateRelease,
} from "../engine/utility-transport";
import { productionUtilityProtocolVersion } from "../engine/utility-transport";
import { isBrowserImageRecoveryStage } from "../shared/browser-image-recovery-stage";
import { isAllowedBrowserImageReferencePath } from "./browser-image-reference-path";
import {
  BrowserImageGeneratorProblem,
  type BrowserImageCandidateDownload,
  type BrowserImageGenerationCheckpoint,
  type BrowserImageGenerationOutcome,
  type BrowserImageGenerationRequest,
  type BrowserImageGenerator,
  type BrowserImageMediaType,
  type BrowserImageSessionState,
} from "./browser-image-generator";
import { isCandidateImageIncompleteReason } from "../shared/candidate-image-contract";

type BrowserImageOperation = ProductionUtilityBrowserImageRequest["operation"];

type BrowserImageOutboundMessage =
  | ProductionUtilityBrowserImageRequest
  | ProductionUtilityBrowserImageCancel
  | ProductionUtilityBrowserImageStagedCandidateRelease;

type PendingBrowserImageRequest = {
  operation: BrowserImageOperation;
  generationRequest?: BrowserImageGenerationRequest;
  signal?: AbortSignal;
  cleanup(): void;
  resolve(value: unknown): void;
  reject(error: unknown): void;
};

const browserImageProblemCodes = new Set<BrowserImageGeneratorProblem["code"]>([
  "browser.profile_invalid",
  "browser.chrome_unavailable",
  "browser.page_unavailable",
  "browser.provider_busy",
  "browser.generation_failed",
  "browser.result_invalid",
  "browser.history_limit",
  "browser.page_state_invalid",
  "browser.request_invalid",
  "browser.response_invalid",
  "browser.reference_invalid",
  "browser.operation_in_progress",
  "browser.resource_limit",
  "browser.aborted",
]);

export class RemoteBrowserImageGenerator implements BrowserImageGenerator {
  readonly adapterVersion = "jimeng-browser/v1" as const;

  private readonly pending = new Map<string, PendingBrowserImageRequest>();
  private closed = false;
  private closing: Promise<void> | null = null;

  constructor(
    private readonly postMessage: (message: BrowserImageOutboundMessage) => void,
  ) {}

  open(signal?: AbortSignal): Promise<BrowserImageSessionState> {
    return this.send("open", signal);
  }

  acknowledgeHumanTakeover(
    signal?: AbortSignal,
  ): Promise<BrowserImageSessionState> {
    return this.send("acknowledgeHumanTakeover", signal);
  }

  async generate(
    request: BrowserImageGenerationRequest,
    checkpoint?: BrowserImageGenerationCheckpoint,
    signal?: AbortSignal,
  ): Promise<BrowserImageGenerationOutcome> {
    const portableRequest = cloneAndValidateGenerationRequest(request);
    const portableCheckpoint = cloneAndValidateCheckpoint(
      checkpoint,
      portableRequest,
    );
    return this.send(
      "generate",
      signal,
      portableRequest,
      portableCheckpoint,
    );
  }

  async releaseStagedCandidate(stagingToken: string): Promise<void> {
    assertStagingToken(stagingToken);
    if (this.closed) {
      return;
    }
    try {
      this.postMessage({
        kind: "browser-image-staged-candidate-release",
        protocolVersion: productionUtilityProtocolVersion,
        stagingToken,
      });
    } catch (error) {
      throw new BrowserImageGeneratorProblem(
        "browser.chrome_unavailable",
        true,
        { cause: error },
      );
    }
  }

  close(): Promise<void> {
    if (this.closed) {
      return Promise.resolve();
    }
    if (this.closing !== null) {
      return this.closing;
    }
    this.rejectPendingRequests(
      new BrowserImageGeneratorProblem("browser.aborted", true),
    );
    const operation = this.send<null>("close").then(() => undefined);
    const closing = operation.finally(() => {
      if (this.closing === closing) {
        this.closing = null;
      }
    });
    this.closing = closing;
    return closing;
  }

  receive(message: unknown): void {
    if (isParentClose(message)) {
      this.closeBoundary(
        new BrowserImageGeneratorProblem("browser.chrome_unavailable", true),
      );
      return;
    }
    if (!isBrowserImageResponse(message)) {
      return;
    }
    const pending = this.pending.get(message.id);
    if (pending === undefined) {
      if (message.ok) {
        this.releaseLateCandidates(message.value);
      }
      return;
    }
    this.pending.delete(message.id);
    pending.cleanup();
    if (!message.ok) {
      const code = browserImageProblemCodes.has(
        message.problem.code as BrowserImageGeneratorProblem["code"],
      )
        ? (message.problem.code as BrowserImageGeneratorProblem["code"])
        : "browser.chrome_unavailable";
      pending.reject(
        new BrowserImageGeneratorProblem(code, message.problem.retryable, {
          recoveryStage: isBrowserImageRecoveryStage(
            message.problem.recoveryStage,
          )
            ? message.problem.recoveryStage
            : "unknown",
        }),
      );
      return;
    }
    try {
      pending.resolve(
        sanitizeResponseValue(
          pending.operation,
          pending.generationRequest,
          message.value,
        ),
      );
    } catch {
      this.releaseLateCandidates(message.value);
      pending.reject(
        new BrowserImageGeneratorProblem("browser.response_invalid", false),
      );
    }
  }

  private send<T>(
    operation: BrowserImageOperation,
    signal?: AbortSignal,
    generationRequest?: BrowserImageGenerationRequest,
    checkpoint?: BrowserImageGenerationCheckpoint,
  ): Promise<T> {
    if (this.closed) {
      return Promise.reject(
        new BrowserImageGeneratorProblem("browser.chrome_unavailable", true),
      );
    }
    if (signal?.aborted === true) {
      return Promise.reject(
        new BrowserImageGeneratorProblem("browser.aborted", true),
      );
    }
    const id = randomUUID();
    return new Promise<T>((resolve, reject) => {
      const onAbort = () => {
        const pending = this.pending.get(id);
        if (pending === undefined) {
          return;
        }
        this.pending.delete(id);
        pending.cleanup();
        try {
          this.postMessage({
            kind: "browser-image-cancel",
            protocolVersion: productionUtilityProtocolVersion,
            id,
          });
        } catch {
          // Local rejection already closes the cancelled operation.
        }
        reject(new BrowserImageGeneratorProblem("browser.aborted", true));
      };
      const cleanup = () => signal?.removeEventListener("abort", onAbort);
      this.pending.set(id, {
        operation,
        ...(generationRequest === undefined ? {} : { generationRequest }),
        ...(signal === undefined ? {} : { signal }),
        cleanup,
        resolve: (value) => resolve(value as T),
        reject,
      });
      signal?.addEventListener("abort", onAbort, { once: true });
      if (signal?.aborted === true) {
        onAbort();
        return;
      }
      try {
        if (operation === "generate") {
          this.postMessage({
            kind: "browser-image-request",
            protocolVersion: productionUtilityProtocolVersion,
            id,
            operation,
            payload: {
              request: generationRequest!,
              ...(checkpoint === undefined ? {} : { checkpoint }),
            },
          });
        } else {
          this.postMessage({
            kind: "browser-image-request",
            protocolVersion: productionUtilityProtocolVersion,
            id,
            operation,
          });
        }
      } catch (error) {
        this.pending.delete(id);
        cleanup();
        reject(
          new BrowserImageGeneratorProblem(
            "browser.chrome_unavailable",
            true,
            { cause: error },
          ),
        );
      }
    });
  }

  private releaseLateCandidates(value: unknown): void {
    for (const candidate of safeCandidateDescriptors(value)) {
      try {
        this.postMessage({
          kind: "browser-image-staged-candidate-release",
          protocolVersion: productionUtilityProtocolVersion,
          stagingToken: candidate.stagingToken,
        });
      } catch {
        // Main's child-exit boundary still owns the candidate lease.
      }
    }
  }

  private closeBoundary(problem: BrowserImageGeneratorProblem): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.rejectPendingRequests(problem);
  }

  private rejectPendingRequests(problem: BrowserImageGeneratorProblem): void {
    for (const [id, pending] of this.pending) {
      pending.cleanup();
      try {
        this.postMessage({
          kind: "browser-image-cancel",
          protocolVersion: productionUtilityProtocolVersion,
          id,
        });
      } catch {
        // Main boundary closure is already the cancellation signal.
      }
      pending.reject(problem);
    }
    this.pending.clear();
  }
}

function cloneAndValidateGenerationRequest(
  request: BrowserImageGenerationRequest,
): BrowserImageGenerationRequest {
  if (
    !isRecord(request) ||
    !hasExactKeys(request, [
      "projectIdentity",
      "shotId",
      "generationInputSha256",
      "model",
      "quality",
      "sourceRatio",
      "prompt",
      "negativePrompt",
      "requestedCandidates",
      "referenceArtifacts",
    ]) ||
    !isRecord(request.projectIdentity) ||
    !hasExactKeys(request.projectIdentity, ["projectId", "device", "inode"]) ||
    typeof request.projectIdentity.projectId !== "string" ||
    !/^project_[A-Za-z0-9_-]{1,153}$/u.test(request.projectIdentity.projectId) ||
    typeof request.projectIdentity.device !== "string" ||
    !/^\d{1,40}$/u.test(request.projectIdentity.device) ||
    typeof request.projectIdentity.inode !== "string" ||
    !/^\d{1,40}$/u.test(request.projectIdentity.inode) ||
    typeof request.shotId !== "string" ||
    !/^shot_[A-Za-z0-9_.-]{1,154}$/u.test(request.shotId) ||
    typeof request.generationInputSha256 !== "string" ||
    !/^[a-f0-9]{64}$/u.test(request.generationInputSha256) ||
    ![
      "jimeng-4.0",
      "jimeng-4.1",
      "jimeng-4.5",
      "jimeng-4.6",
      "jimeng-5.0-lite",
    ].includes(request.model) ||
    request.quality !== "2k" ||
    !["9:16", "16:9", "21:9", "3:4", "4:3"].includes(
      request.sourceRatio,
    ) ||
    typeof request.prompt !== "string" ||
    request.prompt.length < 1 ||
    request.prompt.length > 8_192 ||
    request.negativePrompt !== "" ||
    request.requestedCandidates !== 4 ||
    !Array.isArray(request.referenceArtifacts) ||
    request.referenceArtifacts.length > 16
  ) {
    throw new BrowserImageGeneratorProblem("browser.request_invalid", false);
  }
  const references = request.referenceArtifacts.map((reference) => {
    if (
      !isRecord(reference) ||
      !hasExactKeys(reference, [
        "artifactId",
        "relativePath",
        "sha256",
        "bytes",
        "mediaType",
      ]) ||
      typeof reference.artifactId !== "string" ||
      reference.artifactId.length < 1 ||
      reference.artifactId.length > 256 ||
      typeof reference.relativePath !== "string" ||
      !validPortableReferencePath(
        reference.relativePath,
        reference.sha256,
        reference.mediaType,
      ) ||
      typeof reference.sha256 !== "string" ||
      !/^[a-f0-9]{64}$/u.test(reference.sha256) ||
      typeof reference.bytes !== "number" ||
      !Number.isSafeInteger(reference.bytes) ||
      reference.bytes < 1 ||
      reference.bytes > 24 * 1024 * 1024 ||
      (reference.mediaType !== "image/png" &&
        reference.mediaType !== "image/jpeg" &&
        reference.mediaType !== "image/webp")
    ) {
      throw new BrowserImageGeneratorProblem("browser.reference_invalid", false);
    }
    return {
      artifactId: reference.artifactId,
      relativePath: reference.relativePath,
      sha256: reference.sha256,
      bytes: reference.bytes,
      mediaType: reference.mediaType as BrowserImageMediaType,
    };
  });
  if (
    new Set(references.map(({ artifactId }) => artifactId)).size !==
      references.length ||
    new Set(references.map(({ relativePath }) => relativePath)).size !==
      references.length
  ) {
    throw new BrowserImageGeneratorProblem("browser.reference_invalid", false);
  }
  return {
    projectIdentity: {
      projectId: request.projectIdentity.projectId,
      device: request.projectIdentity.device,
      inode: request.projectIdentity.inode,
    },
    shotId: request.shotId,
    generationInputSha256: request.generationInputSha256,
    model: request.model,
    quality: request.quality,
    sourceRatio: request.sourceRatio,
    prompt: request.prompt,
    negativePrompt: request.negativePrompt,
    requestedCandidates: request.requestedCandidates,
    referenceArtifacts: references,
  };
}

function validPortableReferencePath(
  relativePath: string,
  sha256: unknown,
  mediaType: unknown,
): boolean {
  return isAllowedBrowserImageReferencePath(relativePath, sha256, mediaType);
}

function cloneAndValidateCheckpoint(
  checkpoint: BrowserImageGenerationCheckpoint | undefined,
  request: BrowserImageGenerationRequest,
): BrowserImageGenerationCheckpoint | undefined {
  if (checkpoint === undefined) {
    return undefined;
  }
  if (!isBrowserGenerationCheckpoint(checkpoint, request)) {
    throw new BrowserImageGeneratorProblem("browser.request_invalid", false);
  }
  return checkpoint.phase === "submitting"
    ? { ...checkpoint, baselineSubmissionIds: [...checkpoint.baselineSubmissionIds] }
    : { ...checkpoint };
}

function sanitizeResponseValue(
  operation: BrowserImageOperation,
  request: BrowserImageGenerationRequest | undefined,
  value: unknown,
): unknown {
  if (operation === "close") {
    if (value !== null && value !== undefined) {
      throw new Error("Invalid close response.");
    }
    return null;
  }
  if (operation === "open" || operation === "acknowledgeHumanTakeover") {
    if (
      !isRecord(value) ||
      !hasExactKeys(value, ["status"]) ||
      (value.status !== "login_required" &&
        value.status !== "verification_required" &&
        value.status !== "ready")
    ) {
      throw new Error("Invalid session response.");
    }
    return { status: value.status } satisfies BrowserImageSessionState;
  }
  if (request === undefined) {
    throw new Error("Missing generation request.");
  }
  return sanitizeGenerationOutcome(request, value);
}

function sanitizeGenerationOutcome(
  request: BrowserImageGenerationRequest,
  value: unknown,
): BrowserImageGenerationOutcome {
  if (!isRecord(value) || typeof value.status !== "string") {
    throw new Error("Invalid generation response.");
  }
  if (value.status === "login_required" && hasExactKeys(value, ["status"])) {
    return { status: "login_required" };
  }
  if (
    (value.status === "submitting" ||
      value.status === "submitted" ||
      value.status === "resynchronized" ||
      value.status === "recovery_required" ||
      value.status === "verification_required") &&
    hasExactKeys(value, ["status", "checkpoint"])
  ) {
    const checkpoint = cloneAndValidateCheckpoint(
      value.checkpoint as BrowserImageGenerationCheckpoint,
      request,
    );
    if (checkpoint === undefined) {
      throw new Error("Missing checkpoint.");
    }
    if (
      ((value.status === "submitting" || value.status === "recovery_required") &&
        checkpoint.phase !== "submitting") ||
      ((value.status === "submitted" || value.status === "resynchronized") &&
        checkpoint.phase !== "submitted")
    ) {
      throw new Error("Invalid checkpoint phase.");
    }
    if (value.status === "submitting" && checkpoint.phase === "submitting") {
      return { status: "submitting", checkpoint };
    }
    if (value.status === "submitted" && checkpoint.phase === "submitted") {
      return { status: "submitted", checkpoint };
    }
    if (
      value.status === "resynchronized" &&
      checkpoint.phase === "submitted"
    ) {
      return { status: "resynchronized", checkpoint };
    }
    if (
      value.status === "recovery_required" &&
      checkpoint.phase === "submitting"
    ) {
      return { status: "recovery_required", checkpoint };
    }
    if (
      value.status === "verification_required"
    ) {
      return { status: "verification_required", checkpoint };
    }
    throw new Error("Invalid checkpoint outcome.");
  }
  if (
    value.status !== "completed" ||
    !("incompleteReason" in value
      ? hasExactKeys(value, [
          "status",
          "submissionId",
          "candidates",
          "failedOrdinals",
          "incompleteReason",
        ])
      : hasExactKeys(value, [
          "status",
          "submissionId",
          "candidates",
          "failedOrdinals",
        ])) ||
    typeof value.submissionId !== "string" ||
    !/^submission_[A-Za-z0-9_-]{1,128}$/u.test(value.submissionId) ||
    !Array.isArray(value.candidates) ||
    value.candidates.length < 1 ||
    value.candidates.length > 4 ||
    !Array.isArray(value.failedOrdinals) ||
    ("incompleteReason" in value &&
      !isCandidateImageIncompleteReason(value.incompleteReason))
  ) {
    throw new Error("Invalid generation response.");
  }
  const candidates = value.candidates.map(sanitizeCandidate);
  const failedOrdinals = value.failedOrdinals.map(candidateOrdinal);
  const incompleteReason = isCandidateImageIncompleteReason(
    value.incompleteReason,
  )
    ? value.incompleteReason
    : undefined;
  const ordinals = [
    ...candidates.map(({ ordinal }) => ordinal),
    ...failedOrdinals,
  ];
  if (
    new Set(candidates.map(({ stagingToken }) => stagingToken)).size !==
      candidates.length ||
    new Set(ordinals).size !== 4 ||
    ![1, 2, 3, 4].every((ordinal) =>
      ordinals.includes(ordinal as 1 | 2 | 3 | 4),
    )
  ) {
    throw new Error("Invalid generation response.");
  }
  return {
    status: "completed",
    submissionId: value.submissionId,
    candidates,
    failedOrdinals,
    ...(incompleteReason === undefined ? {} : { incompleteReason }),
  };
}

function isBrowserGenerationCheckpoint(
  value: unknown,
  request: BrowserImageGenerationRequest,
): value is BrowserImageGenerationCheckpoint {
  if (
    !isRecord(value) ||
    value.adapterVersion !== "jimeng-browser/v1" ||
    value.shotId !== request.shotId ||
    value.generationInputSha256 !== request.generationInputSha256
  ) {
    return false;
  }
  if (value.phase === "submitted") {
    return (
      hasExactKeys(value, [
        "adapterVersion",
        "phase",
        "shotId",
        "generationInputSha256",
        "submissionId",
      ]) &&
      typeof value.submissionId === "string" &&
      /^submission_[A-Za-z0-9_-]{1,128}$/u.test(value.submissionId)
    );
  }
  return (
    value.phase === "submitting" &&
    hasExactKeys(value, [
      "adapterVersion",
      "phase",
      "shotId",
      "generationInputSha256",
      "baselineSubmissionIds",
      "startedAt",
    ]) &&
    validSubmissionBaseline(value.baselineSubmissionIds) &&
    validCheckpointTimestamp(value.startedAt)
  );
}

function validSubmissionBaseline(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length <= 256 &&
    value.every(
      (id) =>
        typeof id === "string" &&
        /^submission_[A-Za-z0-9_-]{1,128}$/u.test(id),
    ) &&
    new Set(value).size === value.length &&
    value.every((id, index) => index === 0 || value[index - 1]! < id)
  );
}

function validCheckpointTimestamp(value: unknown): value is string {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(value)
  ) {
    return false;
  }
  const parsed = new Date(value);
  return !Number.isNaN(parsed.valueOf()) && parsed.toISOString() === value;
}

function sanitizeCandidate(value: unknown): BrowserImageCandidateDownload {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, [
      "ordinal",
      "stagingToken",
      "stagingPath",
      "byteLength",
      "sha256",
      "mediaType",
      "width",
      "height",
    ]) ||
    typeof value.stagingToken !== "string" ||
    !/^image_stage_[A-Za-z0-9_-]{1,192}$/u.test(value.stagingToken) ||
    typeof value.stagingPath !== "string" ||
    !isAbsolute(value.stagingPath) ||
    value.stagingPath.length > 4_096 ||
    typeof value.byteLength !== "number" ||
    !Number.isSafeInteger(value.byteLength) ||
    value.byteLength < 1 ||
    value.byteLength > 32 * 1024 * 1024 ||
    typeof value.sha256 !== "string" ||
    !/^[a-f0-9]{64}$/u.test(value.sha256) ||
    (value.mediaType !== "image/png" &&
      value.mediaType !== "image/jpeg" &&
      value.mediaType !== "image/webp") ||
    typeof value.width !== "number" ||
    !Number.isSafeInteger(value.width) ||
    value.width < 1 ||
    value.width > 8_192 ||
    typeof value.height !== "number" ||
    !Number.isSafeInteger(value.height) ||
    value.height < 1 ||
    value.height > 8_192
  ) {
    throw new Error("Invalid candidate.");
  }
  return {
    ordinal: candidateOrdinal(value.ordinal),
    stagingToken: value.stagingToken,
    stagingPath: value.stagingPath,
    byteLength: value.byteLength,
    sha256: value.sha256,
    mediaType: value.mediaType,
    width: value.width,
    height: value.height,
  };
}

function safeCandidateDescriptors(value: unknown): BrowserImageCandidateDownload[] {
  if (!isRecord(value) || !Array.isArray(value.candidates)) {
    return [];
  }
  const candidates: BrowserImageCandidateDownload[] = [];
  for (const candidate of value.candidates) {
    try {
      candidates.push(sanitizeCandidate(candidate));
    } catch {
      // Ignore anything that cannot safely identify a Main-owned lease.
    }
  }
  return candidates;
}

function candidateOrdinal(value: unknown): 1 | 2 | 3 | 4 {
  if (value !== 1 && value !== 2 && value !== 3 && value !== 4) {
    throw new Error("Invalid candidate ordinal.");
  }
  return value;
}

function assertStagingToken(stagingToken: string): void {
  if (!/^image_stage_[A-Za-z0-9_-]{1,192}$/u.test(stagingToken)) {
    throw new BrowserImageGeneratorProblem("browser.result_invalid", false);
  }
}

function isBrowserImageResponse(
  value: unknown,
): value is ProductionUtilityBrowserImageResponse {
  return (
    isRecord(value) &&
    value.kind === "browser-image-response" &&
    value.protocolVersion === productionUtilityProtocolVersion &&
    typeof value.id === "string" &&
    typeof value.ok === "boolean" &&
    (value.ok === true ||
      (isRecord(value.problem) &&
        typeof value.problem.code === "string" &&
        typeof value.problem.message === "string" &&
        typeof value.problem.retryable === "boolean" &&
        (!Object.hasOwn(value.problem, "recoveryStage") ||
          isBrowserImageRecoveryStage(value.problem.recoveryStage))))
  );
}

function isParentClose(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["kind", "protocolVersion"]) &&
    value.kind === "browser-image-parent-close" &&
    value.protocolVersion === productionUtilityProtocolVersion
  );
}

function hasExactKeys(
  value: Record<string, unknown>,
  expectedKeys: readonly string[],
): boolean {
  const actual = Object.keys(value);
  return (
    actual.length === expectedKeys.length &&
    expectedKeys.every((key) => Object.hasOwn(value, key))
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
