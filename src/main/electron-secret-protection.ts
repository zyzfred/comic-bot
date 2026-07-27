import { safeStorage } from "electron";

import type { SecretProtection } from "../settings/secret-store";

export class ElectronSecretProtection implements SecretProtection {
  isAvailable(): Promise<boolean> {
    return safeStorage.isAsyncEncryptionAvailable();
  }

  encryptString(value: string): Promise<Buffer> {
    return safeStorage.encryptStringAsync(value);
  }

  async decryptString(value: Buffer) {
    const decrypted = await safeStorage.decryptStringAsync(value);
    return {
      value: decrypted.result,
      shouldReEncrypt: decrypted.shouldReEncrypt
    };
  }
}
