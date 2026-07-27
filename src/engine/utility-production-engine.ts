import { randomUUID } from "node:crypto";

import { utilityProcess } from "electron";
import type { UtilityProcess } from "electron";

import type {
  CommandReceipt,
  EventScope,
  ProductionCommand,
  ProductionEngine,
  ProductionEvent,
  ProductionQuery,
  ProjectSnapshot,
  QueryResult
} from "./production-engine";
import { ProductionProblem } from "./production-engine";
import type {
  ProductionUtilityEventMessage,
  ProductionUtilityMessage,
  ProductionUtilityRequest,
  ProductionUtilityRequestBody,
  ProductionUtilityResponse,
  ProductionUtilitySubscriptionEnded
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

export class UtilityProductionEngine implements ProductionEngine {
  private child: UtilityProcess | null = null;
  private starting: Promise<void> | null = null;
  private readonly pending = new Map<string, PendingRequest>();
  private readonly subscriptions = new Map<string, EventSubscription>();
  private readonly problemListeners = new Set<
    (problem: ProductionProblem) => void
  >();
  private recoveryPackagePath: string | null = null;
  private terminalProblem: ProductionProblem | null = null;
  private ready = false;
  private stopping = false;
  private restartScheduled = false;
  private restartNotBefore = 0;
  private consecutiveRestarts = 0;

  constructor(private readonly modulePath: string) {}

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
        "The Production Engine is stopping."
      );
    }

    this.terminalProblem = null;
    this.consecutiveRestarts = 0;
    this.restartNotBefore = 0;
    try {
      await this.ensureProcess();
      if (this.recoveryPackagePath === null) {
        return null;
      }
      return await this.inspect({ type: "project.snapshot" });
    } catch (error) {
      const problem = asProductionProblem(
        error,
        this.recoveryPackagePath === null
          ? "engine.process_unavailable"
          : "engine.recovery_failed",
        "The Production Engine could not recover."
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
    this.recoveryPackagePath = null;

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
              commandId: `command_application_quit_${randomUUID()}`
            }
          },
          shutdownTimeoutMs
        ),
        shutdownTimeoutMs
      );
    }

    this.ready = false;
    this.child = null;
    const problem = new ProductionProblem(
      "engine.process_stopping",
      "The Production Engine is stopping."
    );
    this.rejectPending(problem);
    this.failSubscriptions(problem);
    child?.kill();
  }

  async execute(command: ProductionCommand): Promise<CommandReceipt> {
    const receipt = await this.request<CommandReceipt>({
      operation: "execute",
      payload: command
    });

    if (command.type === "project.create" || command.type === "project.open") {
      this.recoveryPackagePath = command.input.packagePath;
    } else if (command.type === "project.close") {
      this.recoveryPackagePath = null;
    }

    return receipt;
  }

  async inspect<Q extends ProductionQuery>(query: Q): Promise<QueryResult<Q>> {
    return this.request<QueryResult<Q>>({
      operation: "inspect",
      payload: query
    });
  }

  events(scope: EventScope): AsyncIterable<ProductionEvent> {
    const subscription: EventSubscription = {
      id: randomUUID(),
      scope: { ...scope },
      lastCursor: scope.afterCursor,
      buffer: new EventBuffer<ProductionEvent>(),
      child: null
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
      }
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
        id: randomUUID()
      } as ProductionUtilityRequest,
      body.operation === "execute" ? null : queryTimeoutMs
    );
    // A completed user-facing operation is the stability signal. A mere ready
    // handshake is not enough because a crashing worker can repeatedly reach it.
    this.consecutiveRestarts = 0;
    this.restartNotBefore = 0;
    return value;
  }

  private send<T>(
    request: ProductionUtilityRequest,
    timeoutMs: number | null
  ): Promise<T> {
    const child = this.child;
    if (child === null) {
      return Promise.reject(
        new ProductionProblem(
          "engine.process_unavailable",
          "The Production Engine utility process is unavailable."
        )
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
                  "The Production Engine request timed out."
                )
              );
            }, timeoutMs);
      this.pending.set(request.id, {
        timeout,
        resolve: (value) => resolve(value as T),
        reject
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
            { cause: error }
          )
        );
      }
    });
  }

  private async ensureProcess(): Promise<void> {
    for (;;) {
      if (this.stopping) {
        throw new ProductionProblem(
          "engine.process_stopping",
          "The Production Engine is stopping."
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
        "The Production Engine is stopping."
      );
    }

    const child = utilityProcess.fork(this.modulePath, [], {
      serviceName: "static-comic-production-engine",
      stdio: "ignore"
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
          "The Production Engine is stopping."
        );
      }

      const packagePath = this.recoveryPackagePath;
      if (packagePath !== null) {
        try {
          await this.send(
            {
              kind: "request",
              protocolVersion: productionUtilityProtocolVersion,
              id: randomUUID(),
              operation: "execute",
              payload: {
                type: "project.open",
                commandId: `command_restore_${randomUUID()}`,
                input: { packagePath }
              }
            },
            queryTimeoutMs
          );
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
            { cause: error }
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
        "The Production Engine could not start."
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
            "The Production Engine did not become ready in time."
          )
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
            `The Production Engine utility process failed at ${location}.`
          )
        );
      };
      const onExit = (code: number) => {
        cleanup();
        reject(
          new ProductionProblem(
            "engine.process_unavailable",
            `The Production Engine utility process exited with code ${code}.`
          )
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
          new ProductionProblem(message.problem.code, message.problem.message)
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
          new ProductionProblem(message.problem.code, message.problem.message)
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
    }
    const problem = new ProductionProblem(
      "engine.process_interrupted",
      `The Production Engine utility process exited with code ${code}.`
    );
    this.rejectPending(problem);

    if (this.stopping) {
      return;
    }
    if (this.consecutiveRestarts >= maximumConsecutiveRestarts) {
      this.setTerminalProblem(
        new ProductionProblem(
          this.recoveryPackagePath === null
            ? "engine.process_unavailable"
            : "engine.recovery_failed",
          "The Production Engine stopped repeatedly and could not recover.",
          { cause: problem }
        )
      );
      return;
    }
    this.consecutiveRestarts += 1;
    this.scheduleRestart();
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
      Date.now() + restartDelayMs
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
                this.recoveryPackagePath === null
                  ? "engine.process_unavailable"
                  : "engine.recovery_failed",
                "The Production Engine could not restart."
              )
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
          : { afterCursor: subscription.lastCursor })
      }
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
        subscriptionId: subscription.id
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
    typeof value.ok === "boolean"
  );
}

function isEventMessage(value: unknown): value is ProductionUtilityEventMessage {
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
  value: unknown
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

function asProductionProblem(
  error: unknown,
  fallbackCode: string,
  fallbackMessage: string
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
  timeoutMs: number
): Promise<void> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      operation.catch(() => undefined),
      new Promise<void>((resolve) => {
        timeout = setTimeout(resolve, timeoutMs);
      })
    ]);
  } finally {
    if (timeout !== undefined) {
      clearTimeout(timeout);
    }
  }
}
