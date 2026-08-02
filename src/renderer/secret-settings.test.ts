import { describe, expect, test } from "vitest";

import copy from "../../docs/copy.zh-CN.json";
import type { SecretStoreStatus } from "../shared/settings-contract";
import {
  imageGenerationLoginPresentation,
  secretProblemCopyFor,
  secretSlotState,
} from "./app";

describe("Secret settings presentation", () => {
  test("unavailable operating-system protection has stable recovery copy", () => {
    const resolved = secretProblemCopyFor(
      "secret.protection_unavailable",
      "put"
    );

    expect(copy[resolved.title]).toBe("无法使用密钥");
    expect(copy[resolved.body]).toBe(
      "这台 Mac 暂时无法安全保存密钥。请重新启动应用后再试一次。"
    );
  });

  test.each([
    ["load", "无法读取密钥状态"],
    ["put", "无法保存密钥"],
    ["remove", "无法移除密钥"]
  ] as const)("%s failures explain the operation that failed", (context, title) => {
    const resolved = secretProblemCopyFor("secret.store_unavailable", context);

    expect(copy[resolved.title]).toBe(title);
  });

  test("configured status is projected by slot without exposing a value", () => {
    const status: SecretStoreStatus = {
      available: true,
      narrationServiceRegion: "international",
      slots: [{ id: "secret_slot_minimax_api_key", configured: true }]
    };

    expect(secretSlotState(status, "secret_slot_minimax_api_key")).toBe(
      "configured"
    );
    expect(secretSlotState(status, "secret_slot_codex_api_key")).toBe(
      "notConfigured"
    );
    expect(JSON.stringify(status)).not.toContain("value");
  });

  test("unavailable protection overrides stale configured status", () => {
    const status: SecretStoreStatus = {
      available: false,
      narrationServiceRegion: "international",
      slots: [{ id: "secret_slot_minimax_api_key", configured: true }]
    };

    expect(secretSlotState(status, "secret_slot_minimax_api_key")).toBe(
      "unavailable"
    );
  });

  test("image-generation login status tells the user to complete verification in the dedicated browser", () => {
    const presentation = imageGenerationLoginPresentation({
      status: "verification_required",
    });

    expect(copy[presentation.title]).toBe("需要完成验证");
    expect(copy[presentation.body]).toBe(
      "请在即梦专用 Chrome 中完成验证，然后回到这里再次检查。",
    );
  });
});
