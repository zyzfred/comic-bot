import { randomUUID } from "node:crypto";

import {
  assertValidDeliverySecretScanFiles,
  DeliverySecretScanProblem,
  type DeliverySecretScanner,
  type DeliverySecretScanFileDescriptor,
} from "../shared/delivery-secret-scan";
import {
  productionUtilityProtocolVersion,
  type ProductionUtilityDeliverySecretScanCancel,
  type ProductionUtilityDeliverySecretScanParentClose,
  type ProductionUtilityDeliverySecretScanRequest,
  type ProductionUtilityDeliverySecretScanResponse,
} from "./utility-transport";

type OutboundMessage =
  | ProductionUtilityDeliverySecretScanRequest
  | ProductionUtilityDeliverySecretScanCancel;

type PendingScan = {
  resolve(): void;
  reject(error: DeliverySecretScanProblem): void;
};

export class RemoteDeliverySecretScanner implements DeliverySecretScanner {
  private readonly pending = new Map<string, PendingScan>();
  private closed = false;

  constructor(private readonly postMessage: (message: OutboundMessage) => void) {}

  scan(
    untrustedFiles: readonly Readonly<DeliverySecretScanFileDescriptor>[],
  ): Promise<void> {
    if (this.closed) {
      return Promise.reject(scanUnavailable());
    }
    let files: readonly DeliverySecretScanFileDescriptor[];
    try {
      files = assertValidDeliverySecretScanFiles(untrustedFiles);
    } catch {
      return Promise.reject(scanUnavailable());
    }
    const id = randomUUID();
    return new Promise<void>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      try {
        this.postMessage({
          kind: "delivery-secret-scan-request",
          protocolVersion: productionUtilityProtocolVersion,
          id,
          files: files.map((file) => ({ ...file })),
        });
      } catch {
        this.pending.delete(id);
        reject(scanUnavailable());
      }
    });
  }

  receive(
    message:
      | ProductionUtilityDeliverySecretScanResponse
      | ProductionUtilityDeliverySecretScanParentClose,
  ): void {
    if (message.kind === "delivery-secret-scan-parent-close") {
      this.close(false);
      return;
    }
    const pending = this.pending.get(message.id);
    if (pending === undefined) return;
    this.pending.delete(message.id);
    if (message.ok) {
      pending.resolve();
      return;
    }
    pending.reject(
      new DeliverySecretScanProblem(
        message.problem.code,
        message.problem.retryable,
      ),
    );
  }

  close(notifyParent = true): void {
    if (this.closed) return;
    this.closed = true;
    for (const [id, pending] of this.pending) {
      this.pending.delete(id);
      pending.reject(scanUnavailable());
      if (notifyParent) {
        try {
          this.postMessage({
            kind: "delivery-secret-scan-cancel",
            protocolVersion: productionUtilityProtocolVersion,
            id,
          });
        } catch {
          // The closed parent boundary is already the cancellation authority.
        }
      }
    }
  }
}

function scanUnavailable(): DeliverySecretScanProblem {
  return new DeliverySecretScanProblem(
    "delivery.secret_scan_failed",
    true,
  );
}
