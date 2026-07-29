import { expect, test } from "vitest";

import {
  assertValidDeliveryManifestDocument,
  DELIVERY_CONTRACT_SHA256,
  deliveryContractSha256,
  deliveryBundleId,
  MAXIMUM_DELIVERY_MANIFEST_FILES,
  REQUIRED_DELIVERY_MANIFEST_FILE_ROLES,
  type DeliveryManifestDocument,
  type DeliveryManifestFile,
  type DeliveryManifestFileRole,
} from "../../src/shared/delivery-contract";

test("Delivery Bundle identity hashes only its production authorities and contract", () => {
  const authority = {
    projectId: "project_delivery_contract",
    episodeId: "episode_delivery_contract",
    finalTimelineSha256: "a".repeat(64),
    renderManifestSha256: "b".repeat(64),
    finalVideoSha256: "c".repeat(64),
    deliveryContractSha256: "d".repeat(64),
  };

  expect(deliveryBundleId(authority)).toBe(
    "delivery_2a67d614180e4bb45e1e8a5b78a643dac01c24a9ee79fe96da2fc0cd79e337bb",
  );
  expect(
    deliveryBundleId({
      ...authority,
      createdAt: "2099-01-01T00:00:00.000Z",
    } as typeof authority),
  ).toBe(
    "delivery_2a67d614180e4bb45e1e8a5b78a643dac01c24a9ee79fe96da2fc0cd79e337bb",
  );
  expect(deliveryContractSha256()).toBe(
    "c6154933ab791ef8d8b97b0d8d0d79bedb8bb3b3052f252bcde3d5415744c2c8",
  );
  expect(DELIVERY_CONTRACT_SHA256).toBe(deliveryContractSha256());
});

test("a complete Delivery Manifest records every inspectable production material and verification result", () => {
  const document = validDeliveryManifest();
  document.files.push(
    {
      ...deliveryFile("pronunciation_lexicon", 30),
      relativePath: "materials/pronunciation-lexicon.json",
    },
    {
      ...deliveryFile("local_reference", 31),
      relativePath: "materials/local-reference.png",
    },
    {
      ...deliveryFile("agent_skill", 32),
      relativePath: "materials/agent-skill.md",
    },
  );

  expect(assertValidDeliveryManifestDocument(document)).toBe(document);
  expect(new Set(document.files.map((file) => file.role))).toEqual(
    new Set([
      ...REQUIRED_DELIVERY_MANIFEST_FILE_ROLES,
      "pronunciation_lexicon",
      "local_reference",
      "agent_skill",
    ]),
  );
  expect(document.verification).toEqual({
    schemasValid: true,
    filesPresent: true,
    videoPlayable: true,
    videoPropertiesMatch: true,
    secretsScanPassed: true,
    checkedAt: "2026-07-29T08:00:01.000Z",
  });
});

test("Delivery Manifest paths are unique without relying on filesystem case sensitivity", () => {
  for (const [first, second] of [
    ["materials/Final.mp4", "MATERIALS/FINAL.MP4"],
    ["materials/Straße.json", "materials/STRASSE.json"],
    ["materials/Straẞe.json", "materials/STRASSE.json"],
    ["materials/οσ.json", "materials/ος.json"],
    ["materials/Ꭰ.json", "materials/ꭰ.json"],
  ]) {
    const document = validDeliveryManifest();
    document.files[0]!.relativePath = first!;
    document.files[1]!.relativePath = second!;

    expect(
      () => assertValidDeliveryManifestDocument(document),
      `${first} / ${second}`,
    ).toThrowError(
      expect.objectContaining({
        code: "delivery_manifest.semantic_invalid",
        issues: ["files.relativePath.duplicate"],
      }),
    );
  }
});

test("Delivery Manifest path identity uses default rather than Turkic case folding", () => {
  const document = validDeliveryManifest();
  document.files[0]!.relativePath = "materials/I.json";
  document.files[1]!.relativePath = "materials/ı.json";

  expect(assertValidDeliveryManifestDocument(document)).toBe(document);
});

test("Delivery Manifest never inventories itself because its checksum would be circular", () => {
  const document = validDeliveryManifest();
  document.files[0]!.relativePath = "DELIVERY-MANIFEST.JSON";

  expect(() => assertValidDeliveryManifestDocument(document)).toThrowError(
    expect.objectContaining({
      code: "delivery_manifest.semantic_invalid",
      issues: ["files.delivery_manifest"],
    }),
  );
});

test("Delivery Manifest cannot omit a material required to inspect, revise, or deliver the Episode", () => {
  const document = validDeliveryManifest();
  document.files = document.files.filter(
    (file) => file.role !== "delivery_checklist",
  );

  expect(() => assertValidDeliveryManifestDocument(document)).toThrowError(
    expect.objectContaining({
      code: "delivery_manifest.semantic_invalid",
      issues: ["files.role.missing:delivery_checklist"],
    }),
  );
});

test("Delivery Manifest has one authority file for every singleton role", () => {
  const document = validDeliveryManifest();
  document.files.push({
    ...document.files[0]!,
    relativePath: "materials/unexpected-second-final.mp4",
    sha256: "f".repeat(64),
  });

  expect(() => assertValidDeliveryManifestDocument(document)).toThrowError(
    expect.objectContaining({
      code: "delivery_manifest.semantic_invalid",
      issues: ["files.role.duplicate:final_video"],
    }),
  );
});

test("Delivery Manifest identity is bound to its final Timeline, Render Manifest, and final video files", () => {
  for (const role of [
    "final_video",
    "final_timeline",
    "render_manifest",
  ] as const) {
    const document = validDeliveryManifest();
    document.files.find((file) => file.role === role)!.sha256 = "0".repeat(64);

    expect(
      () => assertValidDeliveryManifestDocument(document),
      role,
    ).toThrowError(
      expect.objectContaining({
        code: "delivery_manifest.semantic_invalid",
        issues: ["bundleId.authority"],
      }),
    );
  }
});

test("Delivery Manifest output dimensions agree with its one Primary Aspect Ratio", () => {
  const document = validDeliveryManifest();
  document.width = 1_440;
  document.height = 2_560;

  expect(() => assertValidDeliveryManifestDocument(document)).toThrowError(
    expect.objectContaining({
      code: "delivery_manifest.semantic_invalid",
      issues: ["output.primaryAspectRatio"],
    }),
  );
});

test("Delivery Manifest accepts only canonical POSIX paths inside the bundle", () => {
  for (const relativePath of [
    "/private/final.mp4",
    "C:/Users/creator/final.mp4",
    "materials/../final.mp4",
    "materials\\final.mp4",
    "materials//final.mp4",
    "materials/",
    "./materials/final.mp4",
  ]) {
    const document = validDeliveryManifest();
    document.files[0]!.relativePath = relativePath;

    expect(
      () => assertValidDeliveryManifestDocument(document),
      relativePath,
    ).toThrowError(
      expect.objectContaining({ code: "delivery_manifest.schema_invalid" }),
    );
  }
});

test("Manual Padding is recorded as one exact non-blocking frame warning", () => {
  const document = validDeliveryManifest();
  document.warnings = [
    {
      code: "manual_padding_required",
      messageKey: "delivery.warning.manualPadding",
      blocking: false,
      valueFrames: 8_700,
    },
  ];
  expect(assertValidDeliveryManifestDocument(document)).toBe(document);

  for (const invalidWarning of [
    {
      code: "manual_padding_required",
      messageKey: "delivery.warning.manualPadding",
      blocking: true,
      valueFrames: 8_700,
    },
    {
      code: "manual_padding_required",
      messageKey: "delivery.warning.manualPadding",
      blocking: false,
      valueFrames: 0,
    },
    {
      code: "manual_padding_required",
      messageKey: "delivery.warning.manualPadding",
      blocking: false,
    },
  ]) {
    const invalid = validDeliveryManifest() as unknown as {
      warnings: unknown[];
    };
    invalid.warnings = [invalidWarning];
    expect(() => assertValidDeliveryManifestDocument(invalid)).toThrowError(
      expect.objectContaining({ code: "delivery_manifest.schema_invalid" }),
    );
  }
});

test("Delivery warnings cannot repeat the same condition", () => {
  const document = validDeliveryManifest();
  document.warnings = [
    {
      code: "manual_padding_required",
      messageKey: "delivery.warning.manualPadding",
      blocking: false,
      valueFrames: 8_700,
    },
    {
      code: "manual_padding_required",
      messageKey: "delivery.warning.manualPadding",
      blocking: false,
      valueFrames: 8_700,
    },
  ];

  expect(() => assertValidDeliveryManifestDocument(document)).toThrowError(
    expect.objectContaining({
      code: "delivery_manifest.semantic_invalid",
      issues: ["warnings.code.duplicate"],
    }),
  );
});

test("a published Delivery Manifest accepts only successful verification results", () => {
  for (const field of [
    "schemasValid",
    "filesPresent",
    "videoPlayable",
    "videoPropertiesMatch",
    "secretsScanPassed",
  ] as const) {
    const document = validDeliveryManifest();
    document.verification[field] = false;

    expect(
      () => assertValidDeliveryManifestDocument(document),
      field,
    ).toThrowError(
      expect.objectContaining({
        code: "delivery_manifest.semantic_invalid",
        issues: [`verification.failed:${field}`],
      }),
    );
  }
});

test("Delivery Manifest rejects an oversized inventory before validating every entry", () => {
  const document = validDeliveryManifest();
  document.files = new Array(MAXIMUM_DELIVERY_MANIFEST_FILES + 1).fill(
    document.files[0],
  ) as DeliveryManifestFile[];

  expect(() => assertValidDeliveryManifestDocument(document)).toThrowError(
    expect.objectContaining({
      code: "delivery_manifest.resource_limit",
      issues: ["files"],
    }),
  );
});

function validDeliveryManifest(): DeliveryManifestDocument {
  const roles: DeliveryManifestFileRole[] = [
    ...REQUIRED_DELIVERY_MANIFEST_FILE_ROLES,
  ];
  const files = roles.map((role, index) => deliveryFile(role, index + 1));
  const sha256For = (role: DeliveryManifestFileRole): string =>
    files.find((file) => file.role === role)!.sha256;
  return {
    schemaVersion: 1,
    bundleId: deliveryBundleId({
      projectId: "project_delivery_contract",
      episodeId: "episode_delivery_contract",
      finalTimelineSha256: sha256For("final_timeline"),
      renderManifestSha256: sha256For("render_manifest"),
      finalVideoSha256: sha256For("final_video"),
      deliveryContractSha256: DELIVERY_CONTRACT_SHA256,
    }),
    projectId: "project_delivery_contract",
    episodeId: "episode_delivery_contract",
    createdAt: "2026-07-29T08:00:00.000Z",
    primaryAspectRatio: "16:9",
    width: 2_560,
    height: 1_440,
    fps: 30,
    durationFrames: 9_000,
    files,
    warnings: [],
    verification: {
      schemasValid: true,
      filesPresent: true,
      videoPlayable: true,
      videoPropertiesMatch: true,
      secretsScanPassed: true,
      checkedAt: "2026-07-29T08:00:01.000Z",
    },
  };
}

function deliveryFile(
  role: DeliveryManifestFileRole,
  ordinal: number,
): DeliveryManifestFile {
  const extension = role === "final_video" ? "mp4" : "json";
  const mediaType = role === "final_video" ? "video/mp4" : "application/json";
  return {
    role,
    relativePath: `materials/${String(ordinal).padStart(2, "0")}-${role}.${extension}`,
    sha256: ordinal.toString(16).repeat(64).slice(0, 64),
    mediaType,
    bytes: ordinal,
  };
}
