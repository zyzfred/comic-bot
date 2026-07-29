import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, test } from "vitest";

import {
  MainDeliverySecretScanner,
} from "../../src/main/delivery-secret-scanner";
import { SecretStore } from "../../src/settings/secret-store";

const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryRoots
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

test("Main-owned Delivery secret scanning finds a configured secret in binary bytes split across chunks without disclosing it", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "delivery-secret-scan-"));
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "fixture.staticcomic");
  const filePath = join(packagePath, "renders", "final.mp4");
  const sentinel = "configured-delivery-secret-crossing-chunks";
  const bytes = Buffer.concat([
    Buffer.from("binary-prefix-"),
    Buffer.from(sentinel),
    Buffer.from("-binary-suffix"),
  ]);
  await mkdir(join(packagePath, "renders"), { recursive: true });
  await writeFile(filePath, bytes, { mode: 0o600 });

  const secretStore = new SecretStore({
    filePath: join(rootPath, "settings", "secrets.v1.json"),
    protection: {
      async isAvailable() {
        return true;
      },
      async encryptString(value) {
        return Buffer.from(value, "utf8");
      },
      async decryptString(value) {
        return { value: value.toString("utf8"), shouldReEncrypt: false };
      },
    },
  });
  await secretStore.put("secret_slot_minimax_api_key", sentinel);
  const scanner = new MainDeliverySecretScanner(secretStore, {
    chunkBytes: 16,
  });

  let caught: unknown;
  try {
    await scanner.scan(packagePath, [
      {
        relativePath: "renders/final.mp4",
        bytes: bytes.byteLength,
        sha256: createHash("sha256").update(bytes).digest("hex"),
      },
    ]);
  } catch (error) {
    caught = error;
  }

  expect(caught).toMatchObject({
    code: "delivery.secret_detected",
    retryable: false,
  });
  expect(String(caught)).not.toContain(sentinel);
  expect(JSON.stringify(caught)).not.toContain(sentinel);
});

test("Delivery secret scanning uses one consistent SecretStore snapshot while settings change", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "delivery-secret-snapshot-"));
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "fixture.staticcomic");
  const filePath = join(packagePath, "project.json");
  const triggerSecret = "configured-trigger-secret";
  const priorSecret = "configured-secret-before-concurrent-update";
  const replacementSecret = "configured-secret-after-concurrent-update";
  const bytes = Buffer.from(`artifact-containing-${priorSecret}`);
  await mkdir(packagePath, { recursive: true });
  await writeFile(filePath, bytes, { mode: 0o600 });

  let secretStore!: SecretStore;
  let queuedUpdate: Promise<void> | undefined;
  let updateQueued = false;
  secretStore = new SecretStore({
    filePath: join(rootPath, "settings", "secrets.v1.json"),
    protection: {
      async isAvailable() {
        return true;
      },
      async encryptString(value) {
        return Buffer.from(value, "utf8");
      },
      async decryptString(value) {
        const plaintext = value.toString("utf8");
        if (!updateQueued && plaintext === triggerSecret) {
          updateQueued = true;
          queuedUpdate = secretStore.put(
            "secret_slot_kimi_api_key",
            replacementSecret,
          );
        }
        return { value: plaintext, shouldReEncrypt: false };
      },
    },
  });
  await secretStore.put("secret_slot_codex_api_key", triggerSecret);
  await secretStore.put("secret_slot_kimi_api_key", priorSecret);
  const scanner = new MainDeliverySecretScanner(secretStore);

  await expect(
    scanner.scan(packagePath, [
      {
        relativePath: "project.json",
        bytes: bytes.byteLength,
        sha256: createHash("sha256").update(bytes).digest("hex"),
      },
    ]),
  ).rejects.toMatchObject({
    code: "delivery.secret_detected",
    retryable: false,
  });
  expect(queuedUpdate).toBeDefined();
  await queuedUpdate;
  await expect(secretStore.get("secret_slot_kimi_api_key")).resolves.toBe(
    replacementSecret,
  );
});

test("Delivery secret scanning fails closed when configured secrets cannot be resolved", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "delivery-secret-unavailable-"));
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "fixture.staticcomic");
  const bytes = Buffer.from("safe-material");
  await mkdir(packagePath, { recursive: true });
  await writeFile(join(packagePath, "project.json"), bytes, { mode: 0o600 });
  const scanner = new MainDeliverySecretScanner(
    {
      async resolveConfiguredSecrets() {
        throw new Error("keychain unavailable");
      },
    },
    { chunkBytes: 8 },
  );

  await expect(
    scanner.scan(packagePath, [
      {
        relativePath: "project.json",
        bytes: bytes.byteLength,
        sha256: createHash("sha256").update(bytes).digest("hex"),
      },
    ]),
  ).rejects.toMatchObject({
    code: "delivery.secret_scan_failed",
    retryable: true,
  });
});

test("a one-byte configured secret is still matched instead of bypassing the scanner", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "delivery-short-secret-"));
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "fixture.staticcomic");
  const bytes = Buffer.from([0x00, 0x51, 0xff]);
  await mkdir(packagePath, { recursive: true });
  await writeFile(join(packagePath, "artifact.bin"), bytes, { mode: 0o600 });
  const scanner = new MainDeliverySecretScanner({
    async resolveConfiguredSecrets() {
      return ["Q"];
    },
  });

  await expect(
    scanner.scan(packagePath, [
      {
        relativePath: "artifact.bin",
        bytes: bytes.byteLength,
        sha256: createHash("sha256").update(bytes).digest("hex"),
      },
    ]),
  ).rejects.toMatchObject({
    code: "delivery.secret_detected",
    retryable: false,
  });
});

test("Delivery scanning fails closed if a parent directory is replaced after authority capture", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "delivery-scan-parent-swap-"));
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "fixture.staticcomic");
  const rendersPath = join(packagePath, "renders");
  const movedRendersPath = join(packagePath, "renders-original");
  const outsidePath = join(rootPath, "outside");
  const bytes = Buffer.from("safe-binary-material");
  await mkdir(rendersPath, { recursive: true });
  await mkdir(outsidePath, { recursive: true });
  await writeFile(join(rendersPath, "final.mp4"), bytes, { mode: 0o600 });
  await writeFile(join(outsidePath, "final.mp4"), bytes, { mode: 0o600 });
  const scanner = new MainDeliverySecretScanner(
    {
      async resolveConfiguredSecrets() {
        return ["configured-value-not-in-file"];
      },
    },
    {
      async beforeFileOpen() {
        await rename(rendersPath, movedRendersPath);
        await symlink(outsidePath, rendersPath, "dir");
      },
    },
  );

  await expect(
    scanner.scan(packagePath, [
      {
        relativePath: "renders/final.mp4",
        bytes: bytes.byteLength,
        sha256: createHash("sha256").update(bytes).digest("hex"),
      },
    ]),
  ).rejects.toMatchObject({
    code: "delivery.secret_scan_failed",
    retryable: true,
  });
});
