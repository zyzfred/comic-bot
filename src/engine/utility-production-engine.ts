import { randomUUID } from "node:crypto";
import { lstat } from "node:fs/promises";
import { isAbsolute } from "node:path";

import { utilityProcess } from "electron";
import type { UtilityProcess } from "electron";

import type { BatchAgentRunner } from "../agents/batch-agent-runner";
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
  ProductionUtilityRequest,
  ProductionUtilityRequestBody,
  ProductionUtilityResponse,
  ProductionUtilitySubscriptionEnded,
} from "./utility-transport";
import { productionUtilityProtocolVersion } from "./utility-transport";

const startupTimeoutMs = 5_000;
const queryTimeoutMs = 15_000;
const shutdownTimeoutMs = 2_000;
const maximumConsecutiveRestarts = 3;
const initialRestartDelayMs = 100;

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

export class UtilityProductionEngine implements ProductionEngine {
  private child: UtilityProcess | null = null;
  private starting: Promise<void> | null = null;
  private readonly pending = new Map<string, PendingRequest>();
  private readonly pendingBatchAgentRequests = new Map<
    string,
    PendingBatchAgentRequest
  >();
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

    this.ready = false;
    this.child = null;
    const problem = new ProductionProblem(
      "engine.process_stopping",
      "The Production Engine is stopping.",
    );
    this.rejectPending(problem);
    this.cancelBatchAgentRequests(child);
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
    }
    child?.kill();
  }

  async execute(command: ProductionCommand): Promise<CommandReceipt> {
    const receipt = await this.request<CommandReceipt>({
      operation: "execute",
      payload: command,
    });

    if (command.type === "project.create" || command.type === "project.open") {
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
      } catch (error) {
        this.recoveryProjectIdentity = null;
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
    return this.request<QueryResult<Q>>({
      operation: "inspect",
      payload: query,
    });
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

  private async request<T>(body: ProductionUtilityRequestBody): Promise<T> {
    await this.ensureProcess();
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
    this.cancelBatchAgentRequests(child);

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
    this.cancelBatchAgentRequests(child);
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
      payload.structure !== null)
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
      typeof value.installationId !== "string" ||
      !("version" in value) ||
      typeof value.version !== "string" ||
      !("model" in value) ||
      typeof value.model !== "string" ||
      !("adapterVersion" in value) ||
      typeof value.adapterVersion !== "string" ||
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
