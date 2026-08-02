import { randomUUID } from "node:crypto";
import {
  chmod,
  mkdir,
  open,
  rename,
  rm
} from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { dirname, join } from "node:path";

import {
  defaultNarrationServiceRegion,
  isBuiltInSecretSlotId,
  isNarrationServiceRegion,
  type BuiltInSecretSlotId,
  type NarrationServiceRegion,
  type SecretStoreStatus
} from "../shared/settings-contract";
import {
  BoundedRegularFileProblem,
  readBoundedRegularFileUtf8
} from "../node/bounded-regular-file";

const maximumSecretLength = 32_768;
const maximumStoreDocumentBytes = 1024 * 1024;

export interface SecretProtection {
  isAvailable(): Promise<boolean>;
  encryptString(value: string): Promise<Buffer>;
  decryptString(value: Buffer): Promise<DecryptedSecret>;
}

interface DecryptedSecret {
  value: string;
  shouldReEncrypt: boolean;
}

export interface SecretStoreOptions {
  filePath: string;
  protection: SecretProtection;
}

interface EncryptedSecretDocument {
  schemaVersion: 1;
  narrationServiceRegion: NarrationServiceRegion;
  slots: Record<string, { ciphertextBase64: string }>;
}

export class SecretStore {
  // Only ciphertext is retained between calls. Plaintext exists solely while a
  // caller submits or resolves a point-in-time snapshot for an invocation.
  private readonly slots = new Map<BuiltInSecretSlotId, string>();
  private narrationServiceRegion: NarrationServiceRegion =
    defaultNarrationServiceRegion;
  private loaded = false;
  private operationQueue: Promise<void> = Promise.resolve();

  constructor(private readonly options: SecretStoreOptions) {}

  status(): Promise<SecretStoreStatus> {
    return this.exclusive(async () => {
      await this.load();
      let available = false;
      try {
        available = await this.options.protection.isAvailable();
      } catch {
        // Configured state remains inspectable while Keychain is temporarily
        // unavailable; only plaintext resolution is blocked.
      }
      return {
        available,
        narrationServiceRegion: this.narrationServiceRegion,
        slots: [...this.slots.keys()]
          .sort()
          .map((id) => ({ id, configured: true as const }))
      };
    });
  }

  put(slotId: string, value: string): Promise<void> {
    assertSecretSlotId(slotId);
    if (value.length === 0 || value.length > maximumSecretLength) {
      throw new SecretProblem(
        "secret.value_invalid",
        "The secret must contain a supported non-empty value."
      );
    }

    return this.exclusive(async () => {
      await this.load();
      await this.assertProtectionAvailable();
      let ciphertext: Buffer;
      try {
        ciphertext = await this.options.protection.encryptString(value);
      } catch (error) {
        throw asSecretProblem("secret.protection_failed", error);
      }
      const hadPreviousValue = this.slots.has(slotId);
      const previousValue = this.slots.get(slotId);
      this.slots.set(slotId, ciphertext.toString("base64"));
      try {
        await this.persist();
      } catch (error) {
        if (hadPreviousValue) {
          this.slots.set(slotId, previousValue!);
        } else {
          this.slots.delete(slotId);
        }
        throw error;
      }
    });
  }

  get(slotId: string): Promise<string | null> {
    assertSecretSlotId(slotId);
    return this.exclusive(async () => {
      await this.load();
      const ciphertextBase64 = this.slots.get(slotId);
      if (ciphertextBase64 === undefined) {
        return null;
      }
      await this.assertProtectionAvailable();
      try {
        const decrypted = await this.options.protection.decryptString(
          Buffer.from(ciphertextBase64, "base64")
        );
        const plaintext = decrypted.value;
        if (
          plaintext.length === 0 ||
          plaintext.length > maximumSecretLength
        ) {
          throw new SecretProblem(
            "secret.store_invalid",
            "The decrypted secret value is invalid."
          );
        }
        if (decrypted.shouldReEncrypt) {
          await this.reEncryptSlot(slotId, ciphertextBase64, plaintext);
        }
        return plaintext;
      } catch (error) {
        throw asSecretProblem("secret.protection_failed", error);
      }
    });
  }

  getNarrationServiceRegion(): Promise<NarrationServiceRegion> {
    return this.exclusive(async () => {
      await this.load();
      return this.narrationServiceRegion;
    });
  }

  setNarrationServiceRegion(region: NarrationServiceRegion): Promise<void> {
    if (!isNarrationServiceRegion(region)) {
      throw new SecretProblem(
        "secret.narration_service_region_invalid",
        "The narration service region is invalid."
      );
    }
    return this.exclusive(async () => {
      await this.load();
      if (this.narrationServiceRegion === region) {
        return;
      }
      const previousRegion = this.narrationServiceRegion;
      this.narrationServiceRegion = region;
      try {
        await this.persist();
      } catch (error) {
        this.narrationServiceRegion = previousRegion;
        throw error;
      }
    });
  }

  resolveConfiguredSecrets(): Promise<string[]> {
    return this.exclusive(async () => {
      await this.load();
      if (this.slots.size === 0) {
        return [];
      }
      await this.assertProtectionAvailable();
      const plaintexts: string[] = [];
      try {
        for (const [slotId, ciphertextBase64] of [...this.slots.entries()].sort(
          ([left], [right]) => left.localeCompare(right)
        )) {
          const decrypted = await this.options.protection.decryptString(
            Buffer.from(ciphertextBase64, "base64")
          );
          const plaintext = decrypted.value;
          if (
            plaintext.length === 0 ||
            plaintext.length > maximumSecretLength
          ) {
            throw new SecretProblem(
              "secret.store_invalid",
              "The decrypted secret value is invalid."
            );
          }
          if (decrypted.shouldReEncrypt) {
            await this.reEncryptSlot(slotId, ciphertextBase64, plaintext);
          }
          plaintexts.push(plaintext);
        }
        return plaintexts;
      } catch (error) {
        throw asSecretProblem("secret.protection_failed", error);
      }
    });
  }

  delete(slotId: string): Promise<void> {
    assertSecretSlotId(slotId);
    return this.exclusive(async () => {
      await this.load();
      if (!this.slots.has(slotId)) {
        return;
      }
      const previousValue = this.slots.get(slotId)!;
      this.slots.delete(slotId);
      try {
        await this.persist();
      } catch (error) {
        this.slots.set(slotId, previousValue);
        throw error;
      }
    });
  }

  private exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.operationQueue.then(operation);
    this.operationQueue = result.then(
      () => undefined,
      () => undefined
    );
    return result;
  }

  private async load(): Promise<void> {
    if (this.loaded) {
      return;
    }
    let serialized: string;
    try {
      serialized = await readBoundedRegularFileUtf8(
        this.options.filePath,
        maximumStoreDocumentBytes
      );
    } catch (error) {
      if (
        error instanceof BoundedRegularFileProblem &&
        error.reason === "missing"
      ) {
        this.loaded = true;
        return;
      }
      if (
        error instanceof BoundedRegularFileProblem &&
        error.reason !== "unavailable"
      ) {
        throw new SecretProblem(
          "secret.store_invalid",
          "The encrypted secret document is invalid.",
          { cause: error }
        );
      }
      throw asSecretProblem("secret.store_unavailable", error);
    }

    try {
      const document = parseEncryptedDocument(serialized);
      this.slots.clear();
      this.narrationServiceRegion = document.narrationServiceRegion;
      for (const [slotId, value] of Object.entries(document.slots)) {
        assertSecretSlotId(slotId);
        this.slots.set(slotId, value.ciphertextBase64);
      }
      this.loaded = true;
    } catch (error) {
      throw asSecretProblem("secret.store_invalid", error);
    }
  }

  private async persist(): Promise<void> {
    const document: EncryptedSecretDocument = {
      schemaVersion: 1,
      narrationServiceRegion: this.narrationServiceRegion,
      slots: Object.fromEntries(
        [...this.slots.entries()]
          .sort(([left], [right]) => left.localeCompare(right))
          .map(([slotId, ciphertextBase64]) => [
            slotId,
            { ciphertextBase64 }
          ])
      )
    };
    try {
      await atomicWritePrivateFile(
        this.options.filePath,
        `${JSON.stringify(document)}\n`
      );
    } catch (error) {
      throw asSecretProblem("secret.store_unavailable", error);
    }
  }

  private async reEncryptSlot(
    slotId: BuiltInSecretSlotId,
    previousCiphertextBase64: string,
    plaintext: string
  ): Promise<void> {
    let ciphertext: Buffer;
    try {
      ciphertext = await this.options.protection.encryptString(plaintext);
    } catch (error) {
      throw asSecretProblem("secret.protection_failed", error);
    }

    this.slots.set(slotId, ciphertext.toString("base64"));
    try {
      await this.persist();
    } catch (error) {
      this.slots.set(slotId, previousCiphertextBase64);
      throw error;
    }
  }

  private async assertProtectionAvailable(): Promise<void> {
    let available: boolean;
    try {
      available = await this.options.protection.isAvailable();
    } catch (error) {
      throw asSecretProblem("secret.protection_unavailable", error);
    }
    if (!available) {
      throw new SecretProblem(
        "secret.protection_unavailable",
        "Operating-system secret protection is unavailable."
      );
    }
  }
}

export class SecretProblem extends Error {
  constructor(
    readonly code: string,
    message: string,
    options?: ErrorOptions
  ) {
    super(message, options);
    this.name = "SecretProblem";
  }
}

function assertSecretSlotId(
  slotId: string
): asserts slotId is BuiltInSecretSlotId {
  if (!isBuiltInSecretSlotId(slotId)) {
    throw new SecretProblem(
      "secret.slot_invalid",
      "The secret slot identifier is invalid."
    );
  }
}

function parseEncryptedDocument(serialized: string): EncryptedSecretDocument {
  const value: unknown = JSON.parse(serialized);
  if (
    typeof value !== "object" ||
    value === null ||
    !hasSupportedDocumentKeys(value) ||
    !("schemaVersion" in value) ||
    value.schemaVersion !== 1 ||
    !("slots" in value) ||
    typeof value.slots !== "object" ||
    value.slots === null ||
    Array.isArray(value.slots)
  ) {
    throw new SecretProblem(
      "secret.store_invalid",
      "The encrypted secret document is invalid."
    );
  }
  const narrationServiceRegion =
    "narrationServiceRegion" in value
      ? value.narrationServiceRegion
      : "minimaxApiRegion" in value
        ? value.minimaxApiRegion
        : defaultNarrationServiceRegion;
  if (!isNarrationServiceRegion(narrationServiceRegion)) {
    throw new SecretProblem(
      "secret.store_invalid",
      "The encrypted secret document contains an invalid narration service region."
    );
  }
  for (const [slotId, slot] of Object.entries(value.slots)) {
    if (
      !isBuiltInSecretSlotId(slotId) ||
      typeof slot !== "object" ||
      slot === null ||
      Object.keys(slot).join(",") !== "ciphertextBase64" ||
      !("ciphertextBase64" in slot) ||
      typeof slot.ciphertextBase64 !== "string" ||
      slot.ciphertextBase64.length === 0 ||
      !isCanonicalBase64(slot.ciphertextBase64)
    ) {
      throw new SecretProblem(
        "secret.store_invalid",
        "The encrypted secret document contains an invalid slot."
      );
    }
  }
  return {
    schemaVersion: 1,
    narrationServiceRegion,
    slots: value.slots as Record<string, { ciphertextBase64: string }>
  };
}

function hasSupportedDocumentKeys(value: object): boolean {
  const keys = Object.keys(value).sort().join(",");
  return (
    keys === "schemaVersion,slots" ||
    keys === "minimaxApiRegion,schemaVersion,slots" ||
    keys === "narrationServiceRegion,schemaVersion,slots"
  );
}

function isCanonicalBase64(value: string): boolean {
  return (
    /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(
      value
    ) && Buffer.from(value, "base64").toString("base64") === value
  );
}

async function atomicWritePrivateFile(
  filePath: string,
  contents: string
): Promise<void> {
  const directory = dirname(filePath);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await chmod(directory, 0o700);
  const temporaryPath = join(
    directory,
    `.secrets.tmp-${randomUUID()}`
  );
  let handle: FileHandle | null = null;
  try {
    handle = await open(temporaryPath, "wx", 0o600);
    await handle.writeFile(contents, "utf8");
    await handle.sync();
    await handle.close();
    handle = null;
    await chmod(temporaryPath, 0o600);
    await rename(temporaryPath, filePath);
    const directoryHandle = await open(directory, "r");
    try {
      await directoryHandle.sync();
    } finally {
      await directoryHandle.close();
    }
  } catch (error) {
    await handle?.close();
    await rm(temporaryPath, { force: true });
    throw error;
  }
}

function asSecretProblem(code: string, error: unknown): SecretProblem {
  return error instanceof SecretProblem
    ? error
    : new SecretProblem(code, "The secret store operation failed.", {
        cause: error
      });
}
