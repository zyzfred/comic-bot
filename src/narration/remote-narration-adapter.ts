import { randomUUID } from "node:crypto";
import { createHash } from "node:crypto";
import { isAbsolute } from "node:path";

import {
  assertNarrationRequest,
  assertNarrationTaskIdentifier,
  NarrationAdapterProblem,
  throwIfNarrationCancelled,
  validateNarrationArtifact,
  validateNarrationStagedArtifact,
  validateNarrationVoiceCatalog,
  maximumNarrationTransportAudioBytes,
  type NarrationAdapter,
  type NarrationAdapterProblemCode,
  type NarrationDownloadedArtifact,
  type NarrationOperationOptions,
  type NarrationSynthesisRequest,
  type NarrationTaskStatus,
  type NarrationTaskSubmission,
  type NarrationVoiceCatalogAdapter,
  type NarrationVoiceCatalogItem
} from "./narration-adapter";
import { readBoundedRegularFileBytes } from "../node/bounded-regular-file";
import type {
  ProductionUtilityNarrationAdapterCancel,
  ProductionUtilityNarrationAdapterRequest,
  ProductionUtilityNarrationAdapterResponse,
  ProductionUtilityNarrationStagedArtifactRelease
} from "../engine/utility-transport";
import { productionUtilityProtocolVersion } from "../engine/utility-transport";

type NarrationOperation =
  ProductionUtilityNarrationAdapterRequest["operation"];

interface PendingNarrationRequest {
  operation: NarrationOperation;
  expectedIdentifier?: string;
  signal?: AbortSignal;
  responseReceived: boolean;
  requestSent: boolean;
  cleanup(): void;
  resolve(value: unknown): void;
  reject(error: unknown): void;
}

type NarrationOutboundMessage =
  | ProductionUtilityNarrationAdapterRequest
  | ProductionUtilityNarrationAdapterCancel
  | ProductionUtilityNarrationStagedArtifactRelease;

const narrationProblemCodes = new Set<NarrationAdapterProblemCode>([
  "narration.request_invalid",
  "narration.configuration_unavailable",
  "narration.credentials_unavailable",
  "narration.credentials_rejected",
  "narration.calibration_unavailable",
  "narration.request_cancelled",
  "narration.submission_uncertain",
  "narration.provider_unavailable",
  "narration.provider_rejected",
  "narration.provider_result_invalid",
  "narration.download_empty",
  "narration.download_too_large",
  "narration.artifact_invalid"
]);

export class RemoteNarrationAdapter
  implements NarrationAdapter, NarrationVoiceCatalogAdapter
{
  private readonly pending = new Map<string, PendingNarrationRequest>();
  private closed = false;

  constructor(
    private readonly postMessage: (message: NarrationOutboundMessage) => void
  ) {}

  async listVoices(
    options: NarrationOperationOptions = {}
  ): Promise<readonly NarrationVoiceCatalogItem[]> {
    throwIfNarrationCancelled(options.signal);
    return this.send("list_voices", {}, options);
  }

  async preview(
    request: NarrationSynthesisRequest,
    options: NarrationOperationOptions = {}
  ): Promise<NarrationDownloadedArtifact> {
    assertNarrationRequest(request);
    throwIfNarrationCancelled(options.signal);
    return this.send("preview", cloneRequest(request), options);
  }

  async submit(
    request: NarrationSynthesisRequest,
    options: NarrationOperationOptions = {}
  ): Promise<NarrationTaskSubmission> {
    assertNarrationRequest(request);
    throwIfNarrationCancelled(options.signal);
    return this.send("submit", cloneRequest(request), options);
  }

  async query(
    taskId: string,
    options: NarrationOperationOptions = {}
  ): Promise<NarrationTaskStatus> {
    assertNarrationTaskIdentifier(taskId);
    throwIfNarrationCancelled(options.signal);
    return this.send("query", { taskId }, options, taskId);
  }

  async download(
    fileId: string,
    options: NarrationOperationOptions = {}
  ): Promise<NarrationDownloadedArtifact> {
    assertNarrationTaskIdentifier(fileId);
    throwIfNarrationCancelled(options.signal);
    return this.send("download", { fileId }, options, fileId);
  }

  receive(message: unknown): void {
    if (!isNarrationResponse(message)) {
      return;
    }
    const pending = this.pending.get(message.id);
    if (pending === undefined) {
      if (message.ok) {
        const token = stagedArtifactToken(message.value);
        if (token !== null) {
          releaseStagedArtifact(token, this.postMessage);
        }
      }
      return;
    }
    if (pending.responseReceived) {
      return;
    }
    pending.responseReceived = true;
    if (!message.ok) {
      this.pending.delete(message.id);
      pending.cleanup();
      const code = narrationProblemCodes.has(
        message.problem.code as NarrationAdapterProblemCode
      )
        ? (message.problem.code as NarrationAdapterProblemCode)
        : "narration.provider_unavailable";
      pending.reject(
        new NarrationAdapterProblem(code, message.problem.retryable)
      );
      return;
    }
    void sanitizeResponseValue(
      pending.operation,
      pending.expectedIdentifier,
      message.value,
      this.postMessage,
      pending.signal
    ).then((value) => {
      if (this.pending.get(message.id) !== pending) {
        return;
      }
      this.pending.delete(message.id);
      pending.cleanup();
      pending.resolve(value);
    }, () => {
      if (this.pending.get(message.id) !== pending) {
        return;
      }
      this.pending.delete(message.id);
      pending.cleanup();
      pending.reject(
        new NarrationAdapterProblem(
          pending.operation === "submit"
            ? "narration.submission_uncertain"
            : "narration.provider_result_invalid",
          false
        )
      );
    });
  }

  close(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    for (const [id, pending] of this.pending) {
      pending.cleanup();
      try {
        this.postMessage({
          kind: "narration-adapter-cancel",
          protocolVersion: productionUtilityProtocolVersion,
          id
        });
      } catch {
        // Boundary closure is already the cancellation signal.
      }
      pending.reject(
        pending.operation === "submit" && pending.requestSent
          ? new NarrationAdapterProblem(
              "narration.submission_uncertain",
              false
            )
          : new NarrationAdapterProblem(
              "narration.provider_unavailable",
              true
            )
      );
    }
    this.pending.clear();
  }

  private send<T>(
    operation: NarrationOperation,
    payload:
      | Record<string, never>
      | NarrationSynthesisRequest
      | { taskId: string }
      | { fileId: string },
    options: NarrationOperationOptions,
    expectedIdentifier?: string
  ): Promise<T> {
    if (this.closed) {
      return Promise.reject(
        new NarrationAdapterProblem(
          "narration.provider_unavailable",
          true
        )
      );
    }
    const id = randomUUID();
    return new Promise<T>((resolve, reject) => {
      const signal = options.signal;
      const onAbort = () => {
        const pending = this.pending.get(id);
        if (pending === undefined) {
          return;
        }
        this.pending.delete(id);
        pending.cleanup();
        try {
          this.postMessage({
            kind: "narration-adapter-cancel",
            protocolVersion: productionUtilityProtocolVersion,
            id
          });
        } catch {
          // The rejected operation is already locally cancelled.
        }
        reject(
          new NarrationAdapterProblem(
            operation === "submit" && pending.requestSent
              ? "narration.submission_uncertain"
              : "narration.request_cancelled",
            operation === "submit" && pending.requestSent ? false : true
          )
        );
      };
      const cleanup = () => signal?.removeEventListener("abort", onAbort);
      this.pending.set(id, {
        operation,
        ...(expectedIdentifier === undefined ? {} : { expectedIdentifier }),
        ...(signal === undefined ? {} : { signal }),
        responseReceived: false,
        requestSent: false,
        cleanup,
        resolve: (value) => resolve(value as T),
        reject
      });
      signal?.addEventListener("abort", onAbort, { once: true });
      if (signal?.aborted === true) {
        onAbort();
        return;
      }
      try {
        this.postMessage({
          kind: "narration-adapter-request",
          protocolVersion: productionUtilityProtocolVersion,
          id,
          operation,
          payload
        } as ProductionUtilityNarrationAdapterRequest);
        const pending = this.pending.get(id);
        if (pending !== undefined) {
          pending.requestSent = true;
        }
      } catch {
        this.pending.delete(id);
        cleanup();
        reject(
          new NarrationAdapterProblem(
            "narration.provider_unavailable",
            true
          )
        );
      }
    });
  }
}

async function sanitizeResponseValue(
  operation: NarrationOperation,
  expectedIdentifier: string | undefined,
  value: unknown,
  postMessage: (message: NarrationOutboundMessage) => void,
  signal?: AbortSignal
): Promise<unknown> {
  throwIfNarrationCancelled(signal);
  if (operation === "list_voices") {
    return validateNarrationVoiceCatalog(value);
  }
  if (operation === "preview" || operation === "download") {
    if (operation === "download" && stagedArtifactToken(value) !== null) {
      const token = stagedArtifactToken(value)!;
      try {
        const staged = validateNarrationStagedArtifact(value);
        if (!isAbsolute(staged.audioFile.path)) {
          throw new Error("Staging path must be absolute.");
        }
        const audioBytes = await readBoundedRegularFileBytes(
          staged.audioFile.path,
          maximumNarrationTransportAudioBytes,
          {
            requireSingleLink: true,
            ...(signal === undefined ? {} : { signal })
          }
        );
        throwIfNarrationCancelled(signal);
        if (
          audioBytes.byteLength !== staged.audioFile.byteLength ||
          createHash("sha256").update(audioBytes).digest("hex") !==
            staged.audioFile.sha256
        ) {
          throw new Error("Staged narration audio changed.");
        }
        const verifiedAudioBytes = new Uint8Array(
          audioBytes.buffer,
          audioBytes.byteOffset,
          audioBytes.byteLength
        );
        return validateNarrationArtifact(
          {
            audioBytes: verifiedAudioBytes,
            mediaType: staged.mediaType,
            durationMilliseconds: staged.durationMilliseconds,
            sampleRateHz: staged.sampleRateHz,
            channels: staged.channels,
            sentenceTimings: staged.sentenceTimings
          },
          { requireSentenceTimings: true, cloneAudioBytes: false }
        );
      } finally {
        releaseStagedArtifact(token, postMessage);
      }
    }
    const artifact = validateNarrationArtifact(value, {
      requireSentenceTimings: operation === "download"
    });
    throwIfNarrationCancelled(signal);
    return {
      ...artifact,
      audioBytes: Uint8Array.from(artifact.audioBytes),
      sentenceTimings: artifact.sentenceTimings.map((timing) => ({ ...timing }))
    };
  }
  if (operation === "submit") {
    if (!isRecord(value) || typeof value.taskId !== "string") {
      throw new Error("Invalid narration task submission.");
    }
    assertNarrationTaskIdentifier(value.taskId);
    return { taskId: value.taskId };
  }
  if (
    !isRecord(value) ||
    typeof value.taskId !== "string" ||
    value.taskId !== expectedIdentifier ||
    typeof value.status !== "string"
  ) {
    throw new Error("Invalid narration task status.");
  }
  assertNarrationTaskIdentifier(value.taskId);
  if (value.status === "processing") {
    return { taskId: value.taskId, status: value.status };
  }
  if (value.status === "succeeded" && typeof value.fileId === "string") {
    assertNarrationTaskIdentifier(value.fileId);
    return {
      taskId: value.taskId,
      status: value.status,
      fileId: value.fileId
    };
  }
  if (
    (value.status === "failed" || value.status === "expired") &&
    typeof value.retryable === "boolean"
  ) {
    return {
      taskId: value.taskId,
      status: value.status,
      retryable: value.retryable
    };
  }
  throw new Error("Invalid narration task status.");
}

function releaseStagedArtifact(
  token: string,
  postMessage: (message: NarrationOutboundMessage) => void
): void {
  try {
    postMessage({
      kind: "narration-staged-artifact-release",
      protocolVersion: productionUtilityProtocolVersion,
      token
    });
  } catch {
    // Main also owns a fallback lease and releases on Utility boundary exit.
  }
}

function stagedArtifactToken(value: unknown): string | null {
  if (
    !isRecord(value) ||
    !isRecord(value.audioFile) ||
    typeof value.audioFile.token !== "string" ||
    !/^narration_staging_[A-Za-z0-9_-]{1,192}$/u.test(value.audioFile.token)
  ) {
    return null;
  }
  return value.audioFile.token;
}

function isNarrationResponse(
  value: unknown
): value is ProductionUtilityNarrationAdapterResponse {
  return (
    isRecord(value) &&
    value.kind === "narration-adapter-response" &&
    value.protocolVersion === productionUtilityProtocolVersion &&
    typeof value.id === "string" &&
    typeof value.ok === "boolean" &&
    (value.ok === true ||
      (isRecord(value.problem) &&
        typeof value.problem.code === "string" &&
        typeof value.problem.message === "string" &&
        typeof value.problem.retryable === "boolean"))
  );
}

function cloneRequest(
  request: NarrationSynthesisRequest
): NarrationSynthesisRequest {
  return {
    ...request,
    pausesSeconds: { ...request.pausesSeconds },
    ...(request.pronunciationDictionary === undefined
      ? {}
      : {
          pronunciationDictionary: request.pronunciationDictionary.map(
            (entry) => ({ ...entry }),
          ),
        }),
    audio: { ...request.audio }
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
