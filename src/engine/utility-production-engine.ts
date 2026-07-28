import { randomUUID } from "node:crypto";
import { lstat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";

import { utilityProcess } from "electron";
import type { UtilityProcess } from "electron";

import type { BatchAgentRunner } from "../agents/batch-agent-runner";
import { isBatchAgentTaskContext } from "../agents/batch-agent-runner";
import { readBoundedRegularFileBytes } from "../node/bounded-regular-file";
import { assertProjectDocument } from "../project-store/project-document";
import {
  assertValidCharacterDesignCatalog,
  characterDesignCatalogStatus,
  type CharacterDesignsSnapshot,
  type CharacterIdentityInvalidationImpact,
} from "../shared/character-design-contract";
import {
  assertNarrationRequest,
  assertNarrationTaskIdentifier,
  isStagingNarrationAdapter,
  NarrationAdapterProblem,
  validateNarrationArtifact,
  validateNarrationStagedArtifact,
  type NarrationAdapter,
  type NarrationAdapterProblemCode,
  type NarrationSynthesisRequest,
} from "../narration/narration-adapter";
import type {
  CommandReceipt,
  EventScope,
  ProductionCommand,
  ProductionEngine,
  ProductionEvent,
  ProductionQuery,
  ProjectRuntimeIdentity,
  ProjectSnapshot,
  QueryResult,
} from "./production-engine";
import { ProductionProblem } from "./production-engine";
import type {
  ProductionUtilityEventMessage,
  ProductionUtilityBatchAgentRequest,
  ProductionUtilityBatchAgentResponse,
  ProductionUtilityMessage,
  ProductionUtilityNarrationAdapterRequest,
  ProductionUtilityNarrationAdapterResponse,
  ProductionUtilityRequest,
  ProductionUtilityRequestBody,
  ProductionUtilityResponse,
  ProductionUtilitySubscriptionEnded,
} from "./utility-transport";
import { productionUtilityProtocolVersion } from "./utility-transport";

const startupTimeoutMs = 5_000;
const queryTimeoutMs = 15_000;
const shutdownTimeoutMs = 2_000;
const utilityShutdownAckTimeoutMs = 1_000;
const maximumConsecutiveRestarts = 3;
const initialRestartDelayMs = 100;
const stagedNarrationArtifactTtlMs = 10 * 60 * 1_000;
const maximumProjectDocumentBytes = 2 * 1024 * 1024;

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
  private pendingProjectAuthorization: PendingProjectAuthorization | null = null;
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
  ) {}

  async start(): Promise<void> {
    await this.ensureProcess();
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
    if (child !== null) {
      this.releaseNarrationStagedArtifacts(child);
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
      await this.closeUtility(child);
    }
    this.ready = false;
    this.child = null;
    child?.kill();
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

  async execute<C extends ProductionCommand>(
    command: C,
  ): Promise<CommandReceipt<C>> {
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
        this.recoveryProjectIdentity = identity;
        this.completeProjectAuthorization(
          authorization.current?.child ?? null,
          true,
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
    } else if (command.type === "project.close") {
      this.recoveryProjectIdentity = null;
    }

    return receipt;
  }

  async inspect<Q extends ProductionQuery>(query: Q): Promise<QueryResult<Q>> {
    const characterProjectIdentity =
      query.type === "source.character_designs"
        ? this.recoveryProjectIdentity
        : null;
    const value = await this.request<unknown>({
      operation: "inspect",
      payload: query,
    });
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
      body.operation === "execute" ? null : queryTimeoutMs,
    );
    // A completed user-facing operation is the stability signal. A mere ready
    // handshake is not enough because a crashing worker can repeatedly reach it.
    this.consecutiveRestarts = 0;
    this.restartNotBefore = 0;
    return value;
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
      this.cancelBatchAgentRequest(child, message.id);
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
    this.releaseNarrationStagedArtifacts(child);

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
    this.releaseNarrationStagedArtifacts(child);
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
        this.cancelBatchAgentRequest(child, id);
      }
    }
  }

  private cancelBatchAgentRequest(child: UtilityProcess, id: string): void {
    const pending = this.pendingBatchAgentRequests.get(id);
    if (pending?.child !== child) {
      return;
    }
    this.pendingBatchAgentRequests.delete(id);
    if (pending.runId !== undefined) {
      const runner = this.batchAgentRunner as
        | (BatchAgentRunner & {
            cancel?(runId: string): boolean | Promise<boolean>;
          })
        | undefined;
      try {
        const cancellation = runner?.cancel?.(pending.runId);
        if (cancellation !== undefined) {
          void Promise.resolve(cancellation).catch(() => undefined);
        }
      } catch {
        // Dropping the response still closes this transport request safely.
      }
    }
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
            new NarrationAdapterProblem(
              "narration.provider_unavailable",
              true,
            ),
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

  private waitForProjectAuthorization(
    child: UtilityProcess,
  ): Promise<boolean> {
    const pending = this.pendingProjectAuthorization;
    if (pending?.child === child) {
      return pending.promise;
    }
    return Promise.resolve(
      this.child === child && this.recoveryProjectIdentity !== null,
    );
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
    "projectId" in value &&
    typeof value.projectId === "string" &&
    /^project_[A-Za-z0-9_-]{1,153}$/u.test(value.projectId) &&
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
    actual.projectId === expected.projectId &&
    actual.packagePath === expected.packagePath &&
    actual.device === expected.device &&
    actual.inode === expected.inode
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
    (value.operation !== "preview" &&
      value.operation !== "submit" &&
      value.operation !== "query" &&
      value.operation !== "download")
  ) {
    return false;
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
  if (request.operation === "preview" || request.operation === "download") {
    if (request.operation === "download" && isRecord(value) && "audioFile" in value) {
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function decodeCommandReceipt(
  value: unknown,
  command: ProductionCommand,
): CommandReceipt {
  const requiresCharacterInvalidation =
    command.type === "characters.catalog.change" ||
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
    !hasExactKeys(value, ["catalog", "problem", "sourceId", "status"]) ||
    value.sourceId !== expectedSourceId ||
    ![
      "empty",
      "running",
      "unapproved",
      "ready",
      "stale",
      "failed",
    ].includes(typeof value.status === "string" ? value.status : "")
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
    return { sourceId: expectedSourceId, status, catalog, problem };
  } catch (error) {
    if (error instanceof ProductionProblem) {
      throw error;
    }
    throw invalidUtilityResponse(error);
  }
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
    return {
      kind: value.kind,
      installationId: value.installationId,
      version: value.version,
      model: value.model,
      adapterVersion: value.adapterVersion,
      executionFingerprint: value.executionFingerprint,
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
