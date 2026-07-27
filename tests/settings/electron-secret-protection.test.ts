import { beforeEach, expect, test, vi } from "vitest";

const safeStorage = vi.hoisted(() => ({
  decryptStringAsync: vi.fn(),
  encryptStringAsync: vi.fn(),
  isAsyncEncryptionAvailable: vi.fn()
}));

vi.mock("electron", () => ({ safeStorage }));

import { ElectronSecretProtection } from "../../src/main/electron-secret-protection";

beforeEach(() => {
  vi.clearAllMocks();
});

test("Electron decryption preserves the shouldReEncrypt signal", async () => {
  safeStorage.decryptStringAsync.mockResolvedValue({
    result: "resolved-secret",
    shouldReEncrypt: true
  });

  const protection = new ElectronSecretProtection();

  await expect(protection.decryptString(Buffer.from("encrypted"))).resolves.toEqual(
    {
      value: "resolved-secret",
      shouldReEncrypt: true
    }
  );
});
