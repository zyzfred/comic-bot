import { expect, test } from "vitest";

import { assertValidEpisodeDeliverySnapshot } from "../../src/shared/delivery-api";

const episodeId = "episode_delivery_api";
const complete = {
  projectRevision: "a".repeat(64),
  timelineRevision: 2,
  episodeId,
  status: "complete",
  bundleId: `delivery_${"b".repeat(64)}`,
  bundleName: `第 1 集.delivery_${"b".repeat(12)}.staticcomic-delivery`,
  fileCount: 18,
  totalBytes: 4_096,
  verification: {
    schemasValid: true,
    filesPresent: true,
    videoPlayable: true,
    videoPropertiesMatch: true,
    secretsScanPassed: true,
  },
  warning: {
    code: "delivery.manual_padding_required",
    frames: 45,
    seconds: 1.5,
    blocking: false,
  },
  problem: null,
} as const;

test("Delivery snapshot accepts a complete verified bundle without exposing a filesystem path", () => {
  expect(assertValidEpisodeDeliverySnapshot(complete, episodeId)).toEqual(
    complete,
  );
  expect(JSON.stringify(complete)).not.toContain("packagePath");
});

test("Delivery snapshot fails closed when terminal state, verification, or warning arithmetic is inconsistent", () => {
  for (const invalid of [
    { ...complete, bundleId: null },
    {
      ...complete,
      verification: { ...complete.verification, secretsScanPassed: false },
    },
    {
      ...complete,
      warning: { ...complete.warning, seconds: 1.6 },
    },
    {
      ...complete,
      bundleName: "../交付包",
    },
  ]) {
    expect(() =>
      assertValidEpisodeDeliverySnapshot(invalid, episodeId),
    ).toThrowError(expect.objectContaining({ code: "delivery.snapshot_invalid" }));
  }
});
