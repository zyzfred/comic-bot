import { randomUUID } from "node:crypto";
import { lstat, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

import { utilityProcess } from "electron";
import type { UtilityProcess } from "electron";

import type { BatchAgentRunner } from "../agents/batch-agent-runner";
import { isBatchAgentTaskContext } from "../agents/batch-agent-runner";
import { readBoundedRegularFileBytes } from "../node/bounded-regular-file";
import {
  maximumLocalReferenceBytes,
  readLocalReferenceCandidate,
} from "../characters/local-reference-import";
import {
  BrowserImageGeneratorProblem,
  type BrowserImageCandidateDownload,
  type BrowserImageGenerationCheckpoint,
  type BrowserImageGenerationOutcome,
  type BrowserImageGenerationRequest,
  type BrowserImageProjectIdentity,
  type BrowserImageReferenceArtifact,
  type BrowserImageReferenceUploadCapability,
  type JimengBrowserAutomation,
  type JimengBrowserAutomationGenerationRequest,
} from "../images/browser-image-generator";
import { isCandidateImageIncompleteReason } from "../shared/candidate-image-contract";
import { isAllowedBrowserImageReferencePath } from "../images/browser-image-reference-path";
import { assertProjectDocument } from "../project-store/project-document";
import {
  assertValidCharacterDesignCatalog,
  characterDesignCatalogStatus,
  type CharacterDesignCatalogDocument,
  type CharacterDesignsSnapshot,
  type CharacterIdentityInvalidationImpact,
} from "../shared/character-design-contract";
import type {
  CharacterReferenceGenerationProjection,
  CharacterReferenceImageModel,
} from "../shared/character-reference-generation-contract";
import type { BrowserImageRecoveryStage } from "../shared/browser-image-recovery-stage";
import { isProjectId } from "../shared/project-id";
import {
  assertValidEpisodeRenderMediaReference,
  assertValidEpisodeRenderSnapshot,
} from "../shared/render-api";
import {
  assertNarrationRequest,
  assertNarrationTaskIdentifier,
  isNarrationVoiceCatalogAdapter,
  isStagingNarrationAdapter,
  NarrationAdapterProblem,
  validateNarrationArtifact,
  validateNarrationStagedArtifact,
  validateNarrationVoiceCatalog,
  type NarrationAdapter,
  type NarrationAdapterProblemCode,
  type NarrationSynthesisRequest,
} from "../narration/narration-adapter";
import type {
  CommandReceipt,
  EpisodeCandidateImageMediaReference,
  EventScope,
  ProductionCommand,
  ProductionEngine,
  ProductionEvent,
  ProductionQuery,
  ProjectRuntimeIdentity,
  ProjectSnapshot,
  QueryResult,
} from "./production-engine";
import {
  ProductionProblem,
  supportedProjectSchemaVersion,
} from "./production-engine";
import type { ImageGenerationBrowserSession } from "../shared/settings-contract";
import {
  assertValidDeliverySecretScanFiles,
  DeliverySecretScanProblem,
  type MainDeliverySecretScannerAuthority,
} from "../shared/delivery-secret-scan";
import type {
  ProductionUtilityEventMessage,
  ProductionUtilityBatchAgentRequest,
  ProductionUtilityBatchAgentResponse,
  ProductionUtilityMessage,
  ProductionUtilityNarrationAdapterRequest,
  ProductionUtilityNarrationAdapterResponse,
  ProductionUtilityBrowserImageRequest,
  ProductionUtilityBrowserImageResponse,
  ProductionUtilityDeliverySecretScanRequest,
  ProductionUtilityDeliverySecretScanResponse,
  ProductionUtilityRequest,
  ProductionUtilityRequestBody,
  ProductionUtilityResponse,
  ProductionUtilitySubscriptionEnded,
} from "./utility-transport";
import {
  isProductionCancelCommand,
  productionUtilityProtocolVersion,
} from "./utility-transport";

const startupTimeoutMs = 5_000;
const queryTimeoutMs = 15_000;
const deliveryQueryTimeoutMs = 15 * 60 * 1_000;
const shutdownTimeoutMs = 2_000;
const utilityShutdownAckTimeoutMs = 1_000;
const maximumConsecutiveRestarts = 3;
const initialRestartDelayMs = 100;
const stagedNarrationArtifactTtlMs = 10 * 60 * 1_000;
const stagedBrowserImageCandidateTtlMs = 10 * 60 * 1_000;
const maximumBrowserImageCandidates = 4;
const maximumBrowserImageReferences = 16;
const maximumBrowserImageCandidateBytes = 32 * 1024 * 1024;
const maximumBrowserImageSubmissionBaselineIds = 256;
const maximumProjectDocumentBytes = 64 * 1024 * 1024;

function utilityRequestTimeoutMs(
  body: ProductionUtilityRequestBody,
): number | null {
  if (body.operation === "execute") return null;
  if (
    body.operation === "inspect" &&
    body.payload.type === "episode.delivery"
  ) {
    // Delivery inspection deliberately performs the same bounded FFprobe and
    // integrity checks as export. Give its ten-minute media probe enough room
    // to finish, while still recovering if the worker or response path stalls.
    return deliveryQueryTimeoutMs;
  }
  return queryTimeoutMs;
}

type PendingRequest = {
  timeout: ReturnType<typeof setTimeout> | null;
  resolve(value: unknown): void;
  reject(error: unknown): void;
};

type EventSubscription = {
  id: string;
  scope: EventScope;
  lastCursor: number | undefined;
  buffer: EventBuffer<ProductionEvent>;
  child: UtilityProcess | null;
};

type PendingBatchAgentRequest = {
  child: UtilityProcess;
  runId?: string;
};

type PendingNarrationAdapterRequest = {
  child: UtilityProcess;
  controller: AbortController;
};

type StagedNarrationArtifactLease = {
  child: UtilityProcess;
  timeout: ReturnType<typeof setTimeout>;
};

type PendingBrowserImageRequest = {
  child: UtilityProcess;
  controller: AbortController;
};

type PendingDeliverySecretScanRequest = {
  child: UtilityProcess;
  controller: AbortController;
};

type StagedBrowserImageCandidateLease = {
  child: UtilityProcess;
  automation: JimengBrowserAutomation;
  timeout: ReturnType<typeof setTimeout>;
};

type StagedBrowserImageReference = {
  capability: BrowserImageReferenceUploadCapability;
};

export type JimengBrowserAutomationFactory = () =>
  JimengBrowserAutomation | Promise<JimengBrowserAutomation>;

type PendingProjectAuthorization = {
  child: UtilityProcess;
  promise: Promise<boolean>;
  resolve(authorized: boolean): void;
};

export class UtilityProductionEngine implements ProductionEngine {
  private child: UtilityProcess | null = null;
  private starting: Promise<void> | null = null;
  private readonly pending = new Map<string, PendingRequest>();
  private readonly pendingBatchAgentRequests = new Map<
    string,
    PendingBatchAgentRequest
  >();
  private readonly pendingNarrationAdapterRequests = new Map<
    string,
    PendingNarrationAdapterRequest
  >();
  private readonly stagedNarrationArtifacts = new Map<
    string,
    StagedNarrationArtifactLease
  >();
  private readonly pendingBrowserImageRequests = new Map<
    string,
    PendingBrowserImageRequest
  >();
  private readonly pendingDeliverySecretScanRequests = new Map<
    string,
    PendingDeliverySecretScanRequest
  >();
  private readonly stagedBrowserImageCandidates = new Map<
    string,
    StagedBrowserImageCandidateLease
  >();
  private browserImageAutomation: JimengBrowserAutomation | null = null;
  private browserImageAutomationStarting: Promise<JimengBrowserAutomation> | null =
    null;
  private browserImageAutomationClosing: Promise<void> | null = null;
  private browserImageAutomationOwner: UtilityProcess | null = null;
  private pendingProjectAuthorization: PendingProjectAuthorization | null =
    null;
  private readonly subscriptions = new Map<string, EventSubscription>();
  private readonly problemListeners = new Set<
    (problem: ProductionProblem) => void
  >();
  private recoveryProjectIdentity: ProjectRuntimeIdentity | null = null;
  private terminalProblem: ProductionProblem | null = null;
  private ready = false;
  private stopping = false;
  private restartScheduled = false;
  private restartNotBefore = 0;
  private consecutiveRestarts = 0;

  constructor(
    private readonly modulePath: string,
    private readonly batchAgentRunner?: BatchAgentRunner,
    private readonly narrationAdapter?: NarrationAdapter,
    private readonly browserImageAutomationFactory?: JimengBrowserAutomationFactory,
    private readonly deliverySecretScanner?: MainDeliverySecretScannerAuthority,
  ) {}

  async start(): Promise<void> {
    await this.ensureProcess();
  }

  /**
   * Opens the app-owned image-generation Profile before a Project has prompts
   * to submit. This deliberately bypasses Project authorization because it
   * neither reads Project data nor submits any image generation.
   */
  async openImageGenerationBrowserSession(): Promise<ImageGenerationBrowserSession> {
    try {
      await this.ensureProcess();
      const child = this.child;
      if (child === null || this.pendingBrowserImageRequests.size > 0) {
        throw new BrowserImageGeneratorProblem(
          "browser.operation_in_progress",
          true,
        );
      }
      const automation = await this.getBrowserImageAutomation(child);
      const session = await automation.open();
      return { status: session.status };
    } catch (error) {
      throw new ProductionProblem(
        "images.login_unavailable",
        "The dedicated image-generation browser could not be opened.",
        { cause: error, retryable: true },
      );
    }
  }

  onProblem(listener: (problem: ProductionProblem) => void): () => void {
    this.problemListeners.add(listener);
    return () => this.problemListeners.delete(listener);
  }

  async retryRecovery(): Promise<ProjectSnapshot | null> {
    if (this.stopping) {
      throw new ProductionProblem(
        "engine.process_stopping",
        "The Production Engine is stopping.",
      );
    }

    this.terminalProblem = null;
    this.consecutiveRestarts = 0;
    this.restartNotBefore = 0;
    try {
      await this.ensureProcess();
      if (this.recoveryProjectIdentity === null) {
        return null;
      }
      return await this.inspect({ type: "project.snapshot" });
    } catch (error) {
      const problem = asProductionProblem(
        error,
        this.recoveryProjectIdentity === null
          ? "engine.process_unavailable"
          : "engine.recovery_failed",
        "The Production Engine could not recover.",
      );
      this.setTerminalProblem(problem);
      throw problem;
    }
  }

  async shutdown(): Promise<void> {
    if (this.stopping) {
      return;
    }
    this.stopping = true;
    this.recoveryProjectIdentity = null;

    const starting = this.starting;
    if (starting !== null) {
      await settleWithin(starting, shutdownTimeoutMs);
    }

    const child = this.child;
    if (child !== null && this.ready) {
      await settleWithin(
        this.send(
          {
            kind: "request",
            protocolVersion: productionUtilityProtocolVersion,
            id: randomUUID(),
            operation: "execute",
            payload: {
              type: "project.close",
              commandId: `command_application_quit_${randomUUID()}`,
            },
          },
          shutdownTimeoutMs,
        ),
        shutdownTimeoutMs,
      );
    }

    const problem = new ProductionProblem(
      "engine.process_stopping",
      "The Production Engine is stopping.",
    );
    this.rejectPending(problem);
    this.completeProjectAuthorization(child, false);
    this.cancelBatchAgentRequests(child);
    this.cancelNarrationAdapterRequests(child);
    this.cancelBrowserImageRequests(child);
    this.cancelDeliverySecretScanRequests(child);
    if (child !== null) {
      this.releaseNarrationStagedArtifacts(child);
      this.releaseBrowserImageCandidates(child);
    }
    this.failSubscriptions(problem);
    if (child !== null) {
      try {
        child.postMessage({
          kind: "batch-agent-close",
          protocolVersion: productionUtilityProtocolVersion,
        });
      } catch {
        // The utility exit is already the lifecycle boundary.
      }
      try {
        child.postMessage({
          kind: "narration-adapter-close",
          protocolVersion: productionUtilityProtocolVersion,
        });
      } catch {
        // The utility exit is already the lifecycle boundary.
      }
      try {
        child.postMessage({
          kind: "browser-image-parent-close",
          protocolVersion: productionUtilityProtocolVersion,
        });
      } catch {
        // The utility exit is already the lifecycle boundary.
      }
      try {
        child.postMessage({
          kind: "delivery-secret-scan-parent-close",
          protocolVersion: productionUtilityProtocolVersion,
        });
      } catch {
        // The utility exit is already the lifecycle boundary.
      }
      await this.closeBrowserImageAutomation(child);
      await this.closeUtility(child);
    }
    this.ready = false;
    this.child = null;
    if (child !== null) {
      await this.killUtilityAndWait(child);
    }
  }

  private closeUtility(child: UtilityProcess): Promise<void> {
    const id = randomUUID();
    return new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timeout);
        child.off("message", onMessage);
        child.off("exit", finish);
        resolve();
      };
      const onMessage = (message: unknown) => {
        if (
          typeof message === "object" &&
          message !== null &&
          "kind" in message &&
          message.kind === "shutdown-complete" &&
          "protocolVersion" in message &&
          message.protocolVersion === productionUtilityProtocolVersion &&
          "id" in message &&
          message.id === id
        ) {
          finish();
        }
      };
      const timeout = setTimeout(finish, utilityShutdownAckTimeoutMs);
      timeout.unref?.();
      child.on("message", onMessage);
      child.once("exit", finish);
      try {
        child.postMessage({
          kind: "shutdown",
          protocolVersion: productionUtilityProtocolVersion,
          id,
        });
      } catch {
        finish();
      }
    });
  }

  private async killUtilityAndWait(child: UtilityProcess): Promise<void> {
    if (child.pid === undefined) {
      child.kill();
      return;
    }
    let onExit!: () => void;
    const exited = new Promise<void>((resolve) => {
      onExit = resolve;
      child.once("exit", onExit);
    });
    child.kill();
    try {
      await settleWithin(exited, shutdownTimeoutMs);
    } finally {
      child.off("exit", onExit);
    }
  }

  async execute<C extends ProductionCommand>(
    command: C,
  ): Promise<CommandReceipt<C>> {
    if (
      this.recoveryProjectIdentity !== null &&
      this.recoveryProjectIdentity.schemaVersion !==
        supportedProjectSchemaVersion &&
      command.type !== "project.close"
    ) {
      throw readOnlyProjectProblem();
    }
    if (
      command.type === "episode.images.selection.set" &&
      !isCandidateSelectionCommand(command)
    ) {
      throw invalidUtilityRequest();
    }
    if (
      (command.type === "episode.render.start" ||
        command.type === "episode.render.cancel") &&
      !isEpisodeRenderCommand(command)
    ) {
      throw invalidUtilityRequest();
    }
    if (
      command.type === "production.cancel" &&
      !isProductionCancelCommand(command)
    ) {
      throw invalidUtilityRequest();
    }
    if (command.type === "episode.render.start") {
      await this.request<null>({
        operation: "refresh-render-tools",
        payload: null,
      });
    }
    const opensProject =
      command.type === "project.create" || command.type === "project.open";
    const authorization: { current: PendingProjectAuthorization | null } = {
      current: null,
    };
    let receipt: CommandReceipt<C>;
    try {
      const value = await this.request<unknown>(
        {
          operation: "execute",
          payload: command,
        },
        opensProject
          ? (child) => {
              authorization.current = this.beginProjectAuthorization(child);
            }
          : undefined,
      );
      receipt = decodeCommandReceipt(value, command) as CommandReceipt<C>;
    } catch (error) {
      this.completeProjectAuthorization(
        authorization.current?.child ?? null,
        false,
      );
      throw error;
    }

    if (opensProject) {
      const child = this.child;
      try {
        const identity = await this.inspect({
          type: "project.runtime_identity",
        });
        if (!isProjectRuntimeIdentity(identity)) {
          throw new ProductionProblem(
            "engine.project_identity_invalid",
            "The Production Engine returned an invalid Project identity.",
          );
        }
        if (identity.schemaVersion !== supportedProjectSchemaVersion) {
          this.resetEventReplayForReadOnlyCompatibility();
        }
        this.recoveryProjectIdentity = identity;
        this.completeProjectAuthorization(
          authorization.current?.child ?? null,
          identity.schemaVersion === supportedProjectSchemaVersion,
        );
      } catch (error) {
        this.recoveryProjectIdentity = null;
        this.completeProjectAuthorization(
          authorization.current?.child ?? null,
          false,
        );
        if (child !== null) {
          this.discardUnverifiedProjectProcess(child);
        }
        throw error;
      }
      if (
        command.type === "project.open" &&
        this.recoveryProjectIdentity?.schemaVersion ===
          supportedProjectSchemaVersion
      ) {
        try {
          await this.resumeDeferredProjectWork(null);
        } catch (error) {
          await this.rollbackDeferredProjectOpen();
          throw error;
        }
      }
    } else if (command.type === "project.close") {
      this.recoveryProjectIdentity = null;
      const child = this.child;
      if (child !== null) {
        await this.closeBrowserImageAutomation(child);
      }
    }

    return receipt;
  }

  async inspect<Q extends ProductionQuery>(query: Q): Promise<QueryResult<Q>> {
    if (
      this.recoveryProjectIdentity !== null &&
      this.recoveryProjectIdentity.schemaVersion !==
        supportedProjectSchemaVersion &&
      query.type !== "project.snapshot" &&
      query.type !== "project.runtime_identity"
    ) {
      throw readOnlyProjectProblem();
    }
    if (
      query.type === "episode.candidate_image_media" &&
      !isCandidateImageMediaQuery(query)
    ) {
      throw invalidUtilityRequest();
    }
    if (
      (query.type === "episode.render" ||
        query.type === "episode.render_media") &&
      !isEpisodeRenderQuery(query)
    ) {
      throw invalidUtilityRequest();
    }
    const characterProjectIdentity =
      query.type === "source.character_designs"
        ? this.recoveryProjectIdentity
        : null;
    const value = await this.request<unknown>({
      operation: "inspect",
      payload: query,
    });
    if (query.type === "episode.candidate_image_media") {
      return decodeCandidateImageMediaReference(
        value,
        query.input,
      ) as QueryResult<Q>;
    }
    if (query.type === "episode.render") {
      try {
        return assertValidEpisodeRenderSnapshot(
          value,
          query.input.episodeId,
        ) as QueryResult<Q>;
      } catch (error) {
        throw invalidUtilityResponse(error);
      }
    }
    if (query.type === "episode.render_media") {
      try {
        return assertValidEpisodeRenderMediaReference(
          value,
          query.input,
        ) as QueryResult<Q>;
      } catch (error) {
        throw invalidUtilityResponse(error);
      }
    }
    if (query.type !== "source.character_designs") {
      return value as QueryResult<Q>;
    }
    return (await decodeCharacterDesignsSnapshot(
      value,
      query.input.sourceId,
      async () => {
        if (
          characterProjectIdentity === null ||
          this.recoveryProjectIdentity !== characterProjectIdentity
        ) {
          throw invalidUtilityResponse();
        }
        const authority = await readCharacterDesignSnapshotAuthority(
          characterProjectIdentity,
          query.input.sourceId,
        );
        if (this.recoveryProjectIdentity !== characterProjectIdentity) {
          throw invalidUtilityResponse();
        }
        return authority;
      },
    )) as QueryResult<Q>;
  }

  events(scope: EventScope): AsyncIterable<ProductionEvent> {
    const subscription: EventSubscription = {
      id: randomUUID(),
      scope: { ...scope },
      lastCursor: scope.afterCursor,
      buffer: new EventBuffer<ProductionEvent>(),
      child: null,
    };
    let start: Promise<void> | null = null;
    let closed = false;
    const dispose = () => {
      if (closed) {
        return;
      }
      closed = true;
      this.subscriptions.delete(subscription.id);
      this.unsubscribe(subscription);
      subscription.buffer.end();
    };
    const iterator: AsyncIterableIterator<ProductionEvent> = {
      [Symbol.asyncIterator]() {
        return this;
      },
      next: async () => {
        if (closed) {
          return { done: true, value: undefined };
        }
        if (start === null) {
          this.subscriptions.set(subscription.id, subscription);
          start = this.ensureProcess()
            .then(() => this.subscribe(subscription))
            .catch((error: unknown) => {
              this.subscriptions.delete(subscription.id);
              subscription.buffer.fail(error);
            });
        }
        await start;
        const result = await subscription.buffer.next();
        if (result.done) {
          dispose();
        }
        return result;
      },
      return: async () => {
        dispose();
        return { done: true, value: undefined };
      },
    };
    return iterator;
  }

  private async request<T>(
    body: ProductionUtilityRequestBody,
    beforeSend?: (child: UtilityProcess) => void,
  ): Promise<T> {
    await this.ensureProcess();
    const child = this.child;
    if (child === null) {
      throw new ProductionProblem(
        "engine.process_unavailable",
        "The Production Engine utility process is unavailable.",
      );
    }
    beforeSend?.(child);
    const value = await this.send<T>(
      {
        ...body,
        kind: "request",
        protocolVersion: productionUtilityProtocolVersion,
        id: randomUUID(),
      } as ProductionUtilityRequest,
      utilityRequestTimeoutMs(body),
    );
    // A completed user-facing operation is the stability signal. A mere ready
    // handshake is not enough because a crashing worker can repeatedly reach it.
    this.consecutiveRestarts = 0;
    this.restartNotBefore = 0;
    return value;
  }

  private async resumeDeferredProjectWork(
    timeoutMs: number | null,
  ): Promise<void> {
    const command: Extract<ProductionCommand, { type: "project.resume" }> = {
      type: "project.resume",
      commandId: `command_resume_${randomUUID()}`,
    };
    const value = await this.send<unknown>(
      {
        kind: "request",
        protocolVersion: productionUtilityProtocolVersion,
        id: randomUUID(),
        operation: "execute",
        payload: command,
      },
      timeoutMs,
    );
    decodeCommandReceipt(value, command);
  }

  private async rollbackDeferredProjectOpen(): Promise<void> {
    const child = this.child;
    this.recoveryProjectIdentity = null;
    if (child === null) {
      return;
    }
    const command: Extract<ProductionCommand, { type: "project.close" }> = {
      type: "project.close",
      commandId: `command_rollback_${randomUUID()}`,
    };
    try {
      const value = await this.send<unknown>(
        {
          kind: "request",
          protocolVersion: productionUtilityProtocolVersion,
          id: randomUUID(),
          operation: "execute",
          payload: command,
        },
        queryTimeoutMs,
      );
      decodeCommandReceipt(value, command);
    } catch {
      this.discardUnverifiedProjectProcess(child);
    }
  }

  private send<T>(
    request: ProductionUtilityRequest,
    timeoutMs: number | null,
  ): Promise<T> {
    const child = this.child;
    if (child === null) {
      return Promise.reject(
        new ProductionProblem(
          "engine.process_unavailable",
          "The Production Engine utility process is unavailable.",
        ),
      );
    }

    return new Promise<T>((resolve, reject) => {
      const timeout =
        timeoutMs === null
          ? null
          : setTimeout(() => {
              this.pending.delete(request.id);
              reject(
                new ProductionProblem(
                  "engine.request_timed_out",
                  "The Production Engine request timed out.",
                ),
              );
            }, timeoutMs);
      this.pending.set(request.id, {
        timeout,
        resolve: (value) => resolve(value as T),
        reject,
      });
      try {
        child.postMessage(request);
      } catch (error) {
        if (timeout !== null) {
          clearTimeout(timeout);
        }
        this.pending.delete(request.id);
        reject(
          new ProductionProblem(
            "engine.process_unavailable",
            "The Production Engine request could not be sent.",
            { cause: error },
          ),
        );
      }
    });
  }

  private async ensureProcess(): Promise<void> {
    for (;;) {
      if (this.stopping) {
        throw new ProductionProblem(
          "engine.process_stopping",
          "The Production Engine is stopping.",
        );
      }
      if (this.terminalProblem !== null) {
        throw this.terminalProblem;
      }
      if (this.starting !== null) {
        await this.starting;
        return;
      }
      if (this.child !== null && this.ready) {
        return;
      }

      const remainingBackoffMs = this.restartNotBefore - Date.now();
      if (remainingBackoffMs > 0) {
        await delay(remainingBackoffMs);
        continue;
      }

      const operation = this.spawnAndRestore();
      const tracked = operation.finally(() => {
        if (this.starting === tracked) {
          this.starting = null;
        }
      });
      this.starting = tracked;
      await tracked;
      return;
    }
  }

  private async spawnAndRestore(): Promise<void> {
    if (this.stopping) {
      throw new ProductionProblem(
        "engine.process_stopping",
        "The Production Engine is stopping.",
      );
    }

    const child = utilityProcess.fork(this.modulePath, [], {
      serviceName: "static-comic-production-engine",
      stdio: "ignore",
    });
    this.child = child;
    this.ready = false;

    child.on("message", (message: unknown) => {
      this.receive(child, message);
    });
    child.once("exit", (code) => {
      this.handleExit(child, code);
    });

    try {
      await this.waitForReady(child);
      if (this.stopping) {
        throw new ProductionProblem(
          "engine.process_stopping",
          "The Production Engine is stopping.",
        );
      }

      const recoveryIdentity = this.recoveryProjectIdentity;
      if (recoveryIdentity !== null) {
        try {
          await assertCurrentProjectIdentity(recoveryIdentity);
          await this.send(
            {
              kind: "request",
              protocolVersion: productionUtilityProtocolVersion,
              id: randomUUID(),
              operation: "execute",
              payload: {
                type: "project.open",
                commandId: `command_restore_${randomUUID()}`,
                input: {
                  packagePath: recoveryIdentity.packagePath,
                  expectedRuntimeIdentity: recoveryIdentity,
                },
              },
            },
            queryTimeoutMs,
          );
          const restoredIdentity = await this.send(
            {
              kind: "request",
              protocolVersion: productionUtilityProtocolVersion,
              id: randomUUID(),
              operation: "inspect",
              payload: { type: "project.runtime_identity" },
            },
            queryTimeoutMs,
          );
          if (
            !isProjectRuntimeIdentity(restoredIdentity) ||
            !sameProjectRuntimeIdentity(recoveryIdentity, restoredIdentity)
          ) {
            throw new ProductionProblem(
              "engine.recovery_failed",
              "The restored Project does not match the open Project.",
            );
          }
          await this.resumeDeferredProjectWork(queryTimeoutMs);
        } catch (error) {
          if (
            error instanceof ProductionProblem &&
            (error.code === "engine.process_interrupted" ||
              error.code === "engine.process_unavailable")
          ) {
            throw error;
          }
          throw new ProductionProblem(
            "engine.recovery_failed",
            "The Production Engine could not restore the open Project.",
            { cause: error },
          );
        }
      }

      this.ready = true;
      for (const subscription of this.subscriptions.values()) {
        this.subscribe(subscription);
      }
    } catch (error) {
      const problem = asProductionProblem(
        error,
        "engine.process_unavailable",
        "The Production Engine could not start.",
      );
      if (problem.code === "engine.recovery_failed") {
        this.setTerminalProblem(problem);
      }
      if (this.child === child) {
        this.child = null;
      }
      this.ready = false;
      child.kill();
      throw problem;
    }
  }

  private waitForReady(child: UtilityProcess): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        cleanup();
        reject(
          new ProductionProblem(
            "engine.start_timed_out",
            "The Production Engine did not become ready in time.",
          ),
        );
      }, startupTimeoutMs);
      const onMessage = (message: unknown) => {
        if (!isReadyMessage(message)) {
          return;
        }
        cleanup();
        resolve();
      };
      const onError = (_type: "FatalError", location: string) => {
        cleanup();
        reject(
          new ProductionProblem(
            "engine.process_unavailable",
            `The Production Engine utility process failed at ${location}.`,
          ),
        );
      };
      const onExit = (code: number) => {
        cleanup();
        reject(
          new ProductionProblem(
            "engine.process_unavailable",
            `The Production Engine utility process exited with code ${code}.`,
          ),
        );
      };
      const cleanup = () => {
        clearTimeout(timeout);
        child.off("message", onMessage);
        child.off("error", onError);
        child.off("exit", onExit);
      };

      child.on("message", onMessage);
      child.once("error", onError);
      child.once("exit", onExit);
    });
  }

  private receive(child: UtilityProcess, message: unknown): void {
    if (this.child !== child) {
      return;
    }
    if (isBatchAgentRequest(message)) {
      this.handleBatchAgentRequest(child, message);
      return;
    }
    if (isBatchAgentCancel(message)) {
      this.requestBatchAgentCancellation(child, message.id);
      return;
    }
    if (isNarrationAdapterRequest(message)) {
      this.handleNarrationAdapterRequest(child, message);
      return;
    }
    if (isNarrationAdapterCancel(message)) {
      this.cancelNarrationAdapterRequest(child, message.id);
      return;
    }
    if (isNarrationStagedArtifactRelease(message)) {
      this.releaseNarrationStagedArtifact(child, message.token);
      return;
    }
    if (isBrowserImageRequest(message)) {
      this.handleBrowserImageRequest(child, message);
      return;
    }
    if (isBrowserImageCancel(message)) {
      this.cancelBrowserImageRequest(child, message.id);
      return;
    }
    if (isBrowserImageStagedCandidateRelease(message)) {
      this.releaseBrowserImageCandidate(child, message.stagingToken);
      return;
    }
    if (isDeliverySecretScanRequest(message)) {
      this.handleDeliverySecretScanRequest(child, message);
      return;
    }
    if (isDeliverySecretScanCancel(message)) {
      this.cancelDeliverySecretScanRequest(child, message.id);
      return;
    }
    if (isResponseMessage(message)) {
      const pending = this.pending.get(message.id);
      if (pending === undefined) {
        return;
      }
      if (pending.timeout !== null) {
        clearTimeout(pending.timeout);
      }
      this.pending.delete(message.id);

      if (message.ok) {
        pending.resolve(message.value);
      } else {
        pending.reject(
          new ProductionProblem(message.problem.code, message.problem.message, {
            retryable: message.problem.retryable,
          }),
        );
      }
      return;
    }

    if (isEventMessage(message)) {
      const subscription = this.subscriptions.get(message.subscriptionId);
      if (subscription?.child !== child) {
        return;
      }
      if (
        subscription.lastCursor !== undefined &&
        message.event.cursor <= subscription.lastCursor
      ) {
        return;
      }
      subscription.lastCursor = message.event.cursor;
      subscription.buffer.push(message.event);
      this.consecutiveRestarts = 0;
      this.restartNotBefore = 0;
      return;
    }

    if (isSubscriptionEndedMessage(message)) {
      const subscription = this.subscriptions.get(message.subscriptionId);
      if (subscription?.child !== child) {
        return;
      }
      subscription.child = null;
      this.subscriptions.delete(subscription.id);
      if (message.ok) {
        subscription.buffer.end();
      } else {
        subscription.buffer.fail(
          new ProductionProblem(message.problem.code, message.problem.message),
        );
      }
    }
  }

  private handleExit(child: UtilityProcess, code: number): void {
    if (this.child !== child) {
      return;
    }
    this.child = null;
    this.ready = false;
    for (const subscription of this.subscriptions.values()) {
      if (subscription.child === child) {
        subscription.child = null;
      }
      subscription.lastCursor = undefined;
    }
    const problem = new ProductionProblem(
      "engine.process_interrupted",
      `The Production Engine utility process exited with code ${code}.`,
    );
    this.rejectPending(problem);
    this.completeProjectAuthorization(child, false);
    this.cancelBatchAgentRequests(child);
    this.cancelNarrationAdapterRequests(child);
    this.cancelBrowserImageRequests(child);
    this.cancelDeliverySecretScanRequests(child);
    this.releaseNarrationStagedArtifacts(child);
    this.releaseBrowserImageCandidates(child);
    void this.closeBrowserImageAutomation(child);

    if (this.stopping) {
      return;
    }
    if (this.consecutiveRestarts >= maximumConsecutiveRestarts) {
      this.setTerminalProblem(
        new ProductionProblem(
          this.recoveryProjectIdentity === null
            ? "engine.process_unavailable"
            : "engine.recovery_failed",
          "The Production Engine stopped repeatedly and could not recover.",
          { cause: problem },
        ),
      );
      return;
    }
    this.consecutiveRestarts += 1;
    this.scheduleRestart();
  }

  private discardUnverifiedProjectProcess(child: UtilityProcess): void {
    if (this.child !== child) {
      return;
    }
    this.child = null;
    this.ready = false;
    const problem = new ProductionProblem(
      "engine.project_identity_invalid",
      "The Production Engine could not verify the open Project.",
    );
    this.rejectPending(problem);
    this.completeProjectAuthorization(child, false);
    this.cancelBatchAgentRequests(child);
    this.cancelNarrationAdapterRequests(child);
    this.cancelBrowserImageRequests(child);
    this.cancelDeliverySecretScanRequests(child);
    this.releaseNarrationStagedArtifacts(child);
    this.releaseBrowserImageCandidates(child);
    void this.closeBrowserImageAutomation(child);
    for (const subscription of this.subscriptions.values()) {
      if (subscription.child === child) {
        subscription.child = null;
      }
      subscription.lastCursor = undefined;
    }
    child.kill();
    this.scheduleRestart();
  }

  private handleBatchAgentRequest(
    child: UtilityProcess,
    request: ProductionUtilityBatchAgentRequest,
  ): void {
    if (
      this.recoveryProjectIdentity === null ||
      this.recoveryProjectIdentity.schemaVersion !==
        supportedProjectSchemaVersion ||
      request.payload.projectPath !==
        this.recoveryProjectIdentity.packagePath ||
      !sameProjectRuntimeIdentity(
        this.recoveryProjectIdentity,
        request.payload.expectedProjectIdentity,
      )
    ) {
      try {
        child.postMessage({
          kind: "batch-agent-response",
          protocolVersion: productionUtilityProtocolVersion,
          id: request.id,
          ok: false,
          problem: {
            code: "agent.batch_project_unauthorized",
            message: "agent.batch_project_unauthorized",
            retryable: false,
          },
        } satisfies ProductionUtilityBatchAgentResponse);
      } catch {
        // A process exit makes this rejection obsolete.
      }
      return;
    }
    if (this.pendingBatchAgentRequests.has(request.id)) {
      return;
    }
    this.pendingBatchAgentRequests.set(request.id, {
      child,
      ...(request.operation === "run" ? { runId: request.payload.runId } : {}),
    });
    const operation =
      this.batchAgentRunner === undefined
        ? Promise.reject(
            new ProductionProblem(
              "agent.batch_unavailable",
              "No main-process batch Agent runner is available.",
            ),
          )
        : request.operation === "resolve"
          ? this.batchAgentRunner.resolve(request.payload)
          : this.batchAgentRunner.run(request.payload);
    void operation.then(
      (value) => {
        this.completeBatchAgentRequest(child, request.id, {
          kind: "batch-agent-response",
          protocolVersion: productionUtilityProtocolVersion,
          id: request.id,
          ok: true,
          value: sanitizeBatchAgentValue(request.operation, value),
        });
      },
      (error: unknown) => {
        const problem = asBatchAgentProblem(error);
        this.completeBatchAgentRequest(child, request.id, {
          kind: "batch-agent-response",
          protocolVersion: productionUtilityProtocolVersion,
          id: request.id,
          ok: false,
          problem,
        });
      },
    );
  }

  private completeBatchAgentRequest(
    child: UtilityProcess,
    id: string,
    response: ProductionUtilityBatchAgentResponse,
  ): void {
    if (
      this.child !== child ||
      this.pendingBatchAgentRequests.get(id)?.child !== child
    ) {
      return;
    }
    this.pendingBatchAgentRequests.delete(id);
    try {
      child.postMessage(response);
    } catch {
      // A process exit makes this completion obsolete.
    }
  }

  private cancelBatchAgentRequests(child: UtilityProcess | null): void {
    if (child === null) {
      return;
    }
    for (const [id, pending] of this.pendingBatchAgentRequests) {
      if (pending.child === child) {
        this.dropBatchAgentRequest(child, id);
      }
    }
  }

  private requestBatchAgentCancellation(
    child: UtilityProcess,
    id: string,
  ): void {
    const pending = this.pendingBatchAgentRequests.get(id);
    if (pending?.child !== child) {
      return;
    }
    if (pending.runId !== undefined) {
      this.cancelBatchAgentRun(pending.runId);
    }
  }

  private dropBatchAgentRequest(child: UtilityProcess, id: string): void {
    const pending = this.pendingBatchAgentRequests.get(id);
    if (pending?.child !== child) {
      return;
    }
    this.pendingBatchAgentRequests.delete(id);
    if (pending.runId !== undefined) {
      this.cancelBatchAgentRun(pending.runId);
    }
  }

  private cancelBatchAgentRun(runId: string): void {
    try {
      const cancellation = this.batchAgentRunner?.cancel(runId);
      if (cancellation !== undefined) {
        void cancellation.catch(() => undefined);
      }
    } catch {
      // The original request remains responsible for its terminal response.
    }
  }

  private handleDeliverySecretScanRequest(
    child: UtilityProcess,
    request: ProductionUtilityDeliverySecretScanRequest,
  ): void {
    if (this.pendingDeliverySecretScanRequests.has(request.id)) {
      return;
    }
    const controller = new AbortController();
    this.pendingDeliverySecretScanRequests.set(request.id, {
      child,
      controller,
    });
    const operation = this.waitForProjectAuthorization(child).then(
      async (authorized) => {
        const projectIdentity = this.recoveryProjectIdentity;
        if (
          !authorized ||
          projectIdentity === null ||
          this.child !== child ||
          this.deliverySecretScanner === undefined
        ) {
          throw new DeliverySecretScanProblem(
            "delivery.secret_scan_failed",
            true,
          );
        }
        await this.deliverySecretScanner.scan(
          projectIdentity.packagePath,
          request.files,
          controller.signal,
        );
      },
    );
    void operation.then(
      () =>
        this.completeDeliverySecretScanRequest(child, request.id, {
          kind: "delivery-secret-scan-response",
          protocolVersion: productionUtilityProtocolVersion,
          id: request.id,
          ok: true,
        }),
      (error: unknown) => {
        const problem = asDeliverySecretScanProblem(error);
        this.completeDeliverySecretScanRequest(child, request.id, {
          kind: "delivery-secret-scan-response",
          protocolVersion: productionUtilityProtocolVersion,
          id: request.id,
          ok: false,
          problem: {
            code: problem.code,
            retryable: problem.retryable,
          },
        });
      },
    );
  }

  private completeDeliverySecretScanRequest(
    child: UtilityProcess,
    id: string,
    response: ProductionUtilityDeliverySecretScanResponse,
  ): void {
    if (
      this.child !== child ||
      this.pendingDeliverySecretScanRequests.get(id)?.child !== child
    ) {
      return;
    }
    this.pendingDeliverySecretScanRequests.delete(id);
    try {
      child.postMessage(response);
    } catch {
      // A process exit makes this completion obsolete.
    }
  }

  private cancelDeliverySecretScanRequests(child: UtilityProcess | null): void {
    if (child === null) return;
    for (const [id, pending] of this.pendingDeliverySecretScanRequests) {
      if (pending.child === child) {
        this.cancelDeliverySecretScanRequest(child, id);
      }
    }
  }

  private cancelDeliverySecretScanRequest(
    child: UtilityProcess,
    id: string,
  ): void {
    const pending = this.pendingDeliverySecretScanRequests.get(id);
    if (pending?.child !== child) return;
    this.pendingDeliverySecretScanRequests.delete(id);
    pending.controller.abort();
  }

  private handleNarrationAdapterRequest(
    child: UtilityProcess,
    request: ProductionUtilityNarrationAdapterRequest,
  ): void {
    if (this.pendingNarrationAdapterRequests.has(request.id)) {
      return;
    }
    const controller = new AbortController();
    this.pendingNarrationAdapterRequests.set(request.id, {
      child,
      controller,
    });
    const operation =
      this.narrationAdapter === undefined
        ? Promise.reject(
            new NarrationAdapterProblem("narration.provider_unavailable", true),
          )
        : this.waitForProjectAuthorization(child).then((authorized) => {
            if (!authorized) {
              throw new NarrationAdapterProblem(
                "narration.provider_unavailable",
                true,
              );
            }
            return invokeNarrationAdapter(
              this.narrationAdapter!,
              request,
              controller.signal,
            );
          });
    void operation.then(
      (value) => {
        let sanitized: unknown;
        try {
          sanitized = sanitizeNarrationAdapterValue(request, value);
        } catch {
          const token = narrationStagedArtifactToken(value);
          if (token !== null) {
            this.releaseUntrackedNarrationStagedArtifact(token);
          }
          this.completeNarrationAdapterRequest(child, request.id, {
            kind: "narration-adapter-response",
            protocolVersion: productionUtilityProtocolVersion,
            id: request.id,
            ok: false,
            problem: {
              code: "narration.provider_result_invalid",
              message: "narration.provider_result_invalid",
              retryable: false,
            },
          });
          return;
        }
        this.completeNarrationAdapterRequest(child, request.id, {
          kind: "narration-adapter-response",
          protocolVersion: productionUtilityProtocolVersion,
          id: request.id,
          ok: true,
          value: sanitized,
        });
      },
      (error: unknown) => {
        this.completeNarrationAdapterRequest(child, request.id, {
          kind: "narration-adapter-response",
          protocolVersion: productionUtilityProtocolVersion,
          id: request.id,
          ok: false,
          problem: asNarrationAdapterProblem(error),
        });
      },
    );
  }

  private completeNarrationAdapterRequest(
    child: UtilityProcess,
    id: string,
    response: ProductionUtilityNarrationAdapterResponse,
  ): void {
    const stagedToken = response.ok
      ? narrationStagedArtifactToken(response.value)
      : null;
    if (
      this.child !== child ||
      this.pendingNarrationAdapterRequests.get(id)?.child !== child
    ) {
      if (stagedToken !== null) {
        this.releaseUntrackedNarrationStagedArtifact(stagedToken);
      }
      return;
    }
    this.pendingNarrationAdapterRequests.delete(id);
    if (stagedToken !== null) {
      const timeout = setTimeout(() => {
        this.releaseNarrationStagedArtifact(child, stagedToken);
      }, stagedNarrationArtifactTtlMs);
      timeout.unref?.();
      this.stagedNarrationArtifacts.set(stagedToken, { child, timeout });
    }
    try {
      child.postMessage(response);
    } catch {
      if (stagedToken !== null) {
        this.releaseNarrationStagedArtifact(child, stagedToken);
      }
    }
  }

  private cancelNarrationAdapterRequests(child: UtilityProcess | null): void {
    if (child === null) {
      return;
    }
    for (const [id, pending] of this.pendingNarrationAdapterRequests) {
      if (pending.child === child) {
        this.cancelNarrationAdapterRequest(child, id);
      }
    }
  }

  private cancelNarrationAdapterRequest(
    child: UtilityProcess,
    id: string,
  ): void {
    const pending = this.pendingNarrationAdapterRequests.get(id);
    if (pending?.child !== child) {
      return;
    }
    this.pendingNarrationAdapterRequests.delete(id);
    pending.controller.abort();
  }

  private releaseNarrationStagedArtifact(
    child: UtilityProcess,
    token: string,
  ): void {
    const lease = this.stagedNarrationArtifacts.get(token);
    if (lease?.child !== child) {
      return;
    }
    this.stagedNarrationArtifacts.delete(token);
    clearTimeout(lease.timeout);
    this.releaseUntrackedNarrationStagedArtifact(token);
  }

  private releaseUntrackedNarrationStagedArtifact(token: string): void {
    if (
      this.narrationAdapter !== undefined &&
      isStagingNarrationAdapter(this.narrationAdapter)
    ) {
      void Promise.resolve(
        this.narrationAdapter.releaseStagedArtifact(token),
      ).catch(() => undefined);
    }
  }

  private releaseNarrationStagedArtifacts(child: UtilityProcess): void {
    for (const [token, lease] of this.stagedNarrationArtifacts) {
      if (lease.child === child) {
        this.releaseNarrationStagedArtifact(child, token);
      }
    }
  }

  private handleBrowserImageRequest(
    child: UtilityProcess,
    request: ProductionUtilityBrowserImageRequest,
  ): void {
    if (this.pendingBrowserImageRequests.has(request.id)) {
      return;
    }
    const controller = new AbortController();
    this.pendingBrowserImageRequests.set(request.id, { child, controller });
    let requestAutomation: JimengBrowserAutomation | null = null;
    const operation =
      request.operation === "close"
        ? this.closeBrowserImageAutomation(child, request.id)
        : this.waitForProjectAuthorization(child).then(async (authorized) => {
            const projectIdentity = this.recoveryProjectIdentity;
            if (
              !authorized ||
              projectIdentity === null ||
              this.child !== child
            ) {
              throw new BrowserImageGeneratorProblem(
                "browser.reference_invalid",
                false,
              );
            }
            if (
              request.operation === "generate" &&
              "payload" in request &&
              !samePortableProjectIdentity(
                request.payload.request.projectIdentity,
                projectIdentity,
              )
            ) {
              throw new BrowserImageGeneratorProblem(
                "browser.reference_invalid",
                false,
              );
            }
            const automation = await this.getBrowserImageAutomation(child);
            requestAutomation = automation;
            if (
              this.recoveryProjectIdentity !== projectIdentity ||
              controller.signal.aborted
            ) {
              throw new BrowserImageGeneratorProblem("browser.aborted", true);
            }
            return invokeBrowserImageAutomation(
              automation,
              request,
              projectIdentity,
              controller.signal,
            );
          });
    void operation.then(
      (value) => {
        let sanitized: unknown;
        try {
          sanitized = sanitizeBrowserImageValue(request, value);
        } catch (error: unknown) {
          this.releaseUntrackedBrowserImageCandidates(value, requestAutomation);
          const problem =
            error instanceof BrowserImageGeneratorProblem
              ? asBrowserImageProblem(error)
              : {
                  code: "browser.response_invalid" as const,
                  message: "browser.response_invalid",
                  retryable: false,
                };
          this.completeBrowserImageRequest(
            child,
            request.id,
            {
              kind: "browser-image-response",
              protocolVersion: productionUtilityProtocolVersion,
              id: request.id,
              ok: false,
              problem,
            },
            requestAutomation,
          );
          return;
        }
        this.completeBrowserImageRequest(
          child,
          request.id,
          {
            kind: "browser-image-response",
            protocolVersion: productionUtilityProtocolVersion,
            id: request.id,
            ok: true,
            value: sanitized,
          },
          requestAutomation,
        );
      },
      (error: unknown) => {
        this.completeBrowserImageRequest(
          child,
          request.id,
          {
            kind: "browser-image-response",
            protocolVersion: productionUtilityProtocolVersion,
            id: request.id,
            ok: false,
            problem: asBrowserImageProblem(error),
          },
          requestAutomation,
        );
      },
    );
  }

  private completeBrowserImageRequest(
    child: UtilityProcess,
    id: string,
    response: ProductionUtilityBrowserImageResponse,
    automation: JimengBrowserAutomation | null,
  ): void {
    const candidates = response.ok
      ? browserImageCandidates(response.value)
      : [];
    if (
      this.child !== child ||
      this.pendingBrowserImageRequests.get(id)?.child !== child
    ) {
      this.releaseUntrackedBrowserImageCandidates(
        response.ok ? response.value : null,
        automation,
      );
      return;
    }
    this.pendingBrowserImageRequests.delete(id);
    for (const candidate of candidates) {
      const timeout = setTimeout(() => {
        this.releaseBrowserImageCandidate(child, candidate.stagingToken);
      }, stagedBrowserImageCandidateTtlMs);
      timeout.unref?.();
      this.stagedBrowserImageCandidates.set(candidate.stagingToken, {
        child,
        automation: automation!,
        timeout,
      });
    }
    try {
      child.postMessage(response);
    } catch {
      for (const candidate of candidates) {
        this.releaseBrowserImageCandidate(child, candidate.stagingToken);
      }
    }
  }

  private cancelBrowserImageRequests(
    child: UtilityProcess | null,
    exceptId?: string,
  ): void {
    if (child === null) {
      return;
    }
    for (const [id, pending] of this.pendingBrowserImageRequests) {
      if (pending.child === child && id !== exceptId) {
        this.cancelBrowserImageRequest(child, id);
      }
    }
  }

  private cancelBrowserImageRequest(child: UtilityProcess, id: string): void {
    const pending = this.pendingBrowserImageRequests.get(id);
    if (pending?.child !== child) {
      return;
    }
    this.pendingBrowserImageRequests.delete(id);
    pending.controller.abort();
  }

  private releaseBrowserImageCandidate(
    child: UtilityProcess,
    stagingToken: string,
  ): void {
    const lease = this.stagedBrowserImageCandidates.get(stagingToken);
    if (lease?.child !== child) {
      return;
    }
    this.stagedBrowserImageCandidates.delete(stagingToken);
    clearTimeout(lease.timeout);
    void Promise.resolve(
      lease.automation.releaseStagedCandidate(stagingToken),
    ).catch(() => undefined);
  }

  private releaseUntrackedBrowserImageCandidates(
    value: unknown,
    requestAutomation: JimengBrowserAutomation | null = this
      .browserImageAutomation,
  ): void {
    const automation = requestAutomation;
    if (automation === null) {
      return;
    }
    for (const candidate of browserImageCandidates(value)) {
      if (!this.stagedBrowserImageCandidates.has(candidate.stagingToken)) {
        void Promise.resolve(
          automation.releaseStagedCandidate(candidate.stagingToken),
        ).catch(() => undefined);
      }
    }
  }

  private releaseBrowserImageCandidates(child: UtilityProcess): void {
    for (const [token, lease] of this.stagedBrowserImageCandidates) {
      if (lease.child === child) {
        this.releaseBrowserImageCandidate(child, token);
      }
    }
  }

  private async getBrowserImageAutomation(
    child: UtilityProcess,
  ): Promise<JimengBrowserAutomation> {
    const closing = this.browserImageAutomationClosing;
    if (closing !== null) {
      await closing;
      if (this.child !== child) {
        throw new BrowserImageGeneratorProblem("browser.aborted", true);
      }
    }
    if (
      this.browserImageAutomationOwner !== null &&
      this.browserImageAutomationOwner !== child
    ) {
      throw new BrowserImageGeneratorProblem(
        "browser.operation_in_progress",
        true,
      );
    }
    this.browserImageAutomationOwner = child;
    if (this.browserImageAutomation !== null) {
      return this.browserImageAutomation;
    }
    if (this.browserImageAutomationFactory === undefined) {
      throw new BrowserImageGeneratorProblem(
        "browser.chrome_unavailable",
        true,
      );
    }
    if (this.browserImageAutomationStarting === null) {
      this.browserImageAutomationStarting = Promise.resolve()
        .then(() => this.browserImageAutomationFactory!())
        .then((automation) => {
          if (automation.adapterVersion !== "jimeng-browser/v1") {
            throw new BrowserImageGeneratorProblem(
              "browser.chrome_unavailable",
              false,
            );
          }
          return automation;
        });
    }
    const starting = this.browserImageAutomationStarting;
    try {
      const automation = await starting;
      if (this.browserImageAutomationOwner !== child || this.child !== child) {
        await automation.close().catch(() => undefined);
        throw new BrowserImageGeneratorProblem("browser.aborted", true);
      }
      this.browserImageAutomation = automation;
      return automation;
    } catch (error) {
      if (error instanceof BrowserImageGeneratorProblem) {
        throw error;
      }
      throw new BrowserImageGeneratorProblem(
        "browser.chrome_unavailable",
        true,
        { cause: error },
      );
    } finally {
      if (this.browserImageAutomationStarting === starting) {
        this.browserImageAutomationStarting = null;
      }
    }
  }

  private async closeBrowserImageAutomation(
    child: UtilityProcess,
    exceptRequestId?: string,
  ): Promise<void> {
    if (this.browserImageAutomationOwner !== child) {
      await this.browserImageAutomationClosing?.catch(() => undefined);
      return;
    }
    this.cancelBrowserImageRequests(child, exceptRequestId);
    this.releaseBrowserImageCandidates(child);
    const automation = this.browserImageAutomation;
    const starting = this.browserImageAutomationStarting;
    this.browserImageAutomation = null;
    this.browserImageAutomationStarting = null;
    this.browserImageAutomationOwner = null;
    const operation = (async () => {
      const instances = new Set<JimengBrowserAutomation>();
      if (automation !== null) {
        instances.add(automation);
      }
      if (starting !== null) {
        const startingAutomation = await starting.catch(() => null);
        if (startingAutomation !== null) {
          instances.add(startingAutomation);
        }
      }
      await Promise.allSettled(
        [...instances].map((instance) => instance.close()),
      );
    })();
    const tracked = operation.finally(() => {
      if (this.browserImageAutomationClosing === tracked) {
        this.browserImageAutomationClosing = null;
      }
    });
    this.browserImageAutomationClosing = tracked;
    await tracked;
  }

  private beginProjectAuthorization(
    child: UtilityProcess,
  ): PendingProjectAuthorization {
    this.completeProjectAuthorization(
      this.pendingProjectAuthorization?.child ?? null,
      false,
    );
    let resolve!: (authorized: boolean) => void;
    const promise = new Promise<boolean>((settle) => {
      resolve = settle;
    });
    const pending = { child, promise, resolve };
    this.pendingProjectAuthorization = pending;
    return pending;
  }

  private completeProjectAuthorization(
    child: UtilityProcess | null,
    authorized: boolean,
  ): void {
    const pending = this.pendingProjectAuthorization;
    if (child === null || pending?.child !== child) {
      return;
    }
    this.pendingProjectAuthorization = null;
    pending.resolve(authorized);
  }

  private waitForProjectAuthorization(child: UtilityProcess): Promise<boolean> {
    const pending = this.pendingProjectAuthorization;
    if (pending?.child === child) {
      return pending.promise;
    }
    return Promise.resolve(
      this.child === child &&
        this.recoveryProjectIdentity?.schemaVersion ===
          supportedProjectSchemaVersion,
    );
  }

  private resetEventReplayForReadOnlyCompatibility(): void {
    for (const subscription of this.subscriptions.values()) {
      subscription.lastCursor = undefined;
      subscription.buffer.discardBufferedValues();
    }
  }

  private scheduleRestart(): void {
    if (this.restartScheduled) {
      return;
    }
    this.restartScheduled = true;
    const inFlight = this.starting;
    const restartDelayMs =
      initialRestartDelayMs * 2 ** Math.max(0, this.consecutiveRestarts - 1);
    this.restartNotBefore = Math.max(
      this.restartNotBefore,
      Date.now() + restartDelayMs,
    );
    void (inFlight ?? Promise.resolve())
      .catch(() => undefined)
      .then(async () => {
        this.restartScheduled = false;
        if (
          this.stopping ||
          this.child !== null ||
          this.terminalProblem !== null
        ) {
          return;
        }
        try {
          await this.ensureProcess();
        } catch (error) {
          if (
            !this.stopping &&
            !this.restartScheduled &&
            this.terminalProblem === null
          ) {
            this.setTerminalProblem(
              asProductionProblem(
                error,
                this.recoveryProjectIdentity === null
                  ? "engine.process_unavailable"
                  : "engine.recovery_failed",
                "The Production Engine could not restart.",
              ),
            );
          }
        }
      });
  }

  private subscribe(subscription: EventSubscription): void {
    const child = this.child;
    if (
      child === null ||
      !this.ready ||
      subscription.child === child ||
      !this.subscriptions.has(subscription.id)
    ) {
      return;
    }
    child.postMessage({
      kind: "subscribe",
      protocolVersion: productionUtilityProtocolVersion,
      subscriptionId: subscription.id,
      scope: {
        ...subscription.scope,
        ...(subscription.lastCursor === undefined
          ? {}
          : { afterCursor: subscription.lastCursor }),
      },
    });
    subscription.child = child;
  }

  private unsubscribe(subscription: EventSubscription): void {
    const child = subscription.child;
    subscription.child = null;
    if (child === null || this.child !== child) {
      return;
    }
    try {
      child.postMessage({
        kind: "unsubscribe",
        protocolVersion: productionUtilityProtocolVersion,
        subscriptionId: subscription.id,
      });
    } catch {
      // Process exit already provides the subscription lifecycle boundary.
    }
  }

  private setTerminalProblem(problem: ProductionProblem): void {
    const changed = this.terminalProblem?.code !== problem.code;
    this.terminalProblem = problem;
    this.failSubscriptions(problem);
    if (changed) {
      for (const listener of this.problemListeners) {
        listener(problem);
      }
    }
  }

  private rejectPending(problem: ProductionProblem): void {
    for (const pending of this.pending.values()) {
      if (pending.timeout !== null) {
        clearTimeout(pending.timeout);
      }
      pending.reject(problem);
    }
    this.pending.clear();
  }

  private failSubscriptions(problem: ProductionProblem): void {
    for (const subscription of this.subscriptions.values()) {
      subscription.child = null;
      subscription.buffer.fail(problem);
    }
    this.subscriptions.clear();
  }
}

async function assertCurrentProjectIdentity(
  expected: ProjectRuntimeIdentity,
): Promise<void> {
  try {
    const metadata = await lstat(expected.packagePath, { bigint: true });
    if (
      metadata.isSymbolicLink() ||
      !metadata.isDirectory() ||
      metadata.dev.toString() !== expected.device ||
      metadata.ino.toString() !== expected.inode
    ) {
      throw new Error("Project root identity changed.");
    }
  } catch (error) {
    throw new ProductionProblem(
      "engine.recovery_failed",
      "The open Project package was replaced before recovery.",
      { cause: error },
    );
  }
}

function isProjectRuntimeIdentity(
  value: unknown,
): value is ProjectRuntimeIdentity {
  return (
    typeof value === "object" &&
    value !== null &&
    "schemaVersion" in value &&
    typeof value.schemaVersion === "number" &&
    Number.isSafeInteger(value.schemaVersion) &&
    value.schemaVersion >= 1 &&
    "projectId" in value &&
    isProjectId(value.projectId) &&
    "packagePath" in value &&
    typeof value.packagePath === "string" &&
    value.packagePath.length <= 4_096 &&
    isAbsolute(value.packagePath) &&
    "device" in value &&
    typeof value.device === "string" &&
    /^\d{1,40}$/u.test(value.device) &&
    "inode" in value &&
    typeof value.inode === "string" &&
    /^\d{1,40}$/u.test(value.inode)
  );
}

function sameProjectRuntimeIdentity(
  expected: ProjectRuntimeIdentity,
  actual: ProjectRuntimeIdentity,
): boolean {
  return (
    actual.schemaVersion === expected.schemaVersion &&
    actual.projectId === expected.projectId &&
    actual.packagePath === expected.packagePath &&
    actual.device === expected.device &&
    actual.inode === expected.inode
  );
}

function readOnlyProjectProblem(): ProductionProblem {
  return new ProductionProblem(
    "project.read_only",
    "The Project was created by a newer application version and is read-only.",
    { retryable: false },
  );
}

class EventBuffer<T> implements AsyncIterableIterator<T> {
  private readonly values: T[] = [];
  private readonly waiters: Array<{
    resolve(result: IteratorResult<T>): void;
    reject(error: unknown): void;
  }> = [];
  private ended = false;
  private failure: unknown = null;

  [Symbol.asyncIterator](): AsyncIterableIterator<T> {
    return this;
  }

  next(): Promise<IteratorResult<T>> {
    const value = this.values.shift();
    if (value !== undefined) {
      return Promise.resolve({ done: false, value });
    }
    if (this.failure !== null) {
      return Promise.reject(this.failure);
    }
    if (this.ended) {
      return Promise.resolve({ done: true, value: undefined });
    }
    return new Promise((resolve, reject) => {
      this.waiters.push({ resolve, reject });
    });
  }

  return(): Promise<IteratorResult<T>> {
    this.end();
    return Promise.resolve({ done: true, value: undefined });
  }

  push(value: T): void {
    if (this.ended || this.failure !== null) {
      return;
    }
    const waiter = this.waiters.shift();
    if (waiter === undefined) {
      this.values.push(value);
    } else {
      waiter.resolve({ done: false, value });
    }
  }

  discardBufferedValues(): void {
    this.values.splice(0);
  }

  end(): void {
    if (this.ended || this.failure !== null) {
      return;
    }
    this.ended = true;
    for (const waiter of this.waiters.splice(0)) {
      waiter.resolve({ done: true, value: undefined });
    }
  }

  fail(error: unknown): void {
    if (this.ended || this.failure !== null) {
      return;
    }
    this.failure = error;
    for (const waiter of this.waiters.splice(0)) {
      waiter.reject(error);
    }
  }
}

function isReadyMessage(value: unknown): value is ProductionUtilityMessage {
  return (
    typeof value === "object" &&
    value !== null &&
    "kind" in value &&
    value.kind === "ready" &&
    "protocolVersion" in value &&
    value.protocolVersion === productionUtilityProtocolVersion
  );
}

function isResponseMessage(value: unknown): value is ProductionUtilityResponse {
  return (
    typeof value === "object" &&
    value !== null &&
    "kind" in value &&
    value.kind === "response" &&
    "protocolVersion" in value &&
    value.protocolVersion === productionUtilityProtocolVersion &&
    "id" in value &&
    typeof value.id === "string" &&
    "ok" in value &&
    typeof value.ok === "boolean" &&
    (value.ok ||
      ("problem" in value &&
        typeof value.problem === "object" &&
        value.problem !== null &&
        "code" in value.problem &&
        typeof value.problem.code === "string" &&
        "message" in value.problem &&
        typeof value.problem.message === "string" &&
        "retryable" in value.problem &&
        typeof value.problem.retryable === "boolean"))
  );
}

function isEventMessage(
  value: unknown,
): value is ProductionUtilityEventMessage {
  return (
    typeof value === "object" &&
    value !== null &&
    "kind" in value &&
    value.kind === "event" &&
    "protocolVersion" in value &&
    value.protocolVersion === productionUtilityProtocolVersion &&
    "subscriptionId" in value &&
    typeof value.subscriptionId === "string" &&
    "event" in value &&
    typeof value.event === "object" &&
    value.event !== null &&
    "cursor" in value.event &&
    typeof value.event.cursor === "number"
  );
}

function isSubscriptionEndedMessage(
  value: unknown,
): value is ProductionUtilitySubscriptionEnded {
  return (
    typeof value === "object" &&
    value !== null &&
    "kind" in value &&
    value.kind === "subscription-ended" &&
    "protocolVersion" in value &&
    value.protocolVersion === productionUtilityProtocolVersion &&
    "subscriptionId" in value &&
    typeof value.subscriptionId === "string" &&
    "ok" in value &&
    typeof value.ok === "boolean"
  );
}

function isBatchAgentRequest(
  value: unknown,
): value is ProductionUtilityBatchAgentRequest {
  if (
    typeof value !== "object" ||
    value === null ||
    !("kind" in value) ||
    value.kind !== "batch-agent-request" ||
    !("protocolVersion" in value) ||
    value.protocolVersion !== productionUtilityProtocolVersion ||
    !("id" in value) ||
    typeof value.id !== "string" ||
    !("operation" in value) ||
    (value.operation !== "resolve" && value.operation !== "run") ||
    !("payload" in value) ||
    typeof value.payload !== "object" ||
    value.payload === null
  ) {
    return false;
  }
  const payload = value.payload;
  if (
    !("profileId" in payload) ||
    typeof payload.profileId !== "string" ||
    !("projectPath" in payload) ||
    typeof payload.projectPath !== "string" ||
    !("expectedProjectIdentity" in payload) ||
    !isProjectRuntimeIdentity(payload.expectedProjectIdentity) ||
    payload.expectedProjectIdentity.packagePath !== payload.projectPath
  ) {
    return false;
  }
  return (
    value.operation === "resolve" ||
    ("runId" in payload &&
      typeof payload.runId === "string" &&
      "expectedOutputSchemaSha256" in payload &&
      typeof payload.expectedOutputSchemaSha256 === "string" &&
      /^[a-f0-9]{64}$/u.test(payload.expectedOutputSchemaSha256) &&
      "source" in payload &&
      typeof payload.source === "object" &&
      payload.source !== null &&
      "sourceText" in payload &&
      typeof payload.sourceText === "string" &&
      payload.sourceText.length <= 2_000_000 &&
      "structure" in payload &&
      typeof payload.structure === "object" &&
      payload.structure !== null &&
      (!("taskContext" in payload) ||
        isBatchAgentTaskContext(
          payload.taskContext,
          payload.source,
          payload.sourceText,
        )))
  );
}

function isBatchAgentCancel(value: unknown): value is {
  kind: "batch-agent-cancel";
  protocolVersion: typeof productionUtilityProtocolVersion;
  id: string;
} {
  return (
    typeof value === "object" &&
    value !== null &&
    "kind" in value &&
    value.kind === "batch-agent-cancel" &&
    "protocolVersion" in value &&
    value.protocolVersion === productionUtilityProtocolVersion &&
    "id" in value &&
    typeof value.id === "string"
  );
}

function isDeliverySecretScanRequest(
  value: unknown,
): value is ProductionUtilityDeliverySecretScanRequest {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, ["kind", "protocolVersion", "id", "files"]) ||
    value.kind !== "delivery-secret-scan-request" ||
    value.protocolVersion !== productionUtilityProtocolVersion ||
    !isTransportIdentifier(value.id)
  ) {
    return false;
  }
  try {
    assertValidDeliverySecretScanFiles(value.files);
    return true;
  } catch {
    return false;
  }
}

function isDeliverySecretScanCancel(value: unknown): value is {
  kind: "delivery-secret-scan-cancel";
  protocolVersion: typeof productionUtilityProtocolVersion;
  id: string;
} {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["kind", "protocolVersion", "id"]) &&
    value.kind === "delivery-secret-scan-cancel" &&
    value.protocolVersion === productionUtilityProtocolVersion &&
    isTransportIdentifier(value.id)
  );
}

function isNarrationAdapterRequest(
  value: unknown,
): value is ProductionUtilityNarrationAdapterRequest {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, [
      "kind",
      "protocolVersion",
      "id",
      "operation",
      "payload",
    ]) ||
    value.kind !== "narration-adapter-request" ||
    value.protocolVersion !== productionUtilityProtocolVersion ||
    !isTransportIdentifier(value.id) ||
    (value.operation !== "list_voices" &&
      value.operation !== "preview" &&
      value.operation !== "submit" &&
      value.operation !== "query" &&
      value.operation !== "download")
  ) {
    return false;
  }
  if (value.operation === "list_voices") {
    return isRecord(value.payload) && hasExactKeys(value.payload, []);
  }
  if (value.operation === "preview" || value.operation === "submit") {
    return asNarrationSynthesisRequest(value.payload) !== null;
  }
  if (!isRecord(value.payload)) {
    return false;
  }
  const key = value.operation === "query" ? "taskId" : "fileId";
  if (
    !hasExactKeys(value.payload, [key]) ||
    typeof value.payload[key] !== "string"
  ) {
    return false;
  }
  try {
    assertNarrationTaskIdentifier(value.payload[key]);
    return true;
  } catch {
    return false;
  }
}

function isBrowserImageRequest(
  value: unknown,
): value is ProductionUtilityBrowserImageRequest {
  if (
    !isRecord(value) ||
    value.kind !== "browser-image-request" ||
    value.protocolVersion !== productionUtilityProtocolVersion ||
    !isTransportIdentifier(value.id) ||
    typeof value.operation !== "string"
  ) {
    return false;
  }
  if (
    value.operation === "open" ||
    value.operation === "acknowledgeHumanTakeover" ||
    value.operation === "close"
  ) {
    return hasExactKeys(value, ["kind", "protocolVersion", "id", "operation"]);
  }
  if (
    value.operation !== "generate" ||
    !hasExactKeys(value, [
      "kind",
      "protocolVersion",
      "id",
      "operation",
      "payload",
    ]) ||
    !isRecord(value.payload) ||
    (!hasExactKeys(value.payload, ["request"]) &&
      !hasExactKeys(value.payload, ["request", "checkpoint"])) ||
    !isBrowserImageGenerationRequest(value.payload.request) ||
    (value.payload.checkpoint !== undefined &&
      !isBrowserCheckpoint(value.payload.checkpoint, value.payload.request))
  ) {
    return false;
  }
  return true;
}

function isBrowserImageGenerationRequest(
  value: unknown,
): value is BrowserImageGenerationRequest {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, [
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
    !isBrowserImageProjectIdentity(value.projectIdentity) ||
    typeof value.shotId !== "string" ||
    !/^shot_[A-Za-z0-9_.-]{1,154}$/u.test(value.shotId) ||
    typeof value.generationInputSha256 !== "string" ||
    !/^[a-f0-9]{64}$/u.test(value.generationInputSha256) ||
    (value.model !== "jimeng-4.0" &&
      value.model !== "jimeng-4.1" &&
      value.model !== "jimeng-4.5" &&
      value.model !== "jimeng-4.6" &&
      value.model !== "jimeng-5.0-lite") ||
    value.quality !== "2k" ||
    (value.sourceRatio !== "9:16" &&
      value.sourceRatio !== "16:9" &&
      value.sourceRatio !== "21:9" &&
      value.sourceRatio !== "3:4" &&
      value.sourceRatio !== "4:3") ||
    typeof value.prompt !== "string" ||
    value.prompt.length < 1 ||
    value.prompt.length > 8_192 ||
    value.negativePrompt !== "" ||
    value.requestedCandidates !== 4 ||
    !Array.isArray(value.referenceArtifacts) ||
    value.referenceArtifacts.length > maximumBrowserImageReferences ||
    value.referenceArtifacts.some(
      (artifact) => !isBrowserImageReferenceArtifact(artifact),
    )
  ) {
    return false;
  }
  const artifacts = value.referenceArtifacts as BrowserImageReferenceArtifact[];
  return (
    new Set(artifacts.map(({ artifactId }) => artifactId)).size ===
      artifacts.length &&
    new Set(artifacts.map(({ relativePath }) => relativePath)).size ===
      artifacts.length
  );
}

function isBrowserImageProjectIdentity(
  value: unknown,
): value is BrowserImageProjectIdentity {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["projectId", "device", "inode"]) &&
    typeof value.projectId === "string" &&
    /^project_[A-Za-z0-9_-]{1,153}$/u.test(value.projectId) &&
    typeof value.device === "string" &&
    /^\d{1,40}$/u.test(value.device) &&
    typeof value.inode === "string" &&
    /^\d{1,40}$/u.test(value.inode)
  );
}

function isBrowserImageReferenceArtifact(
  value: unknown,
): value is BrowserImageReferenceArtifact {
  return (
    isRecord(value) &&
    hasExactKeys(value, [
      "artifactId",
      "relativePath",
      "sha256",
      "bytes",
      "mediaType",
    ]) &&
    isTransportIdentifier(value.artifactId) &&
    typeof value.relativePath === "string" &&
    value.relativePath.length > 0 &&
    value.relativePath.length <= 1_024 &&
    typeof value.sha256 === "string" &&
    /^[a-f0-9]{64}$/u.test(value.sha256) &&
    typeof value.bytes === "number" &&
    Number.isSafeInteger(value.bytes) &&
    value.bytes > 0 &&
    value.bytes <= maximumLocalReferenceBytes &&
    (value.mediaType === "image/png" ||
      value.mediaType === "image/jpeg" ||
      value.mediaType === "image/webp")
  );
}

function isBrowserImageCancel(value: unknown): value is {
  kind: "browser-image-cancel";
  protocolVersion: typeof productionUtilityProtocolVersion;
  id: string;
} {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["kind", "protocolVersion", "id"]) &&
    value.kind === "browser-image-cancel" &&
    value.protocolVersion === productionUtilityProtocolVersion &&
    isTransportIdentifier(value.id)
  );
}

function isBrowserImageStagedCandidateRelease(value: unknown): value is {
  kind: "browser-image-staged-candidate-release";
  protocolVersion: typeof productionUtilityProtocolVersion;
  stagingToken: string;
} {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["kind", "protocolVersion", "stagingToken"]) &&
    value.kind === "browser-image-staged-candidate-release" &&
    value.protocolVersion === productionUtilityProtocolVersion &&
    typeof value.stagingToken === "string" &&
    /^image_stage_[A-Za-z0-9_-]{1,192}$/u.test(value.stagingToken)
  );
}

function isNarrationAdapterCancel(value: unknown): value is {
  kind: "narration-adapter-cancel";
  protocolVersion: typeof productionUtilityProtocolVersion;
  id: string;
} {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["kind", "protocolVersion", "id"]) &&
    value.kind === "narration-adapter-cancel" &&
    value.protocolVersion === productionUtilityProtocolVersion &&
    isTransportIdentifier(value.id)
  );
}

function asNarrationSynthesisRequest(
  value: unknown,
): NarrationSynthesisRequest | null {
  const baseKeys = [
    "text",
    "model",
    "voiceId",
    "language",
    "charactersPerMinute",
    "pausesSeconds",
    "audio",
  ];
  if (
    !isRecord(value) ||
    (!hasExactKeys(value, baseKeys) &&
      !hasExactKeys(value, [...baseKeys, "pronunciationDictionary"])) ||
    typeof value.text !== "string" ||
    typeof value.model !== "string" ||
    typeof value.voiceId !== "string" ||
    value.language !== "zh-CN" ||
    typeof value.charactersPerMinute !== "number" ||
    !isRecord(value.pausesSeconds) ||
    !hasExactKeys(value.pausesSeconds, [
      "intraSentence",
      "interSentence",
      "paragraph",
    ]) ||
    typeof value.pausesSeconds.intraSentence !== "number" ||
    typeof value.pausesSeconds.interSentence !== "number" ||
    typeof value.pausesSeconds.paragraph !== "number" ||
    !isRecord(value.audio) ||
    !hasExactKeys(value.audio, [
      "format",
      "sampleRateHz",
      "bitrateBitsPerSecond",
      "channels",
    ]) ||
    (value.audio.format !== "mp3" &&
      value.audio.format !== "wav" &&
      value.audio.format !== "flac") ||
    typeof value.audio.sampleRateHz !== "number" ||
    typeof value.audio.bitrateBitsPerSecond !== "number" ||
    (value.audio.channels !== 1 && value.audio.channels !== 2)
  ) {
    return null;
  }
  const pronunciationDictionary =
    value.pronunciationDictionary === undefined
      ? undefined
      : asPronunciationDictionary(value.pronunciationDictionary);
  if (pronunciationDictionary === null) {
    return null;
  }
  const request: NarrationSynthesisRequest = {
    text: value.text,
    model: value.model,
    voiceId: value.voiceId,
    language: value.language,
    charactersPerMinute: value.charactersPerMinute,
    pausesSeconds: {
      intraSentence: value.pausesSeconds.intraSentence,
      interSentence: value.pausesSeconds.interSentence,
      paragraph: value.pausesSeconds.paragraph,
    },
    ...(pronunciationDictionary === undefined
      ? {}
      : { pronunciationDictionary }),
    audio: {
      format: value.audio.format,
      sampleRateHz: value.audio.sampleRateHz,
      bitrateBitsPerSecond: value.audio.bitrateBitsPerSecond,
      channels: value.audio.channels,
    },
  };
  try {
    assertNarrationRequest(request);
    return request;
  } catch {
    return null;
  }
}

function asPronunciationDictionary(
  value: unknown,
): Array<{ term: string; pronunciation: string }> | null {
  if (!Array.isArray(value)) {
    return null;
  }
  const entries: Array<{ term: string; pronunciation: string }> = [];
  for (const entry of value) {
    if (
      !isRecord(entry) ||
      !hasExactKeys(entry, ["term", "pronunciation"]) ||
      typeof entry.term !== "string" ||
      typeof entry.pronunciation !== "string"
    ) {
      return null;
    }
    entries.push({ term: entry.term, pronunciation: entry.pronunciation });
  }
  return entries;
}

function invokeNarrationAdapter(
  adapter: NarrationAdapter,
  request: ProductionUtilityNarrationAdapterRequest,
  signal: AbortSignal,
): Promise<unknown> {
  if (request.operation === "list_voices") {
    return isNarrationVoiceCatalogAdapter(adapter)
      ? adapter.listVoices({ signal })
      : Promise.reject(
          new NarrationAdapterProblem("narration.provider_unavailable", true),
        );
  }
  if (request.operation === "preview") {
    return adapter.preview(request.payload, { signal });
  }
  if (request.operation === "submit") {
    return adapter.submit(request.payload, { signal });
  }
  if (request.operation === "query") {
    return adapter.query(request.payload.taskId, { signal });
  }
  if ("fileId" in request.payload) {
    if (isStagingNarrationAdapter(adapter)) {
      return adapter.downloadStaged(request.payload.fileId, { signal });
    }
    return adapter.download(request.payload.fileId, { signal });
  }
  return Promise.reject(
    new NarrationAdapterProblem("narration.request_invalid", false),
  );
}

function sanitizeNarrationAdapterValue(
  request: ProductionUtilityNarrationAdapterRequest,
  value: unknown,
): unknown {
  if (request.operation === "list_voices") {
    return validateNarrationVoiceCatalog(value);
  }
  if (request.operation === "preview" || request.operation === "download") {
    if (
      request.operation === "download" &&
      isRecord(value) &&
      "audioFile" in value
    ) {
      return validateNarrationStagedArtifact(value);
    }
    const artifact = validateNarrationArtifact(value, {
      requireSentenceTimings: request.operation === "download",
    });
    return {
      ...artifact,
      audioBytes: Uint8Array.from(artifact.audioBytes),
      sentenceTimings: artifact.sentenceTimings.map((timing) => ({
        ...timing,
      })),
    };
  }
  if (request.operation === "submit") {
    if (!isRecord(value) || typeof value.taskId !== "string") {
      throw new Error("Invalid narration submission.");
    }
    assertNarrationTaskIdentifier(value.taskId);
    return { taskId: value.taskId };
  }
  const expectedTaskId =
    "taskId" in request.payload ? request.payload.taskId : null;
  if (
    !isRecord(value) ||
    value.taskId !== expectedTaskId ||
    typeof value.taskId !== "string" ||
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
      fileId: value.fileId,
    };
  }
  if (
    (value.status === "failed" || value.status === "expired") &&
    typeof value.retryable === "boolean"
  ) {
    return {
      taskId: value.taskId,
      status: value.status,
      retryable: value.retryable,
    };
  }
  throw new Error("Invalid narration task status.");
}

function narrationStagedArtifactToken(value: unknown): string | null {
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

async function invokeBrowserImageAutomation(
  automation: JimengBrowserAutomation,
  request: ProductionUtilityBrowserImageRequest,
  projectIdentity: ProjectRuntimeIdentity,
  signal: AbortSignal,
): Promise<unknown> {
  signal.throwIfAborted();
  if (request.operation === "open") {
    return automation.open(signal);
  }
  if (request.operation === "acknowledgeHumanTakeover") {
    return automation.acknowledgeHumanTakeover(signal);
  }
  if (request.operation === "close") {
    return null;
  }
  if (!("payload" in request)) {
    throw new BrowserImageGeneratorProblem("browser.request_invalid", false);
  }
  if (
    !samePortableProjectIdentity(
      request.payload.request.projectIdentity,
      projectIdentity,
    )
  ) {
    throw new BrowserImageGeneratorProblem("browser.reference_invalid", false);
  }
  const stagedReferences: StagedBrowserImageReference[] = [];
  try {
    for (const reference of request.payload.request.referenceArtifacts) {
      signal.throwIfAborted();
      stagedReferences.push(
        await stageBrowserImageReference(
          automation,
          projectIdentity,
          reference,
          signal,
        ),
      );
    }
    signal.throwIfAborted();
    const portable = request.payload.request;
    const automationRequest: JimengBrowserAutomationGenerationRequest = {
      shotId: portable.shotId,
      generationInputSha256: portable.generationInputSha256,
      model: portable.model,
      quality: portable.quality,
      sourceRatio: portable.sourceRatio,
      prompt: portable.prompt,
      negativePrompt: portable.negativePrompt,
      requestedCandidates: portable.requestedCandidates,
      referenceUploads: stagedReferences.map(({ capability }) => ({
        adapterVersion: capability.adapterVersion,
        token: capability.token,
      })),
    };
    return await automation.generate(
      automationRequest,
      request.payload.checkpoint,
      signal,
    );
  } finally {
    await Promise.allSettled(
      stagedReferences.map((staged) =>
        releaseStagedBrowserImageReference(automation, staged),
      ),
    );
  }
}

async function stageBrowserImageReference(
  automation: JimengBrowserAutomation,
  projectIdentity: ProjectRuntimeIdentity,
  referenceArtifact: BrowserImageReferenceArtifact,
  signal: AbortSignal,
): Promise<StagedBrowserImageReference> {
  signal.throwIfAborted();
  const sourcePath = resolveProjectReferencePath(
    projectIdentity.packagePath,
    referenceArtifact,
  );
  const rootBefore = await lstat(projectIdentity.packagePath, { bigint: true });
  if (
    rootBefore.isSymbolicLink() ||
    !rootBefore.isDirectory() ||
    rootBefore.dev.toString() !== projectIdentity.device ||
    rootBefore.ino.toString() !== projectIdentity.inode
  ) {
    throw browserReferenceProblem();
  }
  const canonicalRoot = await realpath(projectIdentity.packagePath);
  const directorySnapshots = await inspectReferenceDirectories(
    projectIdentity.packagePath,
    referenceArtifact.relativePath,
  );
  const canonicalSource = await realpath(sourcePath);
  if (!isContainedPath(canonicalRoot, canonicalSource)) {
    throw browserReferenceProblem();
  }
  const candidate = await readLocalReferenceCandidate(sourcePath).catch(
    (error: unknown) => {
      throw browserReferenceProblem(error);
    },
  );
  signal.throwIfAborted();
  await revalidateReferenceDirectories(directorySnapshots);
  const rootAfter = await lstat(projectIdentity.packagePath, { bigint: true });
  if (
    rootAfter.isSymbolicLink() ||
    !rootAfter.isDirectory() ||
    rootAfter.dev !== rootBefore.dev ||
    rootAfter.ino !== rootBefore.ino ||
    rootAfter.ctimeNs !== rootBefore.ctimeNs ||
    candidate.sha256 !== referenceArtifact.sha256 ||
    candidate.bytes.byteLength !== referenceArtifact.bytes ||
    candidate.mediaType !== referenceArtifact.mediaType
  ) {
    throw browserReferenceProblem();
  }

  const uploadId = `reference_upload_${randomUUID()}` as const;
  try {
    signal.throwIfAborted();
    const capability = await automation.authorizeReferenceUpload(
      {
        uploadId,
        expectedSha256: candidate.sha256,
        byteLength: candidate.bytes.byteLength,
        mediaType: candidate.mediaType,
        bytes: candidate.bytes,
      },
      signal,
    );
    if (
      capability.adapterVersion !== "jimeng-browser/v1" ||
      !/^reference_cap_[A-Za-z0-9_-]{1,192}$/u.test(capability.token)
    ) {
      throw browserReferenceProblem();
    }
    return {
      capability: {
        adapterVersion: capability.adapterVersion,
        token: capability.token,
      },
    };
  } catch (error) {
    if (error instanceof BrowserImageGeneratorProblem) {
      throw error;
    }
    throw browserReferenceProblem(error);
  } finally {
    candidate.bytes.fill(0);
  }
}

async function releaseStagedBrowserImageReference(
  automation: JimengBrowserAutomation,
  staged: StagedBrowserImageReference,
): Promise<void> {
  await Promise.resolve(
    automation.releaseReferenceUpload(staged.capability.token),
  ).catch(() => undefined);
}

type ReferenceDirectorySnapshot = {
  path: string;
  device: bigint;
  inode: bigint;
  changedAtNanoseconds: bigint;
};

async function inspectReferenceDirectories(
  packagePath: string,
  relativePath: string,
): Promise<ReferenceDirectorySnapshot[]> {
  const snapshots: ReferenceDirectorySnapshot[] = [];
  let current = packagePath;
  for (const segment of relativePath.split("/").slice(0, -1)) {
    current = join(current, segment);
    const metadata = await lstat(current, { bigint: true });
    if (metadata.isSymbolicLink() || !metadata.isDirectory()) {
      throw browserReferenceProblem();
    }
    snapshots.push({
      path: current,
      device: metadata.dev,
      inode: metadata.ino,
      changedAtNanoseconds: metadata.ctimeNs,
    });
  }
  return snapshots;
}

async function revalidateReferenceDirectories(
  snapshots: readonly ReferenceDirectorySnapshot[],
): Promise<void> {
  for (const snapshot of snapshots) {
    const metadata = await lstat(snapshot.path, { bigint: true });
    if (
      metadata.isSymbolicLink() ||
      !metadata.isDirectory() ||
      metadata.dev !== snapshot.device ||
      metadata.ino !== snapshot.inode ||
      metadata.ctimeNs !== snapshot.changedAtNanoseconds
    ) {
      throw browserReferenceProblem();
    }
  }
}

function resolveProjectReferencePath(
  packagePath: string,
  artifact: BrowserImageReferenceArtifact,
): string {
  const segments = artifact.relativePath.split("/");
  if (
    !isAllowedBrowserImageReferencePath(
      artifact.relativePath,
      artifact.sha256,
      artifact.mediaType,
    )
  ) {
    throw browserReferenceProblem();
  }
  const root = resolve(packagePath);
  const path = resolve(root, ...segments);
  if (!isContainedPath(root, path)) {
    throw browserReferenceProblem();
  }
  return path;
}

function isContainedPath(root: string, candidate: string): boolean {
  const child = relative(root, candidate);
  return (
    child.length > 0 &&
    child !== ".." &&
    !child.startsWith(`..${sep}`) &&
    !isAbsolute(child)
  );
}

function samePortableProjectIdentity(
  portable: BrowserImageProjectIdentity,
  runtime: ProjectRuntimeIdentity,
): boolean {
  return (
    portable.projectId === runtime.projectId &&
    portable.device === runtime.device &&
    portable.inode === runtime.inode
  );
}

function sanitizeBrowserImageValue(
  request: ProductionUtilityBrowserImageRequest,
  value: unknown,
): unknown {
  if (request.operation === "close") {
    if (value !== null && value !== undefined) {
      throw new Error("Invalid browser close response.");
    }
    return null;
  }
  if (
    request.operation === "open" ||
    request.operation === "acknowledgeHumanTakeover"
  ) {
    if (
      !isRecord(value) ||
      !hasExactKeys(value, ["status"]) ||
      (value.status !== "login_required" &&
        value.status !== "verification_required" &&
        value.status !== "ready")
    ) {
      throw new Error("Invalid browser session response.");
    }
    return { status: value.status };
  }
  if (!("payload" in request)) {
    throw new Error("Invalid browser generation request.");
  }
  return sanitizeBrowserGenerationOutcome(request.payload.request, value);
}

function sanitizeBrowserGenerationOutcome(
  request: BrowserImageGenerationRequest,
  value: unknown,
): BrowserImageGenerationOutcome {
  if (!isRecord(value) || typeof value.status !== "string") {
    throw new Error("Invalid browser generation response.");
  }
  if (value.status === "login_required") {
    if (!hasExactKeys(value, ["status"])) {
      throw new Error("Invalid browser generation response.");
    }
    return { status: "login_required" };
  }
  if (
    value.status === "submitting" ||
    value.status === "submitted" ||
    value.status === "resynchronized" ||
    value.status === "recovery_required" ||
    value.status === "verification_required"
  ) {
    if (hasOversizedBrowserSubmissionBaseline(value)) {
      throw new BrowserImageGeneratorProblem("browser.history_limit", false);
    }
    if (
      !hasExactKeys(value, ["status", "checkpoint"]) ||
      !isBrowserCheckpoint(value.checkpoint, request)
    ) {
      throw new Error("Invalid browser generation response.");
    }
    const checkpoint =
      value.checkpoint.phase === "submitting"
        ? {
            ...value.checkpoint,
            baselineSubmissionIds: [...value.checkpoint.baselineSubmissionIds],
          }
        : { ...value.checkpoint };
    if (
      ((value.status === "submitting" ||
        value.status === "recovery_required") &&
        checkpoint.phase !== "submitting") ||
      ((value.status === "submitted" || value.status === "resynchronized") &&
        checkpoint.phase !== "submitted")
    ) {
      throw new Error("Invalid browser generation response.");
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
    if (value.status === "verification_required") {
      return { status: "verification_required", checkpoint };
    }
    throw new Error("Invalid browser generation response.");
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
    value.candidates.length > maximumBrowserImageCandidates ||
    !Array.isArray(value.failedOrdinals) ||
    ("incompleteReason" in value &&
      !isCandidateImageIncompleteReason(value.incompleteReason))
  ) {
    throw new Error("Invalid browser generation response.");
  }
  const candidates = value.candidates.map(sanitizeBrowserImageCandidate);
  const failedOrdinals = value.failedOrdinals.map(browserImageOrdinal);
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
    throw new Error("Invalid browser generation response.");
  }
  return {
    status: "completed",
    submissionId: value.submissionId,
    candidates,
    failedOrdinals,
    ...(incompleteReason === undefined ? {} : { incompleteReason }),
  };
}

function sanitizeBrowserImageCandidate(
  value: unknown,
): BrowserImageCandidateDownload {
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
    value.byteLength > maximumBrowserImageCandidateBytes ||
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
    throw new Error("Invalid browser candidate.");
  }
  return {
    ordinal: browserImageOrdinal(value.ordinal),
    stagingToken: value.stagingToken,
    stagingPath: value.stagingPath,
    byteLength: value.byteLength,
    sha256: value.sha256,
    mediaType: value.mediaType,
    width: value.width,
    height: value.height,
  };
}

function browserImageCandidates(
  value: unknown,
): BrowserImageCandidateDownload[] {
  if (
    !isRecord(value) ||
    value.status !== "completed" ||
    !Array.isArray(value.candidates)
  ) {
    return [];
  }
  const candidates: BrowserImageCandidateDownload[] = [];
  for (const candidate of value.candidates) {
    try {
      candidates.push(sanitizeBrowserImageCandidate(candidate));
    } catch {
      // Only structurally safe staging tokens can enter the release path.
    }
  }
  return candidates;
}

function browserImageOrdinal(value: unknown): 1 | 2 | 3 | 4 {
  if (value !== 1 && value !== 2 && value !== 3 && value !== 4) {
    throw new Error("Invalid browser candidate ordinal.");
  }
  return value;
}

function isBrowserCheckpoint(
  value: unknown,
  request?: BrowserImageGenerationRequest,
): value is BrowserImageGenerationCheckpoint {
  if (
    !isRecord(value) ||
    value.adapterVersion !== "jimeng-browser/v1" ||
    typeof value.shotId !== "string" ||
    !/^shot_[A-Za-z0-9_.-]{1,154}$/u.test(value.shotId) ||
    typeof value.generationInputSha256 !== "string" ||
    !/^[a-f0-9]{64}$/u.test(value.generationInputSha256) ||
    (request !== undefined &&
      (value.shotId !== request.shotId ||
        value.generationInputSha256 !== request.generationInputSha256))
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
    validBrowserSubmissionBaseline(value.baselineSubmissionIds) &&
    validBrowserCheckpointTimestamp(value.startedAt)
  );
}

function validBrowserSubmissionBaseline(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length <= maximumBrowserImageSubmissionBaselineIds &&
    value.every(
      (id) =>
        typeof id === "string" && /^submission_[A-Za-z0-9_-]{1,128}$/u.test(id),
    ) &&
    new Set(value).size === value.length &&
    value.every((id, index) => index === 0 || value[index - 1]! < id)
  );
}

function hasOversizedBrowserSubmissionBaseline(
  value: Record<string, unknown>,
): boolean {
  return (
    isRecord(value.checkpoint) &&
    value.checkpoint.phase === "submitting" &&
    Array.isArray(value.checkpoint.baselineSubmissionIds) &&
    value.checkpoint.baselineSubmissionIds.length >
      maximumBrowserImageSubmissionBaselineIds
  );
}

function validBrowserCheckpointTimestamp(value: unknown): value is string {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(value)
  ) {
    return false;
  }
  const parsed = new Date(value);
  return !Number.isNaN(parsed.valueOf()) && parsed.toISOString() === value;
}

function browserReferenceProblem(
  cause?: unknown,
): BrowserImageGeneratorProblem {
  return new BrowserImageGeneratorProblem(
    "browser.reference_invalid",
    false,
    cause === undefined ? undefined : { cause },
  );
}

function asDeliverySecretScanProblem(
  error: unknown,
): DeliverySecretScanProblem {
  return error instanceof DeliverySecretScanProblem
    ? error
    : new DeliverySecretScanProblem("delivery.secret_scan_failed", true, {
        cause: error,
      });
}

function asBrowserImageProblem(error: unknown): {
  code: BrowserImageGeneratorProblem["code"];
  message: string;
  retryable: boolean;
  recoveryStage: BrowserImageRecoveryStage;
} {
  if (error instanceof BrowserImageGeneratorProblem) {
    return {
      code: error.code,
      message: error.code,
      retryable: error.retryable,
      recoveryStage: error.recoveryStage,
    };
  }
  if (error instanceof Error && error.name === "AbortError") {
    return {
      code: "browser.aborted",
      message: "browser.aborted",
      retryable: true,
      recoveryStage: "unknown",
    };
  }
  return {
    code: "browser.chrome_unavailable",
    message: "browser.chrome_unavailable",
    retryable: true,
    recoveryStage: "unknown",
  };
}

function isNarrationStagedArtifactRelease(value: unknown): value is {
  kind: "narration-staged-artifact-release";
  protocolVersion: typeof productionUtilityProtocolVersion;
  token: string;
} {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["kind", "protocolVersion", "token"]) &&
    value.kind === "narration-staged-artifact-release" &&
    value.protocolVersion === productionUtilityProtocolVersion &&
    typeof value.token === "string" &&
    /^narration_staging_[A-Za-z0-9_-]{1,192}$/u.test(value.token)
  );
}

function asNarrationAdapterProblem(error: unknown): {
  code: NarrationAdapterProblemCode;
  message: string;
  retryable: boolean;
} {
  if (error instanceof NarrationAdapterProblem) {
    return {
      code: error.code,
      message: error.code,
      retryable: error.retryable,
    };
  }
  return {
    code: "narration.provider_unavailable",
    message: "narration.provider_unavailable",
    retryable: true,
  };
}

function isTransportIdentifier(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 256 &&
    !/[\u0000-\u001f\u007f-\u009f]/u.test(value)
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

function hasRequiredAllowedKeys(
  value: Record<string, unknown>,
  requiredKeys: readonly string[],
  allowedKeys: readonly string[],
): boolean {
  return (
    requiredKeys.every((key) => Object.hasOwn(value, key)) &&
    Object.keys(value).every((key) => allowedKeys.includes(key))
  );
}

function isCandidateSelectionCommand(
  value: unknown,
): value is Extract<
  ProductionCommand,
  { type: "episode.images.selection.set" }
> {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, ["commandId", "input", "type"]) ||
    value.type !== "episode.images.selection.set" ||
    !isTransportIdentifier(value.commandId) ||
    !isRecord(value.input) ||
    !hasExactKeys(value.input, [
      "candidateArtifactSha256",
      "candidateId",
      "candidateOrdinal",
      "episodeId",
      "expectedCandidateManifestRevision",
      "expectedProjectRevision",
      "expectedSelectionManifestRevision",
      "generationInputSha256",
      "shotId",
    ]) ||
    !isEpisodeIdentifier(value.input.episodeId) ||
    !isShotIdentifier(value.input.shotId) ||
    !isCandidateOrdinal(value.input.candidateOrdinal) ||
    value.input.candidateId !==
      candidateIdentifier(value.input.shotId, value.input.candidateOrdinal) ||
    !isSha256(value.input.generationInputSha256) ||
    !isSha256(value.input.candidateArtifactSha256) ||
    !isSha256(value.input.expectedProjectRevision) ||
    !isPositiveSafeInteger(value.input.expectedCandidateManifestRevision) ||
    !isPositiveSafeInteger(value.input.expectedSelectionManifestRevision)
  ) {
    return false;
  }
  return true;
}

function isCandidateImageMediaQuery(
  value: unknown,
): value is Extract<
  ProductionQuery,
  { type: "episode.candidate_image_media" }
> {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, ["input", "type"]) ||
    value.type !== "episode.candidate_image_media" ||
    !isRecord(value.input) ||
    !hasExactKeys(value.input, ["candidateId", "episodeId", "shotId"]) ||
    !isEpisodeIdentifier(value.input.episodeId) ||
    !isShotIdentifier(value.input.shotId) ||
    candidateOrdinalFor(value.input.shotId, value.input.candidateId) === null
  ) {
    return false;
  }
  return true;
}

function isEpisodeRenderCommand(
  value: unknown,
): value is Extract<
  ProductionCommand,
  { type: "episode.render.start" | "episode.render.cancel" }
> {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, ["commandId", "input", "type"]) ||
    !isTransportIdentifier(value.commandId) ||
    !isRecord(value.input) ||
    !isEpisodeIdentifier(value.input.episodeId)
  ) {
    return false;
  }
  if (value.type === "episode.render.start") {
    return (
      hasExactKeys(value.input, [
        "episodeId",
        "expectedCandidateManifestRevision",
        "expectedProjectRevision",
        "expectedSelectionManifestRevision",
        "expectedTimelineRevision",
        "target",
      ]) &&
      (value.input.target === "preview" || value.input.target === "final") &&
      isSha256(value.input.expectedProjectRevision) &&
      isPositiveSafeInteger(value.input.expectedTimelineRevision) &&
      isPositiveSafeInteger(value.input.expectedCandidateManifestRevision) &&
      isPositiveSafeInteger(value.input.expectedSelectionManifestRevision)
    );
  }
  return (
    value.type === "episode.render.cancel" &&
    hasExactKeys(value.input, ["episodeId", "runId"]) &&
    isTransportIdentifier(value.input.runId)
  );
}

function isEpisodeRenderQuery(
  value: unknown,
): value is Extract<
  ProductionQuery,
  { type: "episode.render" | "episode.render_media" }
> {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, ["input", "type"]) ||
    !isRecord(value.input) ||
    !isEpisodeIdentifier(value.input.episodeId)
  ) {
    return false;
  }
  if (value.type === "episode.render") {
    return hasExactKeys(value.input, ["episodeId"]);
  }
  return (
    value.type === "episode.render_media" &&
    hasExactKeys(value.input, ["episodeId", "kind"]) &&
    (value.input.kind === "preview" || value.input.kind === "final")
  );
}

function decodeCandidateImageMediaReference(
  value: unknown,
  expected: Extract<
    ProductionQuery,
    { type: "episode.candidate_image_media" }
  >["input"],
): EpisodeCandidateImageMediaReference {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, [
      "bytes",
      "candidateId",
      "candidateManifestRevision",
      "episodeId",
      "mediaType",
      "projectRevision",
      "relativePath",
      "sha256",
      "shotId",
    ]) ||
    value.episodeId !== expected.episodeId ||
    value.shotId !== expected.shotId ||
    value.candidateId !== expected.candidateId ||
    !isSha256(value.projectRevision) ||
    !isPositiveSafeInteger(value.candidateManifestRevision) ||
    !isSha256(value.sha256) ||
    (value.mediaType !== "image/png" &&
      value.mediaType !== "image/jpeg" &&
      value.mediaType !== "image/webp") ||
    typeof value.bytes !== "number" ||
    !Number.isSafeInteger(value.bytes) ||
    value.bytes <= 0 ||
    value.bytes > maximumBrowserImageCandidateBytes
  ) {
    throw invalidCandidateImageMediaResponse();
  }
  const ordinal = candidateOrdinalFor(expected.shotId, expected.candidateId);
  if (ordinal === null) {
    throw invalidCandidateImageMediaResponse();
  }
  const extension =
    value.mediaType === "image/png"
      ? "png"
      : value.mediaType === "image/webp"
        ? "webp"
        : "jpg";
  const relativePath =
    `episodes/${expected.episodeId}/images/${expected.shotId}/` +
    `candidate_${String(ordinal).padStart(2, "0")}.${value.sha256}.${extension}`;
  if (value.relativePath !== relativePath) {
    throw invalidCandidateImageMediaResponse();
  }
  return {
    episodeId: expected.episodeId,
    shotId: expected.shotId,
    candidateId: expected.candidateId,
    projectRevision: value.projectRevision,
    candidateManifestRevision: value.candidateManifestRevision,
    relativePath,
    sha256: value.sha256,
    mediaType: value.mediaType,
    bytes: value.bytes,
  };
}

function candidateOrdinalFor(
  shotId: string,
  candidateId: unknown,
): 1 | 2 | 3 | 4 | null {
  if (typeof candidateId !== "string") {
    return null;
  }
  for (const ordinal of [1, 2, 3, 4] as const) {
    if (candidateId === candidateIdentifier(shotId, ordinal)) {
      return ordinal;
    }
  }
  return null;
}

function candidateIdentifier(shotId: string, ordinal: 1 | 2 | 3 | 4): string {
  return (
    `candidate_${shotId.slice("shot_".length)}_` +
    String(ordinal).padStart(2, "0")
  );
}

function isEpisodeIdentifier(value: unknown): value is string {
  return (
    typeof value === "string" && /^episode_[A-Za-z0-9_-]{1,152}$/u.test(value)
  );
}

function isShotIdentifier(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^shot_[A-Za-z0-9][A-Za-z0-9._-]{0,154}$/u.test(value)
  );
}

function isCandidateOrdinal(value: unknown): value is 1 | 2 | 3 | 4 {
  return value === 1 || value === 2 || value === 3 || value === 4;
}

function isSha256(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
}

function isPositiveSafeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) >= 1;
}

function invalidUtilityRequest(): ProductionProblem {
  return new ProductionProblem(
    "engine.request_invalid",
    "The Production Engine request is invalid.",
    { retryable: false },
  );
}

function invalidCandidateImageMediaResponse(): ProductionProblem {
  return new ProductionProblem(
    "engine.response_invalid",
    "The Production Engine returned an invalid response.",
    { retryable: false },
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasErrorCode(error: unknown, code: string): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    (error as NodeJS.ErrnoException).code === code
  );
}

function decodeCommandReceipt(
  value: unknown,
  command: ProductionCommand,
): CommandReceipt {
  const requiresCharacterInvalidation =
    command.type === "characters.catalog.change" ||
    command.type === "characters.catalog.create_manual" ||
    command.type === "characters.catalog.import_library" ||
    command.type === "characters.reference.import";
  if (
    !isRecord(value) ||
    !hasExactKeys(
      value,
      requiresCharacterInvalidation
        ? ["characterDesignInvalidation", "commandId", "status"]
        : ["commandId", "status"],
    ) ||
    value.commandId !== command.commandId ||
    value.status !== "accepted"
  ) {
    throw invalidUtilityResponse();
  }
  if (!requiresCharacterInvalidation) {
    return { commandId: command.commandId, status: "accepted" };
  }
  const impact = decodeCharacterInvalidationImpact(
    value.characterDesignInvalidation,
  );
  return {
    commandId: command.commandId,
    status: "accepted",
    characterDesignInvalidation: impact,
  };
}

function decodeCharacterInvalidationImpact(
  value: unknown,
): CharacterIdentityInvalidationImpact {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, [
      "candidateSelectionIds",
      "imageJobIds",
      "promptIds",
      "renderIds",
    ])
  ) {
    throw invalidUtilityResponse();
  }
  const promptIds = decodeTransportIdentifiers(value.promptIds);
  const imageJobIds = decodeTransportIdentifiers(value.imageJobIds);
  const candidateSelectionIds = decodeTransportIdentifiers(
    value.candidateSelectionIds,
  );
  const renderIds = decodeTransportIdentifiers(value.renderIds);
  if (
    promptIds === null ||
    imageJobIds === null ||
    candidateSelectionIds === null ||
    renderIds === null
  ) {
    throw invalidUtilityResponse();
  }
  return { promptIds, imageJobIds, candidateSelectionIds, renderIds };
}

function decodeTransportIdentifiers(value: unknown): string[] | null {
  if (
    !Array.isArray(value) ||
    value.length > 100_000 ||
    !value.every(isTransportIdentifier) ||
    new Set(value).size !== value.length
  ) {
    return null;
  }
  return [...value];
}

interface CharacterDesignSnapshotAuthority {
  projectId: string;
  sourceId: string;
  sourceSha256: string;
  analysisSha256: string;
}

async function decodeCharacterDesignsSnapshot(
  value: unknown,
  expectedSourceId: string,
  resolveAuthority: () => Promise<CharacterDesignSnapshotAuthority>,
): Promise<CharacterDesignsSnapshot> {
  if (
    !isRecord(value) ||
    !hasRequiredAllowedKeys(
      value,
      ["catalog", "problem", "sourceId", "status"],
      ["catalog", "problem", "referenceGenerations", "sourceId", "status"],
    ) ||
    value.sourceId !== expectedSourceId ||
    !["empty", "running", "unapproved", "ready", "stale", "failed"].includes(
      typeof value.status === "string" ? value.status : "",
    )
  ) {
    throw invalidUtilityResponse();
  }
  const status = value.status as CharacterDesignsSnapshot["status"];
  const problem = decodeCharacterDesignProblem(value.problem);
  if (problem === undefined) {
    throw invalidUtilityResponse();
  }
  if (value.catalog === null) {
    if (status === "ready" || status === "unapproved") {
      throw invalidUtilityResponse();
    }
    return { sourceId: expectedSourceId, status, catalog: null, problem };
  }
  if (
    status === "empty" ||
    !isRecord(value.catalog) ||
    typeof value.catalog.projectId !== "string" ||
    typeof value.catalog.sourceId !== "string" ||
    typeof value.catalog.sourceSha256 !== "string" ||
    typeof value.catalog.analysisSha256 !== "string"
  ) {
    throw invalidUtilityResponse();
  }
  try {
    const authority = await resolveAuthority();
    const catalog = assertValidCharacterDesignCatalog(value.catalog, {
      projectId: authority.projectId,
      sourceId: authority.sourceId,
      sourceSha256: authority.sourceSha256,
      analysisSha256: authority.analysisSha256,
    });
    if (
      (status === "ready" || status === "unapproved") &&
      characterDesignCatalogStatus(catalog) !== status
    ) {
      throw invalidUtilityResponse();
    }
    const referenceGenerations = Object.hasOwn(value, "referenceGenerations")
      ? decodeCharacterReferenceGenerations(value.referenceGenerations, catalog)
      : undefined;
    if (
      Object.hasOwn(value, "referenceGenerations") &&
      referenceGenerations === undefined
    ) {
      throw invalidUtilityResponse();
    }
    return {
      sourceId: expectedSourceId,
      status,
      catalog,
      problem,
      ...(referenceGenerations === undefined ? {} : { referenceGenerations }),
    };
  } catch (error) {
    if (error instanceof ProductionProblem) {
      throw error;
    }
    throw invalidUtilityResponse(error);
  }
}

function decodeCharacterReferenceGenerations(
  value: unknown,
  catalog: CharacterDesignCatalogDocument,
): CharacterReferenceGenerationProjection[] | undefined {
  if (!Array.isArray(value) || value.length > catalog.characterDesigns.length) {
    return undefined;
  }
  const designs = new Map(
    catalog.characterDesigns.map((design) => [design.id, design]),
  );
  const seenDesignIds = new Set<string>();
  const projections: CharacterReferenceGenerationProjection[] = [];
  for (const candidate of value) {
    if (
      !isRecord(candidate) ||
      !hasExactKeys(candidate, [
        "attempts",
        "characterDesignId",
        "generatedReferenceCount",
        "inputMatchesCurrent",
        "interaction",
        "model",
        "negativePrompt",
        "problem",
        "prompt",
        "recoveryStage",
        "status",
      ]) ||
      !isCharacterReferenceImageModel(candidate.model) ||
      typeof candidate.characterDesignId !== "string" ||
      seenDesignIds.has(candidate.characterDesignId) ||
      !isCharacterReferenceProjectionText(candidate.prompt) ||
      candidate.negativePrompt !== "" ||
      typeof candidate.inputMatchesCurrent !== "boolean" ||
      (candidate.status !== "not_started" &&
        candidate.status !== "running" &&
        candidate.status !== "waiting_for_user" &&
        candidate.status !== "succeeded" &&
        candidate.status !== "failed") ||
      (candidate.attempts !== 0 && candidate.attempts !== 1) ||
      typeof candidate.generatedReferenceCount !== "number" ||
      !Number.isSafeInteger(candidate.generatedReferenceCount) ||
      candidate.generatedReferenceCount < 0 ||
      (candidate.interaction !== null &&
        candidate.interaction !== "login_required" &&
        candidate.interaction !== "verification_required" &&
        candidate.interaction !== "recovery_required") ||
      (candidate.recoveryStage !== null &&
        candidate.recoveryStage !== "workspace_lookup" &&
        candidate.recoveryStage !== "completion_detection" &&
        candidate.recoveryStage !== "candidate_collection" &&
        candidate.recoveryStage !== "candidate_attribute" &&
        candidate.recoveryStage !== "candidate_download" &&
        candidate.recoveryStage !== "project_persistence" &&
        candidate.recoveryStage !== "unknown")
    ) {
      return undefined;
    }
    const design = designs.get(candidate.characterDesignId);
    if (
      design === undefined ||
      candidate.generatedReferenceCount > design.localReferences.length
    ) {
      return undefined;
    }
    const problem = decodeCharacterReferenceGenerationProblem(
      candidate.problem,
    );
    if (problem === undefined) {
      return undefined;
    }
    seenDesignIds.add(candidate.characterDesignId);
    projections.push({
      characterDesignId: candidate.characterDesignId,
      model: candidate.model,
      inputMatchesCurrent: candidate.inputMatchesCurrent,
      status: candidate.status,
      prompt: candidate.prompt,
      negativePrompt: candidate.negativePrompt,
      attempts: candidate.attempts,
      generatedReferenceCount: candidate.generatedReferenceCount,
      interaction: candidate.interaction,
      recoveryStage: candidate.recoveryStage,
      problem,
    });
  }
  return projections;
}

function isCharacterReferenceProjectionText(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 4_096 &&
    !value.includes("\u0000")
  );
}

function isCharacterReferenceImageModel(
  value: unknown,
): value is CharacterReferenceImageModel {
  return (
    value === "jimeng-4.0" ||
    value === "jimeng-4.1" ||
    value === "jimeng-4.5" ||
    value === "jimeng-4.6" ||
    value === "jimeng-5.0-lite"
  );
}

function decodeCharacterReferenceGenerationProblem(
  value: unknown,
): CharacterReferenceGenerationProjection["problem"] | undefined {
  if (value === null) {
    return null;
  }
  if (
    !isRecord(value) ||
    !hasExactKeys(value, ["code", "retryable"]) ||
    (value.code !== "character_reference.browser_unavailable" &&
      value.code !== "character_reference.generation_failed" &&
      value.code !== "character_reference.result_invalid" &&
      value.code !== "character_reference.browser_history_limit" &&
      value.code !== "character_reference.browser_page_state_invalid" &&
      value.code !== "character_reference.browser_request_invalid" &&
      value.code !== "character_reference.browser_response_invalid" &&
      value.code !== "character_reference.persist_failed" &&
      value.code !== "character_reference.interrupted") ||
    typeof value.retryable !== "boolean"
  ) {
    return undefined;
  }
  return { code: value.code, retryable: value.retryable };
}

async function readCharacterDesignSnapshotAuthority(
  identity: ProjectRuntimeIdentity,
  sourceId: string,
): Promise<CharacterDesignSnapshotAuthority> {
  await assertCurrentProjectIdentity(identity);
  let value: unknown;
  try {
    const bytes = await readBoundedRegularFileBytes(
      join(identity.packagePath, "project.json"),
      maximumProjectDocumentBytes,
      { requireSingleLink: true },
    );
    value = JSON.parse(bytes.toString("utf8"));
    assertProjectDocument(value);
  } catch (error) {
    throw invalidUtilityResponse(error);
  }
  await assertCurrentProjectIdentity(identity);
  if (value.id !== identity.projectId) {
    throw invalidUtilityResponse();
  }
  const source = value.sources.find((candidate) => candidate.id === sourceId);
  if (source?.analysisPath === undefined) {
    throw invalidUtilityResponse();
  }
  const analysisSha256 = /\.([a-f0-9]{64})\.analysis\.json$/u.exec(
    source.analysisPath,
  )?.[1];
  if (analysisSha256 === undefined) {
    throw invalidUtilityResponse();
  }
  return {
    projectId: value.id,
    sourceId: source.id,
    sourceSha256: source.sha256,
    analysisSha256,
  };
}

function decodeCharacterDesignProblem(
  value: unknown,
): CharacterDesignsSnapshot["problem"] | undefined {
  if (value === null) {
    return null;
  }
  if (
    !isRecord(value) ||
    !hasExactKeys(value, ["code", "messageKey", "retryable"]) ||
    !isTransportIdentifier(value.code) ||
    !isTransportIdentifier(value.messageKey) ||
    typeof value.retryable !== "boolean"
  ) {
    return undefined;
  }
  return {
    code: value.code,
    messageKey: value.messageKey,
    retryable: value.retryable,
  };
}

function invalidUtilityResponse(cause?: unknown): ProductionProblem {
  return cause === undefined
    ? new ProductionProblem(
        "engine.response_invalid",
        "The Production Engine returned an invalid response.",
      )
    : new ProductionProblem(
        "engine.response_invalid",
        "The Production Engine returned an invalid response.",
        { cause },
      );
}

function asBatchAgentProblem(error: unknown): {
  code: string;
  message: string;
  retryable: boolean;
} {
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string"
  ) {
    return {
      code: error.code,
      message: error.code,
      retryable:
        "retryable" in error && typeof error.retryable === "boolean"
          ? error.retryable
          : false,
    };
  }
  return {
    code: "agent.batch_failed",
    message: "The batch Agent operation failed.",
    retryable: false,
  };
}

function sanitizeBatchAgentValue(
  operation: "resolve" | "run",
  value: unknown,
): unknown {
  if (operation === "resolve") {
    if (
      typeof value !== "object" ||
      value === null ||
      !("kind" in value) ||
      (value.kind !== "codex" &&
        value.kind !== "kimi" &&
        value.kind !== "custom") ||
      !("installationId" in value) ||
      !isBatchRuntimeText(value.installationId) ||
      !("version" in value) ||
      !isBatchRuntimeText(value.version) ||
      !("model" in value) ||
      !isBatchRuntimeText(value.model) ||
      !("adapterVersion" in value) ||
      !isBatchRuntimeText(value.adapterVersion) ||
      !("executionFingerprint" in value) ||
      typeof value.executionFingerprint !== "string" ||
      !/^[a-f0-9]{64}$/u.test(value.executionFingerprint)
    ) {
      return null;
    }
    const candidate = value as Record<string, unknown>;
    const legacyArtifactResume =
      Object.hasOwn(candidate, "legacyArtifactResume") &&
      candidate.legacyArtifactResume !== undefined
        ? sanitizeLegacyArtifactResume(candidate.legacyArtifactResume)
        : undefined;
    if (legacyArtifactResume === null) {
      return null;
    }
    return {
      kind: value.kind,
      installationId: value.installationId,
      version: value.version,
      model: value.model,
      adapterVersion: value.adapterVersion,
      executionFingerprint: value.executionFingerprint,
      ...(legacyArtifactResume === undefined ? {} : { legacyArtifactResume }),
    };
  }
  if (
    typeof value !== "object" ||
    value === null ||
    !("structuredOutput" in value)
  ) {
    return null;
  }
  const usage = "usage" in value ? sanitizeBatchAgentUsage(value.usage) : null;
  return {
    structuredOutput: value.structuredOutput,
    ...(usage === null ? {} : { usage }),
  };
}

function sanitizeLegacyArtifactResume(
  value: unknown,
): { priorAdapterVersions: readonly string[] } | null {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, ["priorAdapterVersions"]) ||
    !Array.isArray(value.priorAdapterVersions) ||
    value.priorAdapterVersions.length === 0 ||
    value.priorAdapterVersions.length > 16 ||
    !value.priorAdapterVersions.every((version) =>
      isBatchRuntimeText(version),
    ) ||
    new Set(value.priorAdapterVersions).size !==
      value.priorAdapterVersions.length
  ) {
    return null;
  }
  return {
    priorAdapterVersions: [...value.priorAdapterVersions],
  };
}

function sanitizeBatchAgentUsage(
  value: unknown,
): Record<string, number | string> | null {
  if (typeof value !== "object" || value === null) {
    return null;
  }
  const record = value as Record<string, unknown>;
  const sanitized: Record<string, number | string> = {};
  for (const key of [
    "inputTokens",
    "cachedInputTokens",
    "outputTokens",
    "providerCost",
  ] as const) {
    if (typeof record[key] === "number") {
      sanitized[key] = record[key];
    }
  }
  if (typeof record.currency === "string") {
    sanitized.currency = record.currency;
  }
  return sanitized;
}

function isBatchRuntimeText(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 128 &&
    !/[\u0000-\u001f\u007f-\u009f]/u.test(value)
  );
}

function asProductionProblem(
  error: unknown,
  fallbackCode: string,
  fallbackMessage: string,
): ProductionProblem {
  return error instanceof ProductionProblem
    ? error
    : new ProductionProblem(fallbackCode, fallbackMessage, { cause: error });
}

function delay(durationMs: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, durationMs));
}

async function settleWithin(
  operation: Promise<unknown>,
  timeoutMs: number,
): Promise<void> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      operation.catch(() => undefined),
      new Promise<void>((resolve) => {
        timeout = setTimeout(resolve, timeoutMs);
      }),
    ]);
  } finally {
    if (timeout !== undefined) {
      clearTimeout(timeout);
    }
  }
}
