import { expect, test, vi } from "vitest";

import { RemoteDeliverySecretScanner } from "../../src/engine/remote-delivery-secret-scanner";
import { productionUtilityProtocolVersion } from "../../src/engine/utility-transport";

test("the Utility requests a Main-owned Delivery scan with descriptors only", async () => {
  const postMessage = vi.fn();
  const scanner = new RemoteDeliverySecretScanner(postMessage);
  const files = [
    {
      relativePath: "renders/final.mp4",
      bytes: 24,
      sha256: "a".repeat(64),
    },
  ];

  const pending = scanner.scan(files);
  const request = postMessage.mock.calls[0]![0] as {
    id: string;
  };
  expect(request).toEqual({
    kind: "delivery-secret-scan-request",
    protocolVersion: productionUtilityProtocolVersion,
    id: expect.any(String),
    files,
  });
  expect(JSON.stringify(request)).not.toMatch(
    /secret_slot|configured-delivery-secret|packagePath/u,
  );

  scanner.receive({
    kind: "delivery-secret-scan-response",
    protocolVersion: productionUtilityProtocolVersion,
    id: request.id,
    ok: true,
  });
  await expect(pending).resolves.toBeUndefined();
});

test("the Utility maps a Main scanner outage to a bounded Delivery problem", async () => {
  const postMessage = vi.fn();
  const scanner = new RemoteDeliverySecretScanner(postMessage);
  const pending = scanner.scan([
    {
      relativePath: "project.json",
      bytes: 12,
      sha256: "b".repeat(64),
    },
  ]);
  const request = postMessage.mock.calls[0]![0] as { id: string };

  scanner.receive({
    kind: "delivery-secret-scan-response",
    protocolVersion: productionUtilityProtocolVersion,
    id: request.id,
    ok: false,
    problem: {
      code: "delivery.secret_scan_failed",
      retryable: true,
    },
  });

  await expect(pending).rejects.toMatchObject({
    code: "delivery.secret_scan_failed",
    retryable: true,
  });
});
