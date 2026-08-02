import { EventEmitter } from "node:events";

import { beforeEach, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({ fork: vi.fn() }));

vi.mock("electron", () => ({ utilityProcess: { fork: mocks.fork } }));

import { UtilityProductionEngine } from "../../src/engine/utility-production-engine";
import { productionUtilityProtocolVersion } from "../../src/engine/utility-transport";
import { DeliverySecretScanProblem } from "../../src/shared/delivery-secret-scan";

class FakeUtilityProcess extends EventEmitter {
  readonly posted: unknown[] = [];
  killed = false;
  private packagePath: string | null = null;

  postMessage(message: unknown): void {
    this.posted.push(message);
    if (!isRecord(message) || message.kind !== "request") return;
    if (
      message.operation === "execute" &&
      isRecord(message.payload) &&
      message.payload.type === "project.open" &&
      isRecord(message.payload.input) &&
      typeof message.payload.input.packagePath === "string"
    ) {
      this.packagePath = message.payload.input.packagePath;
      this.respond(message.id, {
        commandId: message.payload.commandId,
        status: "accepted",
      });
      return;
    }
    if (
      message.operation === "execute" &&
      isRecord(message.payload) &&
      message.payload.type === "project.resume"
    ) {
      this.respond(message.id, {
        commandId: message.payload.commandId,
        status: "accepted",
      });
      return;
    }
    if (
      message.operation === "inspect" &&
      isRecord(message.payload) &&
      message.payload.type === "project.runtime_identity"
    ) {
      this.respond(message.id, {
        schemaVersion: 2,
        projectId: "project_delivery_scan",
        packagePath: this.packagePath,
        device: "1",
        inode: "2",
      });
    }
  }

  kill(): boolean {
    this.killed = true;
    return true;
  }

  private respond(id: unknown, value: unknown): void {
    if (typeof id !== "string") return;
    queueMicrotask(() =>
      this.emit("message", {
        kind: "response",
        protocolVersion: productionUtilityProtocolVersion,
        id,
        ok: true,
        value,
      }),
    );
  }
}

beforeEach(() => {
  mocks.fork.mockReset();
});

test("Main authorizes descriptor-only Delivery scans against the open Project", async () => {
  const child = new FakeUtilityProcess();
  mocks.fork.mockImplementation(() => {
    queueMicrotask(() =>
      child.emit("message", {
        kind: "ready",
        protocolVersion: productionUtilityProtocolVersion,
      }),
    );
    return child;
  });
  const scanner = {
    scan: vi.fn(async () => undefined),
  };
  const engine = new UtilityProductionEngine(
    "production-utility.js",
    undefined,
    undefined,
    undefined,
    scanner,
  );
  await engine.execute({
    type: "project.open",
    commandId: "command_open_delivery_scan",
    input: { packagePath: "/private/tmp/delivery-scan.staticcomic" },
  });
  const files = [
    {
      relativePath: "video/final.mp4",
      bytes: 42,
      sha256: "c".repeat(64),
    },
  ];

  child.emit("message", {
    kind: "delivery-secret-scan-request",
    protocolVersion: productionUtilityProtocolVersion,
    id: "scan_1",
    files,
  });

  await vi.waitFor(() => {
    expect(scanner.scan).toHaveBeenCalledWith(
      "/private/tmp/delivery-scan.staticcomic",
      files,
      expect.any(AbortSignal),
    );
    expect(child.posted).toContainEqual({
      kind: "delivery-secret-scan-response",
      protocolVersion: productionUtilityProtocolVersion,
      id: "scan_1",
      ok: true,
    });
  });
});

test("an unavailable Main scanner fails closed without transporting a secret", async () => {
  const child = new FakeUtilityProcess();
  mocks.fork.mockImplementation(() => {
    queueMicrotask(() =>
      child.emit("message", {
        kind: "ready",
        protocolVersion: productionUtilityProtocolVersion,
      }),
    );
    return child;
  });
  const scanner = {
    scan: vi.fn(async () => {
      throw new DeliverySecretScanProblem("delivery.secret_scan_failed", true);
    }),
  };
  const engine = new UtilityProductionEngine(
    "production-utility.js",
    undefined,
    undefined,
    undefined,
    scanner,
  );
  await engine.execute({
    type: "project.open",
    commandId: "command_open_delivery_scan_unavailable",
    input: { packagePath: "/private/tmp/delivery-scan.staticcomic" },
  });

  child.emit("message", {
    kind: "delivery-secret-scan-request",
    protocolVersion: productionUtilityProtocolVersion,
    id: "scan_2",
    files: [
      {
        relativePath: "project.json",
        bytes: 12,
        sha256: "d".repeat(64),
      },
    ],
  });

  await vi.waitFor(() => {
    const response = child.posted.find(
      (message) => isRecord(message) && message.id === "scan_2",
    );
    expect(response).toEqual({
      kind: "delivery-secret-scan-response",
      protocolVersion: productionUtilityProtocolVersion,
      id: "scan_2",
      ok: false,
      problem: {
        code: "delivery.secret_scan_failed",
        retryable: true,
      },
    });
    expect(JSON.stringify(response)).not.toMatch(/configured|secret_slot/u);
  });
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
