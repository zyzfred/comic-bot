import { createProductionEngine } from "./engine/create-production-engine";
import { RemoteBatchAgentRunner } from "./engine/remote-batch-agent-runner";
import { RemoteNarrationAdapter } from "./narration/remote-narration-adapter";
import { RemoteBrowserImageGenerator } from "./images/remote-browser-image-generator";
import { RemoteDeliverySecretScanner } from "./engine/remote-delivery-secret-scanner";
import { LocalBgmAdapter } from "./bgm/local-bgm-adapter";
import { LocalFfmpegRenderAdapter } from "./render/local-ffmpeg-render-adapter";
import { RefreshableRenderAdapter } from "./render/refreshable-render-adapter";
import {
  ProductionProblem,
  type ProductionEngine,
  type ProductionEvent
} from "./engine/production-engine";
import type {
  ProductionUtilityMessage,
  ProductionUtilityParentMessage,
  ProductionUtilityRequest,
  ProductionUtilityResponse,
  ProductionUtilitySubscribe
} from "./engine/utility-transport";
import { productionUtilityProtocolVersion } from "./engine/utility-transport";

const parentPort = process.parentPort;

if (parentPort === undefined) {
  throw new Error("The Production Engine must run as an Electron utility process.");
}

const batchAgentRunner = new RemoteBatchAgentRunner((message) =>
  parentPort.postMessage(message)
);
const narrationAdapter = new RemoteNarrationAdapter((message) =>
  parentPort.postMessage(message)
);
const browserImageGenerator = new RemoteBrowserImageGenerator((message) =>
  parentPort.postMessage(message)
);
const deliverySecretScanner = new RemoteDeliverySecretScanner((message) =>
  parentPort.postMessage(message)
);
let engine: ProductionEngine;
let bgmAdapter: LocalBgmAdapter | null = null;
const renderAdapter = new RefreshableRenderAdapter();
let operationQueue = Promise.resolve();
let shuttingDown = false;
let shutdownPromise: Promise<void> | null = null;
const bgmDiscoveryController = new AbortController();
const renderDiscoveryController = new AbortController();
const eventSubscriptions = new Map<string, AsyncIterator<ProductionEvent>>();

let initializationPromise: Promise<void> = Promise.resolve();
parentPort.on("message", receiveParentMessage);
initializationPromise = initializeProductionUtility();
void initializationPromise;

async function initializeProductionUtility(): Promise<void> {
  const renderDiscovery = LocalFfmpegRenderAdapter.discover({
    preflightTimeoutMs: 3_000,
    signal: renderDiscoveryController.signal,
  }).catch(() => null);
  let discoveredAdapter: LocalBgmAdapter;
  try {
    discoveredAdapter = await LocalBgmAdapter.discover({
      preflightTimeoutMs: 3_000,
      signal: bgmDiscoveryController.signal
    });
  } catch {
    if (shuttingDown) {
      return;
    }
    // PCM WAV remains available without external tools. Compressed inputs
    // surface bgm.tools_missing through the persisted P80 setup wait.
    discoveredAdapter = new LocalBgmAdapter();
  }
  const discoveredRenderAdapter = await renderDiscovery;
  if (shuttingDown) {
    discoveredAdapter.cancel();
    discoveredRenderAdapter?.cancel();
    return;
  }
  bgmAdapter = discoveredAdapter;
  if (discoveredRenderAdapter !== null) {
    renderAdapter.replace(discoveredRenderAdapter);
  }
  engine = createProductionEngine({
    agentRunner: batchAgentRunner,
    narrationAdapter,
    bgmAdapter,
    browserImageGenerator,
    renderAdapter,
    deliverySecretScanner,
  });
  const ready: ProductionUtilityMessage = {
    kind: "ready",
    protocolVersion: productionUtilityProtocolVersion
  };
  parentPort.postMessage(ready);
}

function receiveParentMessage({ data }: Electron.MessageEvent): void {
  if (!isParentMessage(data)) {
    return;
  }
  if (data.kind === "batch-agent-response") {
    batchAgentRunner.receive(data);
    return;
  }
  if (data.kind === "batch-agent-close") {
    batchAgentRunner.close();
    return;
  }
  if (data.kind === "narration-adapter-response") {
    narrationAdapter.receive(data);
    return;
  }
  if (
    data.kind === "browser-image-response" ||
    data.kind === "browser-image-parent-close"
  ) {
    browserImageGenerator.receive(data);
    return;
  }
  if (
    data.kind === "delivery-secret-scan-response" ||
    data.kind === "delivery-secret-scan-parent-close"
  ) {
    deliverySecretScanner.receive(data);
    return;
  }
  if (data.kind === "shutdown") {
    startShutdown(data.id);
    return;
  }
  if (shuttingDown) {
    return;
  }
  if (data.kind === "narration-adapter-close") {
    narrationAdapter.close();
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
  const response = operationQueue.then(() => handleRequest(data));
  operationQueue = response.then(
    () => undefined,
    () => undefined
  );
  void response.then((message) => parentPort.postMessage(message));
}

function startShutdown(id: string): void {
  shuttingDown = true;
  bgmDiscoveryController.abort();
  renderDiscoveryController.abort();
  bgmAdapter?.cancel();
  renderAdapter.cancel();
  batchAgentRunner.close();
  narrationAdapter.close();
  browserImageGenerator.receive({
    kind: "browser-image-parent-close",
    protocolVersion: productionUtilityProtocolVersion,
  });
  deliverySecretScanner.receive({
    kind: "delivery-secret-scan-parent-close",
    protocolVersion: productionUtilityProtocolVersion,
  });
  shutdownPromise ??= completeShutdown();
  void shutdownPromise.then(() => {
    try {
      parentPort.postMessage({
        kind: "shutdown-complete",
        protocolVersion: productionUtilityProtocolVersion,
        id
      } satisfies ProductionUtilityMessage);
    } catch {
      // Parent exit is the final lifecycle boundary.
    }
  });
}

async function completeShutdown(): Promise<void> {
  await initializationPromise.catch(() => undefined);
  bgmAdapter?.cancel();
  renderAdapter.cancel();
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
  batchAgentRunner.close();
  narrationAdapter.close();
  deliverySecretScanner.close();
  await browserImageGenerator.close().catch(() => undefined);
}

process.once("exit", () => {
  bgmDiscoveryController.abort();
  renderDiscoveryController.abort();
  bgmAdapter?.cancel();
  renderAdapter?.cancel();
  batchAgentRunner.close();
  narrationAdapter.close();
  deliverySecretScanner.close();
  void browserImageGenerator.close().catch(() => undefined);
});

async function handleRequest(
  request: ProductionUtilityRequest
): Promise<ProductionUtilityResponse> {
  try {
    let value: unknown;
    switch (request.operation) {
      case "refresh-render-tools":
        try {
          if (!renderAdapter.available) {
            renderAdapter.replace(
              await LocalFfmpegRenderAdapter.discover({
                preflightTimeoutMs: 3_000,
                signal: renderDiscoveryController.signal,
              }),
            );
          }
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
        value = await engine.execute(request.payload);
        break;
      case "inspect":
        value = await engine.inspect(request.payload);
        break;
    }
    return {
      kind: "response",
      protocolVersion: productionUtilityProtocolVersion,
      id: request.id,
      ok: true,
      value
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
          error instanceof ProductionProblem && error.retryable === true
      }
    };
  }
}

function startSubscription(request: ProductionUtilitySubscribe): void {
  if (eventSubscriptions.has(request.subscriptionId)) {
    return;
  }
  const iterator = engine.events(request.scope)[Symbol.asyncIterator]();
  eventSubscriptions.set(request.subscriptionId, iterator);
  void pumpSubscription(request.subscriptionId, iterator);
}

async function pumpSubscription(
  subscriptionId: string,
  iterator: AsyncIterator<ProductionEvent>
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
        event: result.value
      } satisfies ProductionUtilityMessage);
    }
    if (eventSubscriptions.get(subscriptionId) === iterator) {
      parentPort.postMessage({
        kind: "subscription-ended",
        protocolVersion: productionUtilityProtocolVersion,
        subscriptionId,
        ok: true
      } satisfies ProductionUtilityMessage);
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
          message: error instanceof Error ? error.message : "Unknown failure."
        }
      } satisfies ProductionUtilityMessage);
    }
  } finally {
    if (eventSubscriptions.get(subscriptionId) === iterator) {
      eventSubscriptions.delete(subscriptionId);
    }
  }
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
          typeof value.problem.retryable === "boolean")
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
