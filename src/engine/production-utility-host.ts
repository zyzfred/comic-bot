import {
  createProductionEngine,
  type CreateProductionEngineOptions,
} from "./create-production-engine";
import {
  ProductionProblem,
  type ProductionEngine,
  type ProductionEvent,
} from "./production-engine";
import type {
  ProductionUtilityMessage,
  ProductionUtilityParentMessage,
  ProductionUtilityRequest,
  ProductionUtilityResponse,
  ProductionUtilitySubscribe,
} from "./utility-transport";
import { isBrowserImageRecoveryStage } from "../shared/browser-image-recovery-stage";
import {
  isProductionCancelCommand,
  productionUtilityProtocolVersion,
} from "./utility-transport";

export interface ProductionUtilityParentPort {
  postMessage(message: ProductionUtilityMessage): void;
  on(
    event: "message",
    listener: (event: { data: unknown }) => void,
  ): unknown;
}

export interface ProductionUtilityRuntime {
  readonly engineOptions: CreateProductionEngineOptions;
  receiveParentMessage?(message: ProductionUtilityParentMessage): boolean;
  refreshRenderTools?(): Promise<void>;
  cancel(): void;
  close(): Promise<void>;
}

export interface ProductionUtilityRuntimeContext {
  readonly signal: AbortSignal;
  postMessage(message: ProductionUtilityMessage): void;
}

export interface ProductionUtilityHostOptions {
  readonly parentPort: ProductionUtilityParentPort;
  createRuntime(
    context: ProductionUtilityRuntimeContext,
  ): Promise<ProductionUtilityRuntime>;
}

export function startProductionUtilityHost(
  options: ProductionUtilityHostOptions,
): void {
  const { parentPort } = options;
  let engine: ProductionEngine | null = null;
  let runtime: ProductionUtilityRuntime | null = null;
  let operationQueue = Promise.resolve();
  let shuttingDown = false;
  let shutdownPromise: Promise<void> | null = null;
  const lifecycleController = new AbortController();
  const eventSubscriptions = new Map<
    string,
    AsyncIterator<ProductionEvent>
  >();

  let initializationPromise: Promise<void> = Promise.resolve();
  parentPort.on("message", receiveParentMessage);
  initializationPromise = initializeProductionUtility();
  void initializationPromise;

  async function initializeProductionUtility(): Promise<void> {
    const initializedRuntime = await options.createRuntime({
      signal: lifecycleController.signal,
      postMessage: (message) => parentPort.postMessage(message),
    });
    runtime = initializedRuntime;
    if (shuttingDown) {
      initializedRuntime.cancel();
      await initializedRuntime.close().catch(() => undefined);
      return;
    }
    engine = createProductionEngine(initializedRuntime.engineOptions);
    parentPort.postMessage({
      kind: "ready",
      protocolVersion: productionUtilityProtocolVersion,
    });
  }

  function receiveParentMessage({ data }: { data: unknown }): void {
    if (!isParentMessage(data)) {
      return;
    }
    if (data.kind === "shutdown") {
      startShutdown(data.id);
      return;
    }
    if (runtime?.receiveParentMessage?.(data) === true) {
      return;
    }
    if (shuttingDown || isExternalBoundaryMessage(data)) {
      return;
    }
    if (data.kind === "subscribe") {
      startSubscription(data);
      return;
    }
    if (data.kind === "unsubscribe") {
      const iterator = eventSubscriptions.get(data.subscriptionId);
      eventSubscriptions.delete(data.subscriptionId);
      const cancellation = iterator?.return?.();
      if (cancellation !== undefined) {
        void Promise.resolve(cancellation).catch(() => undefined);
      }
      return;
    }
    if (data.kind !== "request") {
      return;
    }
    if (isProductionCancelRequest(data)) {
      void handleRequest(data).then((message) =>
        parentPort.postMessage(message),
      );
      return;
    }
    const response = operationQueue.then(() => handleRequest(data));
    operationQueue = response.then(
      () => undefined,
      () => undefined,
    );
    void response.then((message) => parentPort.postMessage(message));
  }

  function startShutdown(id: string): void {
    shuttingDown = true;
    lifecycleController.abort();
    runtime?.cancel();
    shutdownPromise ??= completeShutdown();
    void shutdownPromise.then(() => {
      try {
        parentPort.postMessage({
          kind: "shutdown-complete",
          protocolVersion: productionUtilityProtocolVersion,
          id,
        });
      } catch {
        // Parent exit is the final lifecycle boundary.
      }
    });
  }

  async function completeShutdown(): Promise<void> {
    await initializationPromise.catch(() => undefined);
    runtime?.cancel();
    await operationQueue.catch(() => undefined);
    const cancellations: Promise<unknown>[] = [];
    for (const iterator of eventSubscriptions.values()) {
      const cancellation = iterator.return?.();
      if (cancellation !== undefined) {
        cancellations.push(Promise.resolve(cancellation));
      }
    }
    eventSubscriptions.clear();
    await Promise.allSettled(cancellations);
    await runtime?.close().catch(() => undefined);
  }

  process.once("exit", () => {
    lifecycleController.abort();
    runtime?.cancel();
    void runtime?.close().catch(() => undefined);
  });

  async function handleRequest(
    request: ProductionUtilityRequest,
  ): Promise<ProductionUtilityResponse> {
    try {
      let value: unknown;
      switch (request.operation) {
        case "refresh-render-tools":
          try {
            await runtime?.refreshRenderTools?.();
            value = null;
          } catch (error) {
            throw new ProductionProblem(
              "render.tools_missing",
              "Local video rendering tools are unavailable.",
              { retryable: true, cause: error },
            );
          }
          break;
        case "execute":
          value = await requireEngine().execute(request.payload);
          break;
        case "inspect":
          value = await requireEngine().inspect(request.payload);
          break;
      }
      return {
        kind: "response",
        protocolVersion: productionUtilityProtocolVersion,
        id: request.id,
        ok: true,
        value,
      };
    } catch (error) {
      return {
        kind: "response",
        protocolVersion: productionUtilityProtocolVersion,
        id: request.id,
        ok: false,
        problem: {
          code:
            error instanceof ProductionProblem
              ? error.code
              : "engine.operation_failed",
          message: error instanceof Error ? error.message : "Unknown failure.",
          retryable:
            error instanceof ProductionProblem && error.retryable === true,
        },
      };
    }
  }

  function requireEngine(): ProductionEngine {
    if (engine === null) {
      throw new ProductionProblem(
        "engine.not_ready",
        "The Production Engine is not ready yet.",
        { retryable: true },
      );
    }
    return engine;
  }

  function startSubscription(request: ProductionUtilitySubscribe): void {
    if (eventSubscriptions.has(request.subscriptionId)) {
      return;
    }
    const iterator = requireEngine()
      .events(request.scope)
      [Symbol.asyncIterator]();
    eventSubscriptions.set(request.subscriptionId, iterator);
    void pumpSubscription(request.subscriptionId, iterator);
  }

  async function pumpSubscription(
    subscriptionId: string,
    iterator: AsyncIterator<ProductionEvent>,
  ): Promise<void> {
    try {
      while (eventSubscriptions.get(subscriptionId) === iterator) {
        const result = await iterator.next();
        if (result.done) {
          break;
        }
        parentPort.postMessage({
          kind: "event",
          protocolVersion: productionUtilityProtocolVersion,
          subscriptionId,
          event: result.value,
        });
      }
      if (eventSubscriptions.get(subscriptionId) === iterator) {
        parentPort.postMessage({
          kind: "subscription-ended",
          protocolVersion: productionUtilityProtocolVersion,
          subscriptionId,
          ok: true,
        });
      }
    } catch (error) {
      if (eventSubscriptions.get(subscriptionId) === iterator) {
        parentPort.postMessage({
          kind: "subscription-ended",
          protocolVersion: productionUtilityProtocolVersion,
          subscriptionId,
          ok: false,
          problem: {
            code:
              error instanceof ProductionProblem
                ? error.code
                : "engine.event_stream_failed",
            message: error instanceof Error ? error.message : "Unknown failure.",
          },
        });
      }
    } finally {
      if (eventSubscriptions.get(subscriptionId) === iterator) {
        eventSubscriptions.delete(subscriptionId);
      }
    }
  }
}

function isProductionCancelRequest(
  request: ProductionUtilityRequest,
): boolean {
  return (
    request.operation === "execute" &&
    isProductionCancelCommand(request.payload)
  );
}

function isExternalBoundaryMessage(
  message: ProductionUtilityParentMessage,
): boolean {
  return (
    message.kind === "batch-agent-response" ||
    message.kind === "batch-agent-close" ||
    message.kind === "narration-adapter-response" ||
    message.kind === "narration-adapter-close" ||
    message.kind === "browser-image-response" ||
    message.kind === "browser-image-parent-close" ||
    message.kind === "delivery-secret-scan-response" ||
    message.kind === "delivery-secret-scan-parent-close"
  );
}

function isParentMessage(
  value: unknown
): value is ProductionUtilityParentMessage {
  if (
    typeof value !== "object" ||
    value === null ||
    !("kind" in value) ||
    !("protocolVersion" in value) ||
    value.protocolVersion !== productionUtilityProtocolVersion
  ) {
    return false;
  }
  if (value.kind === "batch-agent-close") {
    return true;
  }
  if (value.kind === "narration-adapter-close") {
    return true;
  }
  if (value.kind === "browser-image-parent-close") {
    return Object.keys(value).length === 2;
  }
  if (value.kind === "delivery-secret-scan-parent-close") {
    return Object.keys(value).length === 2;
  }
  if (value.kind === "shutdown") {
    return "id" in value && typeof value.id === "string";
  }
  if (value.kind === "batch-agent-response") {
    return (
      "id" in value &&
      typeof value.id === "string" &&
      "ok" in value &&
      typeof value.ok === "boolean" &&
      (value.ok
        ? "value" in value
        : "problem" in value &&
          typeof value.problem === "object" &&
          value.problem !== null &&
          "code" in value.problem &&
          typeof value.problem.code === "string" &&
          "message" in value.problem &&
          typeof value.problem.message === "string")
    );
  }
  if (value.kind === "narration-adapter-response") {
    return (
      "id" in value &&
      typeof value.id === "string" &&
      "ok" in value &&
      typeof value.ok === "boolean" &&
      (value.ok
        ? "value" in value
        : "problem" in value &&
          typeof value.problem === "object" &&
          value.problem !== null &&
          "code" in value.problem &&
          typeof value.problem.code === "string" &&
          "message" in value.problem &&
          typeof value.problem.message === "string" &&
          "retryable" in value.problem &&
          typeof value.problem.retryable === "boolean")
    );
  }
  if (value.kind === "browser-image-response") {
    return (
      "id" in value &&
      typeof value.id === "string" &&
      "ok" in value &&
      typeof value.ok === "boolean" &&
      (value.ok
        ? "value" in value
        : "problem" in value &&
          typeof value.problem === "object" &&
          value.problem !== null &&
          "code" in value.problem &&
          typeof value.problem.code === "string" &&
          "message" in value.problem &&
          typeof value.problem.message === "string" &&
          "retryable" in value.problem &&
          typeof value.problem.retryable === "boolean" &&
          (!("recoveryStage" in value.problem) ||
            isBrowserImageRecoveryStage(value.problem.recoveryStage)))
    );
  }
  if (value.kind === "delivery-secret-scan-response") {
    if (!("ok" in value) || typeof value.ok !== "boolean") {
      return false;
    }
    return (
      Object.keys(value).sort().join(",") ===
        (value.ok
          ? "id,kind,ok,protocolVersion"
          : "id,kind,ok,problem,protocolVersion") &&
      "id" in value &&
      typeof value.id === "string" &&
      (value.ok ||
        ("problem" in value &&
          typeof value.problem === "object" &&
          value.problem !== null &&
          Object.keys(value.problem).sort().join(",") === "code,retryable" &&
          "code" in value.problem &&
          (value.problem.code === "delivery.secret_detected" ||
            value.problem.code === "delivery.secret_scan_failed") &&
          "retryable" in value.problem &&
          typeof value.problem.retryable === "boolean"))
    );
  }
  if (value.kind === "request") {
    return (
      "id" in value &&
      typeof value.id === "string" &&
      "operation" in value &&
      (value.operation === "execute" ||
        value.operation === "inspect" ||
        value.operation === "refresh-render-tools") &&
      "payload" in value &&
      (value.operation === "refresh-render-tools"
        ? value.payload === null
        : typeof value.payload === "object" && value.payload !== null)
    );
  }
  if (value.kind === "subscribe" || value.kind === "unsubscribe") {
    return (
      "subscriptionId" in value && typeof value.subscriptionId === "string"
    );
  }
  return false;
}
