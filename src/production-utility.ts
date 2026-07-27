import { createProductionEngine } from "./engine/create-production-engine";
import {
  ProductionProblem,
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

const engine = createProductionEngine();
let operationQueue = Promise.resolve();
const eventSubscriptions = new Map<string, AsyncIterator<ProductionEvent>>();

parentPort.on("message", ({ data }: Electron.MessageEvent) => {
  if (!isParentMessage(data)) {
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
});

const ready: ProductionUtilityMessage = {
  kind: "ready",
  protocolVersion: productionUtilityProtocolVersion
};
parentPort.postMessage(ready);

async function handleRequest(
  request: ProductionUtilityRequest
): Promise<ProductionUtilityResponse> {
  try {
    let value: unknown;
    switch (request.operation) {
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
        message: error instanceof Error ? error.message : "Unknown failure."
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
  return (
    typeof value === "object" &&
    value !== null &&
    "kind" in value &&
    (value.kind === "request" ||
      value.kind === "subscribe" ||
      value.kind === "unsubscribe") &&
    "protocolVersion" in value &&
    value.protocolVersion === productionUtilityProtocolVersion &&
    (value.kind === "request"
      ? "id" in value &&
        typeof value.id === "string" &&
        "operation" in value &&
        (value.operation === "execute" || value.operation === "inspect")
      : "subscriptionId" in value && typeof value.subscriptionId === "string")
  );
}
