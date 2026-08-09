import { createHash } from "node:crypto";
import {
  lstat,
  link,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, test } from "vitest";

import {
  DeliveryBundleStore,
  inspectDeliverySourceFile,
} from "../../src/project-store/delivery-bundle-store";
import {
  DELIVERY_CONTRACT_SHA256,
  REQUIRED_DELIVERY_MANIFEST_FILE_ROLES,
  deliveryBundleId,
} from "../../src/shared/delivery-contract";
import type {
  DeliveryManifestFile,
  DeliveryManifestFileRole,
} from "../../src/shared/delivery-contract";

const temporaryRoots: string[] = [];
const finderDesktopServicesStoreFixture = Buffer.from(
  "00000001427564310000100000000800",
  "hex",
);

afterEach(async () => {
  await Promise.all(
    temporaryRoots
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

test("exports only the declared Project files and publishes one complete Delivery Bundle", async () => {
  const packagePath = await createProjectPackage();
  const fixture = await createRequiredBundleFiles(packagePath);
  await createSourceFile(
    packagePath,
    "project.json",
    Buffer.from('{"privateNote":"must not be inferred"}\n', "utf8"),
  );
  const manifest = deliveryManifest(fixture.files);

  const result = await new DeliveryBundleStore().exportBundle({
    packagePath,
    bundleRelativePath: "delivery/episode_one-fixture",
    manifest,
    entries: fixture.entries,
  });

  expect(result).toEqual({
    bundleRelativePath: "delivery/episode_one-fixture",
    status: "created",
  });
  await expect(
    readFile(join(packagePath, "delivery/episode_one-fixture/视频/成片.mp4")),
  ).resolves.toEqual(fixture.bytesByRole.get("final_video"));
  await expect(
    readFile(join(packagePath, "delivery/episode_one-fixture/字幕/成片.srt")),
  ).resolves.toEqual(fixture.bytesByRole.get("srt"));
  const persistedManifest = JSON.parse(
    await readFile(
      join(
        packagePath,
        "delivery/episode_one-fixture/delivery-manifest.json",
      ),
      "utf8",
    ),
  ) as { files: unknown[] };
  expect(persistedManifest).toEqual({
    ...manifest,
    files: [...manifest.files].sort((left, right) =>
      left.relativePath < right.relativePath
        ? -1
        : left.relativePath > right.relativePath
          ? 1
          : 0,
    ),
  });
  expect(persistedManifest.files).toHaveLength(
    REQUIRED_DELIVERY_MANIFEST_FILE_ROLES.length,
  );
  await expect(
    readFile(join(packagePath, "delivery/episode_one-fixture/project.json")),
  ).rejects.toMatchObject({ code: "ENOENT" });
  await expect(
    lstat(join(packagePath, "delivery/episode_one-fixture/视频/成片.mp4")),
  ).resolves.toMatchObject({ nlink: 1 });
});

test("reuses an already complete identical Bundle without reading Project sources again", async () => {
  const packagePath = await createProjectPackage();
  const fixture = await createRequiredBundleFiles(packagePath);
  const request = {
    packagePath,
    bundleRelativePath: "delivery/episode_one-idempotent",
    manifest: deliveryManifest(fixture.files),
    entries: fixture.entries,
  };
  const store = new DeliveryBundleStore();
  await expect(store.exportBundle(request)).resolves.toMatchObject({
    status: "created",
  });
  await rm(join(packagePath, "fixtures"), { recursive: true });

  await expect(store.exportBundle(request)).resolves.toEqual({
    bundleRelativePath: "delivery/episode_one-idempotent",
    status: "reused",
  });
  await expect(
    readFile(join(packagePath, "delivery/episode_one-idempotent/视频/成片.mp4")),
  ).resolves.toEqual(fixture.bytesByRole.get("final_video"));
});

test("reuses a complete Bundle with authentic Finder metadata but rejects a same-name impostor", async () => {
  const packagePath = await createProjectPackage();
  const fixture = await createRequiredBundleFiles(packagePath);
  const request = {
    packagePath,
    bundleRelativePath: "delivery/episode_one-finder-metadata",
    manifest: deliveryManifest(fixture.files),
    entries: fixture.entries,
  };
  const store = new DeliveryBundleStore();
  await store.exportBundle(request);
  const bundlePath = join(packagePath, request.bundleRelativePath);
  await writeFile(
    join(bundlePath, ".DS_Store"),
    finderDesktopServicesStoreFixture,
  );
  await writeFile(
    join(bundlePath, "视频", ".DS_Store"),
    finderDesktopServicesStoreFixture,
  );

  await expect(store.exportBundle(request)).resolves.toMatchObject({
    status: "reused",
  });

  await writeFile(join(bundlePath, ".DS_Store"), "not Finder metadata", {
    mode: 0o600,
  });
  await expect(store.exportBundle(request)).rejects.toMatchObject({
    code: "delivery_bundle.conflict",
  });
});

test("reports a conflict instead of reusing or overwriting a same-name Bundle with extra content", async () => {
  const packagePath = await createProjectPackage();
  const fixture = await createRequiredBundleFiles(packagePath);
  const request = {
    packagePath,
    bundleRelativePath: "delivery/episode_one-conflict",
    manifest: deliveryManifest(fixture.files),
    entries: fixture.entries,
  };
  const store = new DeliveryBundleStore();
  await store.exportBundle(request);
  const bundlePath = join(packagePath, request.bundleRelativePath);
  const unexpectedPath = join(bundlePath, "unexpected.txt");
  await writeFile(unexpectedPath, "must survive a rejected export", {
    mode: 0o600,
  });

  await expect(store.exportBundle(request)).rejects.toMatchObject({
    code: "delivery_bundle.conflict",
  });
  await expect(readFile(unexpectedPath, "utf8")).resolves.toBe(
    "must survive a rejected export",
  );
  await expect(
    readFile(join(bundlePath, "视频/成片.mp4")),
  ).resolves.toEqual(fixture.bytesByRole.get("final_video"));
});

test("rejects a declared source whose parent escapes the Project through a symbolic link", async () => {
  const packagePath = await createProjectPackage();
  const outsidePath = await mkdtemp(
    join(tmpdir(), "static-comic-delivery-outside-"),
  );
  temporaryRoots.push(outsidePath);
  const fixture = await createRequiredBundleFiles(packagePath);
  const finalVideoEntry = fixture.entries.find(
    (entry) => entry.file.role === "final_video",
  )!;
  await writeFile(
    join(outsidePath, "final.mp4"),
    fixture.bytesByRole.get("final_video")!,
    { mode: 0o600 },
  );
  await symlink(outsidePath, join(packagePath, "escaped-source"), "dir");
  const entries = fixture.entries.map((entry) =>
    entry === finalVideoEntry
      ? { ...entry, sourceRelativePath: "escaped-source/final.mp4" }
      : entry,
  );

  await expect(
    new DeliveryBundleStore().exportBundle({
      packagePath,
      bundleRelativePath: "delivery/episode_one-no-escape",
      manifest: deliveryManifest(fixture.files),
      entries,
    }),
  ).rejects.toMatchObject({ code: "delivery_bundle.source_invalid" });
  await expect(
    lstat(join(packagePath, "delivery/episode_one-no-escape")),
  ).rejects.toMatchObject({ code: "ENOENT" });
});

test("rejects a Project parent-directory link swap during a bounded copy and leaves no visible half-Bundle", async () => {
  const packagePath = await createProjectPackage();
  const fixture = await createRequiredBundleFiles(packagePath);
  const fixturesPath = join(packagePath, "fixtures");
  const retainedFixturesPath = join(packagePath, "fixtures-retained");
  let swapped = false;
  const store = new DeliveryBundleStore({
    async beforeSourcePathVerification(sourceRelativePath) {
      if (swapped || sourceRelativePath !== "fixtures/final_video.source") {
        return;
      }
      swapped = true;
      await rename(fixturesPath, retainedFixturesPath);
      await symlink(retainedFixturesPath, fixturesPath, "dir");
    },
  });

  await expect(
    store.exportBundle({
      packagePath,
      bundleRelativePath: "delivery/episode_one-source-race",
      manifest: deliveryManifest(fixture.files),
      entries: fixture.entries,
    }),
  ).rejects.toMatchObject({ code: "delivery_bundle.source_invalid" });
  expect(swapped).toBe(true);
  await expect(
    lstat(join(packagePath, "delivery/episode_one-source-race")),
  ).rejects.toMatchObject({ code: "ENOENT" });
  await expect(
    readFile(join(retainedFixturesPath, "final_video.source")),
  ).resolves.toEqual(fixture.bytesByRole.get("final_video"));
});

test("rejects a staging parent-directory link swap before atomic publication", async () => {
  const packagePath = await createProjectPackage();
  const fixture = await createRequiredBundleFiles(packagePath);
  let swapped = false;
  const store = new DeliveryBundleStore({
    async beforeSourcePathVerification(sourceRelativePath) {
      if (swapped || sourceRelativePath !== "fixtures/final_video.source") {
        return;
      }
      swapped = true;
      const deliveryPath = join(packagePath, "delivery");
      const stageName = (await readdir(deliveryPath)).find((name) =>
        name.startsWith(".delivery-bundle-stage-"),
      )!;
      const stagePath = join(deliveryPath, stageName);
      const videoDirectory = join(stagePath, "视频");
      const retainedDirectory = join(stagePath, "视频-retained");
      await rename(videoDirectory, retainedDirectory);
      await symlink(retainedDirectory, videoDirectory, "dir");
    },
  });

  await expect(
    store.exportBundle({
      packagePath,
      bundleRelativePath: "delivery/episode_one-stage-race",
      manifest: deliveryManifest(fixture.files),
      entries: fixture.entries,
    }),
  ).rejects.toMatchObject({ code: "delivery_bundle.destination_invalid" });
  expect(swapped).toBe(true);
  await expect(
    lstat(join(packagePath, "delivery/episode_one-stage-race")),
  ).rejects.toMatchObject({ code: "ENOENT" });
});

test("never opens a Bundle destination through a stage root swapped before the native open", async () => {
  const packagePath = await createProjectPackage();
  const outsidePath = await mkdtemp(
    join(tmpdir(), "static-comic-delivery-destination-outside-"),
  );
  temporaryRoots.push(outsidePath);
  const fixture = await createRequiredBundleFiles(packagePath);
  const target = fixture.entries
    .map(({ file }) => file.relativePath)
    .sort()
    .find((relativePath) => relativePath.includes("/"))!;
  let swapped = false;
  const store = new DeliveryBundleStore({
    async beforeDestinationFileOpen(destinationRelativePath) {
      if (swapped || destinationRelativePath !== target) return;
      swapped = true;
      const deliveryPath = join(packagePath, "delivery");
      const stageName = (await readdir(deliveryPath)).find((name) =>
        name.startsWith(".delivery-bundle-stage-"),
      )!;
      const stagePath = join(deliveryPath, stageName);
      await rename(stagePath, `${stagePath}-retained`);
      await symlink(outsidePath, stagePath, "dir");
    },
  });

  await expect(
    store.exportBundle({
      packagePath,
      bundleRelativePath: "delivery/episode_one-preopen-race",
      manifest: deliveryManifest(fixture.files),
      entries: fixture.entries,
    }),
  ).rejects.toMatchObject({ code: "delivery_bundle.destination_invalid" });
  expect(swapped).toBe(true);
  await expect(readdir(outsidePath)).resolves.toEqual([]);
});

test("orphan recovery stays bound to its opened Delivery directory when the path is swapped", async () => {
  const packagePath = await createProjectPackage();
  const outsidePath = await mkdtemp(
    join(tmpdir(), "static-comic-delivery-recovery-outside-"),
  );
  temporaryRoots.push(outsidePath);
  const orphanName =
    ".delivery-bundle-stage-00000000-0000-4000-8000-000000000012";
  const deliveryPath = join(packagePath, "delivery");
  await mkdir(join(deliveryPath, orphanName, "partial"), { recursive: true });
  await writeFile(
    join(deliveryPath, orphanName, "partial/material.bin"),
    "owned partial",
  );
  await mkdir(join(outsidePath, orphanName, "precious"), { recursive: true });
  const outsideMaterial = join(
    outsidePath,
    orphanName,
    "precious/material.bin",
  );
  await writeFile(outsideMaterial, "must survive");
  let swapped = false;
  const store = new DeliveryBundleStore({
    async beforeOrphanStageRecovery() {
      swapped = true;
      await rename(deliveryPath, `${deliveryPath}-retained`);
      await symlink(outsidePath, deliveryPath, "dir");
    },
  });

  await expect(store.recoverOrphanStages(packagePath)).rejects.toMatchObject({
    code: "delivery_bundle.destination_invalid",
  });
  expect(swapped).toBe(true);
  await expect(readFile(outsideMaterial, "utf8")).resolves.toBe(
    "must survive",
  );
  await expect(
    lstat(join(`${deliveryPath}-retained`, orphanName)),
  ).rejects.toMatchObject({ code: "ENOENT" });
});

test("does not overwrite a same-name destination that appears at the publication boundary", async () => {
  const packagePath = await createProjectPackage();
  const fixture = await createRequiredBundleFiles(packagePath);
  const bundleRelativePath = "delivery/episode_one-publish-race";
  const bundlePath = join(packagePath, bundleRelativePath);
  let competingIdentity: { dev: bigint; ino: bigint } | undefined;
  const store = new DeliveryBundleStore({
    async beforePublish(relativePath) {
      expect(relativePath).toBe(bundleRelativePath);
      await mkdir(bundlePath);
      const metadata = await lstat(bundlePath, { bigint: true });
      competingIdentity = { dev: metadata.dev, ino: metadata.ino };
    },
  });

  await expect(
    store.exportBundle({
      packagePath,
      bundleRelativePath,
      manifest: deliveryManifest(fixture.files),
      entries: fixture.entries,
    }),
  ).rejects.toMatchObject({ code: "delivery_bundle.conflict" });
  const surviving = await lstat(bundlePath, { bigint: true });
  expect({ dev: surviving.dev, ino: surviving.ino }).toEqual(
    competingIdentity,
  );
});

test("atomically retains a bounded orphan Bundle stage without deleting its evidence", async () => {
  const packagePath = await createProjectPackage();
  const fixture = await createRequiredBundleFiles(packagePath);
  const orphanName =
    ".delivery-bundle-stage-00000000-0000-4000-8000-000000000012";
  const orphanPath = join(packagePath, "delivery", orphanName);
  await mkdir(join(orphanPath, "partial"), { recursive: true });
  await writeFile(join(orphanPath, "partial/material.bin"), "partial");

  await expect(
    new DeliveryBundleStore().exportBundle({
      packagePath,
      bundleRelativePath: "delivery/episode_one-after-crash",
      manifest: deliveryManifest(fixture.files),
      entries: fixture.entries,
    }),
  ).resolves.toMatchObject({ status: "created" });
  await expect(lstat(orphanPath)).rejects.toMatchObject({ code: "ENOENT" });
  await expect(
    readFile(
      join(
        packagePath,
        "delivery",
        ".delivery-bundle-retained-00000000-0000-4000-8000-000000000012",
        "partial/material.bin",
      ),
      "utf8",
    ),
  ).resolves.toBe("partial");
  expect(
    (await readdir(join(packagePath, "delivery"))).filter((name) =>
      name.startsWith(".delivery-bundle-stage-"),
    ),
  ).toEqual([]);
});

test("retains every bounded orphan found in one recovery scan", async () => {
  const packagePath = await createProjectPackage();
  const orphanIds = [
    "00000000-0000-4000-8000-000000000021",
    "00000000-0000-4000-8000-000000000022",
    "00000000-0000-4000-8000-000000000023",
  ];
  for (const orphanId of orphanIds) {
    const orphanPath = join(
      packagePath,
      "delivery",
      `.delivery-bundle-stage-${orphanId}`,
    );
    await mkdir(orphanPath);
    await writeFile(join(orphanPath, "partial.bin"), orphanId);
  }

  await new DeliveryBundleStore().recoverOrphanStages(packagePath);

  const names = await readdir(join(packagePath, "delivery"));
  expect(
    names.filter((name) => name.startsWith(".delivery-bundle-stage-")),
  ).toEqual([]);
  expect(
    names
      .filter((name) => name.startsWith(".delivery-bundle-retained-"))
      .sort(),
  ).toEqual(
    orphanIds.map((id) => `.delivery-bundle-retained-${id}`).sort(),
  );
});

test("serializes recovery and export for one Delivery root so an active stage is never recovered", async () => {
  const packagePath = await createProjectPackage();
  const fixture = await createRequiredBundleFiles(packagePath);
  let announceFirstStage!: () => void;
  let releaseFirstStage!: () => void;
  const firstStage = new Promise<void>((resolve) => {
    announceFirstStage = resolve;
  });
  const firstRelease = new Promise<void>((resolve) => {
    releaseFirstStage = resolve;
  });
  let firstPaused = false;
  let secondEntered = false;
  const firstStore = new DeliveryBundleStore({
    async beforeDestinationFileOpen() {
      if (firstPaused) return;
      firstPaused = true;
      announceFirstStage();
      await firstRelease;
    },
  });
  const secondStore = new DeliveryBundleStore({
    beforeOrphanStageRecovery() {
      secondEntered = true;
    },
  });
  const manifest = deliveryManifest(fixture.files);

  const first = firstStore.exportBundle({
    packagePath,
    bundleRelativePath: "delivery/episode_one-concurrent-a",
    manifest,
    entries: fixture.entries,
  });
  await firstStage;
  const second = secondStore.exportBundle({
    packagePath,
    bundleRelativePath: "delivery/episode_one-concurrent-b",
    manifest,
    entries: fixture.entries,
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(secondEntered).toBe(false);
  releaseFirstStage();

  await expect(Promise.all([first, second])).resolves.toEqual([
    {
      bundleRelativePath: "delivery/episode_one-concurrent-a",
      status: "created",
    },
    {
      bundleRelativePath: "delivery/episode_one-concurrent-b",
      status: "created",
    },
  ]);
  expect(secondEntered).toBe(true);
  expect(
    (await readdir(join(packagePath, "delivery"))).filter((name) =>
      name.startsWith(".delivery-bundle-retained-"),
    ),
  ).toEqual([]);
});

test("rejects a real destination-directory replacement instead of adopting it for a later file", async () => {
  const packagePath = await createProjectPackage();
  const outsideContainer = await mkdtemp(
    join(tmpdir(), "static-comic-delivery-real-directory-outside-"),
  );
  temporaryRoots.push(outsideContainer);
  const replacement = join(outsideContainer, "replacement");
  await mkdir(replacement);
  await writeFile(join(replacement, "must-survive.txt"), "must survive");
  const fixture = await createRequiredBundleFiles(packagePath);
  let materialVisitCount = 0;
  let swapped = false;
  const store = new DeliveryBundleStore({
    async beforeDestinationFileOpen(relativePath) {
      if (!relativePath.startsWith("材料/")) return;
      materialVisitCount += 1;
      if (materialVisitCount !== 2) return;
      swapped = true;
      const deliveryPath = join(packagePath, "delivery");
      const stageName = (await readdir(deliveryPath)).find((name) =>
        name.startsWith(".delivery-bundle-stage-"),
      )!;
      const materialPath = join(deliveryPath, stageName, "材料");
      await rename(materialPath, join(outsideContainer, "owned-material"));
      await rename(replacement, materialPath);
    },
  });

  await expect(
    store.exportBundle({
      packagePath,
      bundleRelativePath: "delivery/episode_one-real-directory-race",
      manifest: deliveryManifest(fixture.files),
      entries: fixture.entries,
    }),
  ).rejects.toMatchObject({ code: "delivery_bundle.destination_invalid" });
  expect(swapped).toBe(true);
  const retainedName = (await readdir(join(packagePath, "delivery"))).find(
    (name) => name.startsWith(".delivery-bundle-retained-"),
  )!;
  await expect(
    readdir(join(packagePath, "delivery", retainedName, "材料")),
  ).resolves.toEqual(["must-survive.txt"]);
});

test("does not report success when a published Bundle changes before its postcondition", async () => {
  const packagePath = await createProjectPackage();
  const fixture = await createRequiredBundleFiles(packagePath);
  const bundleRelativePath = "delivery/episode_one-post-publish-race";
  const store = new DeliveryBundleStore({
    async afterPublish(relativePath) {
      expect(relativePath).toBe(bundleRelativePath);
      await writeFile(
        join(packagePath, bundleRelativePath, "视频/成片.mp4"),
        "changed after publication",
      );
    },
  });

  await expect(
    store.exportBundle({
      packagePath,
      bundleRelativePath,
      manifest: deliveryManifest(fixture.files),
      entries: fixture.entries,
    }),
  ).rejects.toMatchObject({ code: "delivery_bundle.destination_invalid" });
});

test("inspects a reopened Bundle from its manifest and detects damaged content without Project sources", async () => {
  const packagePath = await createProjectPackage();
  const fixture = await createRequiredBundleFiles(packagePath);
  const bundleRelativePath = "delivery/episode_one-inspection";
  const manifest = deliveryManifest(fixture.files);
  const store = new DeliveryBundleStore();
  await store.exportBundle({
    packagePath,
    bundleRelativePath,
    manifest,
    entries: fixture.entries,
  });
  await rm(join(packagePath, "fixtures"), { recursive: true });

  await expect(
    new DeliveryBundleStore().inspectBundle({
      packagePath,
      bundleRelativePath,
      manifest,
    }),
  ).resolves.toBe(true);

  await writeFile(
    join(packagePath, bundleRelativePath, "视频/成片.mp4"),
    Buffer.from("damaged final video", "utf8"),
  );
  await expect(
    new DeliveryBundleStore().inspectBundle({
      packagePath,
      bundleRelativePath,
      manifest,
    }),
  ).resolves.toBe(false);
});

test("streams a bounded Project source into a SHA-256 inventory descriptor", async () => {
  const packagePath = await createProjectPackage();
  const bytes = Buffer.alloc(3 * 1024 * 1024 + 17, 0x4a);
  const sourceRelativePath = "episodes/episode_one/renders/final.mp4";
  const source = await createSourceFile(packagePath, sourceRelativePath, bytes);

  await expect(
    inspectDeliverySourceFile({
      packagePath,
      sourceRelativePath,
      expectedSha256: source.sha256,
      maximumBytes: 4 * 1024 * 1024,
    }),
  ).resolves.toEqual({ bytes: bytes.byteLength, sha256: source.sha256 });
});

test("binds source entries to manifest files by portable path instead of caller array order", async () => {
  const packagePath = await createProjectPackage();
  const fixture = await createRequiredBundleFiles(packagePath);

  await expect(
    new DeliveryBundleStore().exportBundle({
      packagePath,
      bundleRelativePath: "delivery/episode_one-unordered-input",
      manifest: deliveryManifest(fixture.files),
      entries: [...fixture.entries].reverse(),
    }),
  ).resolves.toMatchObject({ status: "created" });
  await expect(
    readFile(
      join(
        packagePath,
        "delivery/episode_one-unordered-input/视频/成片.mp4",
      ),
    ),
  ).resolves.toEqual(fixture.bytesByRole.get("final_video"));
});

test("accepts a legal candidate inventory beyond 16,384 files before file-system work", async () => {
  const packagePath = await createProjectPackage();
  const files: DeliveryManifestFile[] = REQUIRED_DELIVERY_MANIFEST_FILE_ROLES.map(
    (role, index) => ({
      role,
      relativePath: `materials/${String(index).padStart(5, "0")}-${role}.dat`,
      sha256: "a".repeat(64),
      mediaType: "application/octet-stream",
      bytes: 1,
    }),
  );
  while (files.length < 16_385) {
    const ordinal = files.length;
    files.push({
      role: "candidate_image",
      relativePath: `candidates/candidate-${String(ordinal).padStart(5, "0")}.png`,
      sha256: "b".repeat(64),
      mediaType: "image/png",
      bytes: 1,
    });
  }
  const controller = new AbortController();
  controller.abort();

  await expect(
    new DeliveryBundleStore().exportBundle({
      packagePath,
      bundleRelativePath: "delivery/episode_one-large-inventory",
      manifest: deliveryManifest(files),
      entries: files.map((file, index) => ({
        sourceRelativePath: `fixtures/source-${index}.dat`,
        file,
      })),
      signal: controller.signal,
    }),
  ).rejects.toMatchObject({ code: "delivery_bundle.aborted" });
});

test.each(["symbolic link", "multiply linked file"] as const)(
  "rejects a declared %s source and removes its unpublished stage",
  async (attack) => {
    const packagePath = await createProjectPackage();
    const fixture = await createRequiredBundleFiles(packagePath);
    const sourcePath = join(packagePath, "fixtures/final_video.source");
    if (attack === "symbolic link") {
      const retainedPath = join(
        packagePath,
        "fixtures/final_video.retained",
      );
      await rename(sourcePath, retainedPath);
      await symlink(retainedPath, sourcePath);
    } else {
      await link(sourcePath, `${sourcePath}.alias`);
    }

    await expect(
      new DeliveryBundleStore().exportBundle({
        packagePath,
        bundleRelativePath: "delivery/episode_one-invalid-source",
        manifest: deliveryManifest(fixture.files),
        entries: fixture.entries,
      }),
    ).rejects.toMatchObject({ code: "delivery_bundle.source_invalid" });
    await expect(
      lstat(join(packagePath, "delivery/episode_one-invalid-source")),
    ).rejects.toMatchObject({ code: "ENOENT" });
    expect(
      (await readdir(join(packagePath, "delivery"))).filter((name) =>
        name.startsWith(".delivery-bundle-stage-"),
      ),
    ).toEqual([]);
  },
);

async function createProjectPackage(): Promise<string> {
  const packagePath = await mkdtemp(
    join(tmpdir(), "static-comic-delivery-bundle-"),
  );
  temporaryRoots.push(packagePath);
  await mkdir(join(packagePath, "delivery"));
  return packagePath;
}

async function createSourceFile(
  packagePath: string,
  relativePath: string,
  bytes: Buffer,
): Promise<{ bytes: Buffer; sha256: string }> {
  const path = join(packagePath, relativePath);
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, bytes, { mode: 0o600 });
  return { bytes, sha256: sha256(bytes) };
}

async function createRequiredBundleFiles(packagePath: string): Promise<{
  files: DeliveryManifestFile[];
  entries: Array<{
    sourceRelativePath: string;
    file: DeliveryManifestFile;
  }>;
  bytesByRole: Map<DeliveryManifestFileRole, Buffer>;
}> {
  const files: DeliveryManifestFile[] = [];
  const entries: Array<{
    sourceRelativePath: string;
    file: DeliveryManifestFile;
  }> = [];
  const bytesByRole = new Map<DeliveryManifestFileRole, Buffer>();
  for (const role of REQUIRED_DELIVERY_MANIFEST_FILE_ROLES) {
    const bytes =
      role === "final_video"
        ? Buffer.from("fixture final video", "utf8")
        : role === "srt"
          ? Buffer.from(
              "1\n00:00:00,000 --> 00:00:01,000\n你好\n",
              "utf8",
            )
          : Buffer.from(`fixture ${role}`, "utf8");
    const sourceRelativePath = `fixtures/${role}.source`;
    const artifact = await createSourceFile(
      packagePath,
      sourceRelativePath,
      bytes,
    );
    const relativePath =
      role === "final_video"
        ? "视频/成片.mp4"
        : role === "srt"
          ? "字幕/成片.srt"
          : `材料/${role}.dat`;
    const mediaType =
      role === "final_video"
        ? "video/mp4"
        : role === "srt"
          ? "application/x-subrip"
          : "application/octet-stream";
    const file = manifestFile(role, relativePath, mediaType, artifact);
    files.push(file);
    entries.push({ sourceRelativePath, file });
    bytesByRole.set(role, bytes);
  }
  return { files, entries, bytesByRole };
}

function manifestFile(
  role: DeliveryManifestFileRole,
  relativePath: string,
  mediaType: string,
  artifact: Readonly<{ bytes: Buffer; sha256: string }>,
): DeliveryManifestFile {
  return {
    role,
    relativePath,
    sha256: artifact.sha256,
    mediaType,
    bytes: artifact.bytes.byteLength,
  };
}

function deliveryManifest(files: ReturnType<typeof manifestFile>[]) {
  const sha256For = (role: DeliveryManifestFileRole): string =>
    files.find((file) => file.role === role)!.sha256;
  return {
    schemaVersion: 1 as const,
    bundleId: deliveryBundleId({
      projectId: "project_delivery_fixture",
      episodeId: "episode_one",
      finalTimelineSha256: sha256For("final_timeline"),
      renderManifestSha256: sha256For("render_manifest"),
      finalVideoSha256: sha256For("final_video"),
      deliveryContractSha256: DELIVERY_CONTRACT_SHA256,
    }),
    projectId: "project_delivery_fixture",
    episodeId: "episode_one",
    createdAt: "2026-07-29T00:00:00.000Z",
    primaryAspectRatio: "16:9" as const,
    width: 2_560 as const,
    height: 1_440 as const,
    fps: 30 as const,
    durationFrames: 9_000,
    files,
    warnings: [],
    verification: {
      schemasValid: true,
      filesPresent: true,
      videoPlayable: true,
      videoPropertiesMatch: true,
      secretsScanPassed: true,
      checkedAt: "2026-07-29T00:00:00.000Z",
    },
  };
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}
