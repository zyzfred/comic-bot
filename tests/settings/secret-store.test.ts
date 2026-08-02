import { randomUUID } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  symlink,
  writeFile
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, test } from "vitest";

import { createProductionEngine } from "../../src/engine/create-production-engine";
import {
  SecretStore,
  type SecretProtection
} from "../../src/settings/secret-store";

const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryRoots.splice(0).map((path) =>
      rm(path, { recursive: true, force: true })
    )
  );
});

test("a configured secret stays outside the portable Project and every public snapshot", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-secret-store-"));
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "隔离验证.staticcomic");
  const secretFilePath = join(rootPath, "application-data", "secrets.v1.json");
  const sentinel = `configured-secret-${randomUUID()}`;
  const engine = createProductionEngine();
  const store = new SecretStore({
    filePath: secretFilePath,
    protection: new ReversibleTestProtection()
  });

  await engine.execute({
    type: "project.create",
    commandId: "command_create_secret_isolation_project",
    input: {
      packagePath,
      title: "隔离验证",
      primaryAspectRatio: "9:16"
    }
  });
  await store.put("secret_slot_minimax_api_key", sentinel);

  const status = await store.status();
  expect(status).toEqual({
    available: true,
    narrationServiceRegion: "international",
    slots: [{ id: "secret_slot_minimax_api_key", configured: true }]
  });
  expect(JSON.stringify(status)).not.toContain(sentinel);
  expect(JSON.stringify(await engine.inspect({ type: "project.snapshot" }))).not.toContain(
    sentinel
  );
  expect(await readTextFiles(packagePath)).not.toContain(sentinel);

  const encryptedDocument = await readFile(secretFilePath, "utf8");
  expect(encryptedDocument).not.toContain(sentinel);
  expect((await stat(secretFilePath)).mode & 0o777).toBe(0o600);
  expect(await store.get("secret_slot_minimax_api_key")).toBe(sentinel);

  await engine.execute({
    type: "project.close",
    commandId: "command_close_secret_isolation_project"
  });
});

test("narration service region is a fixed local setting and legacy settings keep the international endpoint", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-minimax-region-"));
  temporaryRoots.push(rootPath);
  const settingsPath = join(rootPath, "settings");
  const filePath = join(settingsPath, "secrets.v1.json");
  await mkdir(settingsPath);
  await writeFile(filePath, JSON.stringify({ schemaVersion: 1, slots: {} }));
  const protection = new ReversibleTestProtection();
  const store = new SecretStore({ filePath, protection });

  await expect(store.getNarrationServiceRegion()).resolves.toBe("international");
  await store.setNarrationServiceRegion("china");

  const reopenedStore = new SecretStore({ filePath, protection });
  await expect(reopenedStore.getNarrationServiceRegion()).resolves.toBe("china");
  expect(await reopenedStore.status()).toEqual({
    available: true,
    narrationServiceRegion: "china",
    slots: []
  });
});

test("the prior provider-named local region remains readable and migrates on the next change", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-narration-region-migration-"),
  );
  temporaryRoots.push(rootPath);
  const settingsPath = join(rootPath, "settings");
  const filePath = join(settingsPath, "secrets.v1.json");
  await mkdir(settingsPath);
  await writeFile(
    filePath,
    JSON.stringify({
      schemaVersion: 1,
      minimaxApiRegion: "china",
      slots: {},
    }),
  );
  const store = new SecretStore({
    filePath,
    protection: new ReversibleTestProtection(),
  });

  await expect(store.getNarrationServiceRegion()).resolves.toBe("china");
  await store.setNarrationServiceRegion("international");

  expect(JSON.parse(await readFile(filePath, "utf8"))).toEqual({
    schemaVersion: 1,
    narrationServiceRegion: "international",
    slots: {},
  });
});

test("replace and remove preserve the last durable secret when encryption fails", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-secret-update-"));
  temporaryRoots.push(rootPath);
  const filePath = join(rootPath, "settings", "secrets.v1.json");
  const protection = new ReversibleTestProtection();
  const store = new SecretStore({ filePath, protection });

  await store.put("secret_slot_codex_api_key", "previous-value");
  protection.failEncryption = true;
  await expect(
    store.put("secret_slot_codex_api_key", "replacement-value")
  ).rejects.toMatchObject({ code: "secret.protection_failed" });
  expect(await store.get("secret_slot_codex_api_key")).toBe("previous-value");

  protection.failEncryption = false;
  await store.put("secret_slot_codex_api_key", "replacement-value");
  const reopenedStore = new SecretStore({ filePath, protection });
  expect(await reopenedStore.get("secret_slot_codex_api_key")).toBe(
    "replacement-value"
  );
  await reopenedStore.delete("secret_slot_codex_api_key");
  expect(await reopenedStore.status()).toEqual({
    available: true,
    narrationServiceRegion: "international",
    slots: []
  });
});

test("reading one slot durably re-encrypts only that slot after key rotation", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-secret-rotate-"));
  temporaryRoots.push(rootPath);
  const filePath = join(rootPath, "settings", "secrets.v1.json");
  const protection = new RotatingTestProtection();
  const store = new SecretStore({ filePath, protection });

  await store.put("secret_slot_codex_api_key", "codex-value");
  await store.put("secret_slot_kimi_api_key", "kimi-value");
  protection.rotate();

  expect(await store.get("secret_slot_codex_api_key")).toBe("codex-value");

  protection.retirePreviousGeneration();
  const reopenedStore = new SecretStore({ filePath, protection });
  expect(await reopenedStore.get("secret_slot_codex_api_key")).toBe(
    "codex-value"
  );
  await expect(
    reopenedStore.get("secret_slot_kimi_api_key")
  ).rejects.toMatchObject({ code: "secret.protection_failed" });
});

test("failed re-encryption leaves the previous durable secret recoverable", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-secret-rotate-failure-")
  );
  temporaryRoots.push(rootPath);
  const filePath = join(rootPath, "settings", "secrets.v1.json");
  const protection = new RotatingTestProtection();
  const store = new SecretStore({ filePath, protection });

  await store.put("secret_slot_codex_api_key", "durable-value");
  protection.rotate();
  protection.failEncryption = true;

  await expect(
    store.get("secret_slot_codex_api_key")
  ).rejects.toMatchObject({ code: "secret.protection_failed" });

  protection.failEncryption = false;
  const reopenedStore = new SecretStore({ filePath, protection });
  expect(await reopenedStore.get("secret_slot_codex_api_key")).toBe(
    "durable-value"
  );
});

test("failed re-encryption persistence restores the previous durable slot", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-secret-rotate-persist-")
  );
  temporaryRoots.push(rootPath);
  const settingsPath = join(rootPath, "settings");
  const preservedSettingsPath = join(rootPath, "settings-preserved");
  const filePath = join(settingsPath, "secrets.v1.json");
  const protection = new RotatingTestProtection();
  const store = new SecretStore({ filePath, protection });

  await store.put("secret_slot_kimi_api_key", "durable-value");
  protection.rotate();
  await rename(settingsPath, preservedSettingsPath);
  await writeFile(settingsPath, "blocks the settings directory", "utf8");
  try {
    await expect(
      store.get("secret_slot_kimi_api_key")
    ).rejects.toMatchObject({ code: "secret.store_unavailable" });
  } finally {
    await rm(settingsPath);
    await rename(preservedSettingsPath, settingsPath);
  }

  expect(await store.get("secret_slot_kimi_api_key")).toBe("durable-value");
  protection.retirePreviousGeneration();
  const reopenedStore = new SecretStore({ filePath, protection });
  expect(await reopenedStore.get("secret_slot_kimi_api_key")).toBe(
    "durable-value"
  );
});

test("temporary protection unavailability preserves status and recovers in place", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-secret-protection-recovery-")
  );
  temporaryRoots.push(rootPath);
  const filePath = join(rootPath, "settings", "secrets.v1.json");
  const protection = new ReversibleTestProtection();
  const store = new SecretStore({ filePath, protection });

  protection.available = false;
  expect(await store.status()).toEqual({
    available: false,
    narrationServiceRegion: "international",
    slots: []
  });
  await expect(
    store.put("secret_slot_minimax_api_key", "recoverable-value")
  ).rejects.toMatchObject({ code: "secret.protection_unavailable" });

  protection.available = true;
  await store.put("secret_slot_minimax_api_key", "recoverable-value");
  protection.available = false;
  expect(await store.status()).toEqual({
    available: false,
    narrationServiceRegion: "international",
    slots: [{ id: "secret_slot_minimax_api_key", configured: true }]
  });
  await expect(
    store.get("secret_slot_minimax_api_key")
  ).rejects.toMatchObject({ code: "secret.protection_unavailable" });

  protection.available = true;
  expect(await store.get("secret_slot_minimax_api_key")).toBe(
    "recoverable-value"
  );
});

test("the local secret store rejects undeclared slot identifiers even when their shape is valid", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-secret-slots-"));
  temporaryRoots.push(rootPath);
  const store = new SecretStore({
    filePath: join(rootPath, "settings", "secrets.v1.json"),
    protection: new ReversibleTestProtection()
  });

  expect(() =>
    store.put("secret_slot_unregistered_provider_key", "must-not-store")
  ).toThrow(expect.objectContaining({ code: "secret.slot_invalid" }));
  expect(() => store.get("secret_slot_unregistered_provider_key")).toThrow(
    expect.objectContaining({ code: "secret.slot_invalid" })
  );
  expect(() =>
    store.delete("secret_slot_unregistered_provider_key")
  ).toThrow(expect.objectContaining({ code: "secret.slot_invalid" }));
});

test("an undeclared slot persisted on disk is reported as an invalid store", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-secret-slots-"));
  temporaryRoots.push(rootPath);
  const settingsPath = join(rootPath, "settings");
  const filePath = join(settingsPath, "secrets.v1.json");
  await mkdir(settingsPath);
  await writeFile(
    filePath,
    JSON.stringify({
      schemaVersion: 1,
      slots: {
        secret_slot_unregistered_provider_key: {
          ciphertextBase64: "c2VjcmV0"
        }
      }
    })
  );
  const store = new SecretStore({
    filePath,
    protection: new ReversibleTestProtection()
  });

  await expect(store.status()).rejects.toMatchObject({
    code: "secret.store_invalid"
  });
});

test("the local secret store refuses to follow its persisted file link", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-secret-link-"));
  temporaryRoots.push(rootPath);
  const settingsPath = join(rootPath, "settings");
  const filePath = join(settingsPath, "secrets.v1.json");
  const outsidePath = join(rootPath, "outside-secrets.json");
  await mkdir(settingsPath);
  await writeFile(
    outsidePath,
    JSON.stringify({ schemaVersion: 1, slots: {} })
  );
  await symlink(outsidePath, filePath, "file");
  const store = new SecretStore({
    filePath,
    protection: new ReversibleTestProtection()
  });

  await expect(store.status()).rejects.toMatchObject({
    code: "secret.store_invalid"
  });
});

test("the local secret store rejects a valid document over one MiB", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-secret-size-"));
  temporaryRoots.push(rootPath);
  const settingsPath = join(rootPath, "settings");
  const filePath = join(settingsPath, "secrets.v1.json");
  await mkdir(settingsPath);
  await writeFile(
    filePath,
    `${JSON.stringify({ schemaVersion: 1, slots: {} })}${" ".repeat(1024 * 1024)}`
  );
  const store = new SecretStore({
    filePath,
    protection: new ReversibleTestProtection()
  });

  await expect(store.status()).rejects.toMatchObject({
    code: "secret.store_invalid"
  });
});

class ReversibleTestProtection implements SecretProtection {
  available = true;
  failEncryption = false;

  async isAvailable(): Promise<boolean> {
    return this.available;
  }

  async encryptString(value: string): Promise<Buffer> {
    if (this.failEncryption) {
      throw new Error("test encryption failure");
    }
    return Buffer.from(
      [...Buffer.from(value, "utf8")].map((byte) => byte ^ 0xa5)
    );
  }

  async decryptString(
    value: Buffer
  ): Promise<{ value: string; shouldReEncrypt: boolean }> {
    return {
      value: Buffer.from([...value].map((byte) => byte ^ 0xa5)).toString(
        "utf8"
      ),
      shouldReEncrypt: false
    };
  }
}

class RotatingTestProtection implements SecretProtection {
  failEncryption = false;
  private generation = 1;
  private readonly acceptedGenerations = new Set([1]);

  async isAvailable(): Promise<boolean> {
    return true;
  }

  async encryptString(value: string): Promise<Buffer> {
    if (this.failEncryption) {
      throw new Error("test rotated-key encryption failure");
    }
    const key = 0xa5 ^ this.generation;
    return Buffer.from([
      this.generation,
      ...[...Buffer.from(value, "utf8")].map((byte) => byte ^ key)
    ]);
  }

  async decryptString(
    value: Buffer
  ): Promise<{ value: string; shouldReEncrypt: boolean }> {
    const generation = value[0];
    if (
      generation === undefined ||
      !this.acceptedGenerations.has(generation)
    ) {
      throw new Error("test key generation is unavailable");
    }
    const key = 0xa5 ^ generation;
    return {
      value: Buffer.from(
        [...value.subarray(1)].map((byte) => byte ^ key)
      ).toString("utf8"),
      shouldReEncrypt: generation !== this.generation
    };
  }

  rotate(): void {
    this.generation += 1;
    this.acceptedGenerations.add(this.generation);
  }

  retirePreviousGeneration(): void {
    this.acceptedGenerations.delete(this.generation - 1);
  }
}

async function readTextFiles(rootPath: string): Promise<string> {
  const entries = await readdir(rootPath, { withFileTypes: true });
  const contents = await Promise.all(
    entries.map(async (entry) => {
      const path = join(rootPath, entry.name);
      return entry.isDirectory() ? readTextFiles(path) : readFile(path, "utf8");
    })
  );
  return contents.join("\n");
}
