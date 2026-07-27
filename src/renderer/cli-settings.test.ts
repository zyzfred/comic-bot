import { expect, test } from "vitest";

import copy from "../../docs/copy.zh-CN.json";
import type { CliCapability } from "../shared/settings-contract";
import {
  cliCapabilityPresentation,
  cliDiscoveryProblemCopyFor
} from "./app";

test("an available CLI exposes its status and version without its executable path", () => {
  const capability: CliCapability = {
    kind: "codex",
    status: "available",
    version: "0.144.1"
  };

  expect(cliCapabilityPresentation(capability)).toEqual({
    status: "available",
    statusCopy: "status.available",
    detailCopy: "cli.available.body",
    version: "0.144.1"
  });
  expect("executable" in capability).toBe(false);
});

test.each([
  ["not_found", "status.notFound", "cli.notFound.body"],
  ["unsupported", "status.unsupported", "cli.unsupported.body"],
  ["needs_check", "status.needsCheck", "cli.needsCheck.body"]
] as const)(
  "%s capabilities map to an actionable Chinese state",
  (status, statusCopy, detailCopy) => {
    const capability: CliCapability =
      status === "not_found"
        ? {
            kind: "kimi",
            status,
            version: null
          }
        : {
            kind: "kimi",
            status,
            version: status === "unsupported" ? "0.1.0" : null
          };

    expect(cliCapabilityPresentation(capability)).toMatchObject({
      status,
      statusCopy,
      detailCopy
    });
  }
);

test("CLI discovery failures use stable Simplified Chinese recovery copy", () => {
  const resolved = cliDiscoveryProblemCopyFor("cli.discovery_failed");

  expect(copy[resolved.title]).toBe("无法检查命令行程序");
  expect(copy[resolved.body]).toBe(
    "请再试一次。若问题仍然存在，请检查应用权限。"
  );
});
