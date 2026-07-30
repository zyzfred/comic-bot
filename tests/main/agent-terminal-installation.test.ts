import { expect, test } from "vitest";

import { selectInteractiveAgentInstallation } from "../../src/main/agent-terminal-installation";
import type { AgentProfile } from "../../src/shared/agent-profile-contract";
import type { CliInstallationRecord } from "../../src/agents/cli-installation-store";

const profile = {
  runner: {
    kind: "codex",
    installationId: "cli_installation_codex_default",
  },
} as Pick<AgentProfile, "runner">;

const installations: CliInstallationRecord[] = [
  {
    installationId: "cli_installation_codex_default",
    kind: "codex",
    executablePath: "/private/codex",
    version: "1.2.3",
    capabilities: ["interactive", "production_batch_v1"],
  },
  {
    installationId: "cli_installation_kimi_default",
    kind: "kimi",
    executablePath: "/private/kimi",
    version: "1.2.3",
    capabilities: ["interactive"],
  },
  {
    installationId: "cli_installation_custom_fixture",
    kind: "custom",
    executablePath: "/private/story-helper",
    version: "1.2.3",
    capabilities: ["interactive"],
  },
];

test.each([
  ["Kimi", "cli_installation_kimi_default", "kimi"],
  ["custom", "cli_installation_custom_fixture", "custom"],
] as const)(
  "the Agent console can select a console-only %s installation independently of the production Profile",
  (_label, installationId, kind) => {
    expect(
      selectInteractiveAgentInstallation(
        installations,
        profile,
        installationId,
      ),
    ).toMatchObject({
      installation: { installationId, kind },
      usesProfileBinding: false,
    });
  },
);

test("the Agent console falls back to the Profile installation for older callers", () => {
  expect(
    selectInteractiveAgentInstallation(installations, profile),
  ).toMatchObject({
    installation: {
      installationId: "cli_installation_codex_default",
      kind: "codex",
    },
    usesProfileBinding: true,
  });
});

test("the Agent console rejects an installation without interactive capability", () => {
  expect(
    selectInteractiveAgentInstallation(
      [
        {
          ...installations[1]!,
          capabilities: ["stream_json"],
        },
      ],
      profile,
      "cli_installation_kimi_default",
    ),
  ).toBeNull();
});
