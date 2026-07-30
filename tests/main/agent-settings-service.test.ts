import { describe, expect, it, vi } from "vitest";

import type { CliInstallationRecord } from "../../src/agents/cli-installation-store";
import { AgentSettingsService } from "../../src/main/agent-settings-service";
import type { AgentProfile } from "../../src/shared/agent-profile-contract";
import type { UpdateAgentProfileRequest } from "../../src/shared/agent-settings-contract";

const hash = "a".repeat(64);

function profile(): AgentProfile {
  return {
    id: "agent_profile_script_editor",
    label: "剧本整理",
    role: "script_editor",
    enabled: true,
    runner: {
      kind: "codex",
      installationId: "cli_installation_codex_default",
      mode: "batch",
      workingDirectoryPolicy: "isolated_stage",
      structuredOutput: "jsonl_and_schema",
      sessionResume: false
    },
    model: {
      strategy: "provider_default",
      reasoningEffort: "provider_default"
    },
    skills: [
      { id: "staticcomic-script-editor", sha256: hash, invocation: "explicit" }
    ],
    promptTemplate: "整理剧本。",
    outputSchemaPath: "agents/schemas/script-analysis.schema.json",
    permissions: {
      filesystem: "stage_workspace_write",
      network: "provider_only"
    },
    secretSlotIds: [],
    timeoutSeconds: 600,
    retryLimit: 1,
    userEditable: true
  };
}

function installation(
  overrides: Partial<CliInstallationRecord> = {}
): CliInstallationRecord {
  return {
    installationId: "cli_installation_codex_default",
    kind: "codex",
    executablePath: "/Users/private/bin/codex",
    version: "1.2.3",
    capabilities: ["batch_jsonl", "interactive"],
    ...overrides
  };
}

describe("AgentSettingsService", () => {
  it("rejects a console-only Kimi installation before updating a production Profile", async () => {
    const current = profile();
    const execute = vi.fn();
    const service = new AgentSettingsService({
      loadProfiles: vi.fn(async () => ({
        revision: "b".repeat(64),
        profiles: [current]
      })),
      loadSkills: vi.fn(async () => [
        { id: "staticcomic-script-editor", sha256: hash }
      ]),
      updateProfile: execute,
      installationStore: {
        list: vi.fn(async () => [
          installation({
            installationId: "cli_installation_kimi_default",
            kind: "kimi",
            executablePath: "/private/kimi",
            capabilities: ["interactive", "stream_json"]
          })
        ]),
        addCustom: vi.fn()
      },
      synchronizeCliInstallations: vi.fn(async () => undefined)
    });

    await expect(
      service.update({
        expectedRevision: "b".repeat(64),
        profile: {
          ...current,
          runner: {
            ...current.runner,
            kind: "kimi",
            installationId: "cli_installation_kimi_default",
            structuredOutput: "stream_json"
          }
        }
      })
    ).rejects.toMatchObject({ code: "agent.cli_production_unavailable" });
    expect(execute).not.toHaveBeenCalled();
  });

  it("returns only path-free CLI projections after synchronizing discoveries", async () => {
    const synchronize = vi.fn(async () => undefined);
    const list = vi.fn(async () => [
      installation(),
      installation({
        installationId: "cli_installation_custom_fixture",
        kind: "custom",
        executablePath: "/Users/private/tools/story-helper",
        version: "2.0.0",
        capabilities: ["interactive"]
      })
    ]);
    const service = new AgentSettingsService({
      loadProfiles: vi.fn(async () => ({
        revision: "b".repeat(64),
        profiles: [profile()]
      })),
      loadSkills: vi.fn(async () => [
        { id: "staticcomic-script-editor", sha256: hash }
      ]),
      updateProfile: vi.fn(),
      installationStore: { list, addCustom: vi.fn() },
      synchronizeCliInstallations: synchronize
    });

    const snapshot = await service.inspect();

    expect(synchronize).toHaveBeenCalledOnce();
    expect(snapshot.installations).toEqual([
      {
        installationId: "cli_installation_codex_default",
        kind: "codex",
        label: "Codex CLI",
        version: "1.2.3",
        capabilities: ["batch_jsonl", "interactive"]
      },
      {
        installationId: "cli_installation_custom_fixture",
        kind: "custom",
        label: "story-helper",
        version: "2.0.0",
        capabilities: ["interactive"]
      }
    ]);
    expect(JSON.stringify(snapshot)).not.toContain("/Users/private");
    expect(JSON.stringify(snapshot)).not.toContain("executablePath");
  });

  it("rebuilds an admitted production update from the current profile and only changes editable bindings", async () => {
    const current = profile();
    const execute = vi.fn(async (_request: UpdateAgentProfileRequest) => ({
      commandId: "command_test",
      status: "accepted" as const
    }));
    const service = new AgentSettingsService({
      loadProfiles: vi.fn(async () => ({
        revision: "b".repeat(64),
        profiles: [current]
      })),
      loadSkills: vi.fn(async () => [
        { id: "staticcomic-script-editor", sha256: hash }
      ]),
      updateProfile: execute,
      installationStore: {
        list: vi.fn(async () => [
          installation({
            capabilities: [
              "production_batch_v1",
              "interactive",
              "model_selection"
            ]
          })
        ]),
        addCustom: vi.fn()
      },
      synchronizeCliInstallations: vi.fn(async () => undefined)
    });
    const submitted: AgentProfile = {
      ...current,
      label: "不应覆盖",
      promptTemplate: "不应覆盖",
      permissions: { filesystem: "read_only", network: "enabled" },
      secretSlotIds: ["secret_slot_custom_agent_token"],
      runner: {
        ...current.runner,
        kind: "codex",
        installationId: "cli_installation_codex_default"
      },
      model: {
        strategy: "provider_default",
        reasoningEffort: "provider_default"
      },
      skills: [
        { id: "staticcomic-script-editor", sha256: hash, invocation: "implicit" }
      ]
    };

    await service.update({ expectedRevision: "b".repeat(64), profile: submitted });

    const request = execute.mock.calls[0]?.[0];
    expect(request).toMatchObject({
      expectedRevision: "b".repeat(64),
      profile: {
          label: "剧本整理",
          promptTemplate: "整理剧本。",
          permissions: {
            filesystem: "stage_workspace_write",
            network: "provider_only"
          },
          secretSlotIds: [],
          runner: {
            kind: "codex",
            installationId: "cli_installation_codex_default",
            mode: "batch",
            workingDirectoryPolicy: "isolated_stage",
            structuredOutput: "jsonl_and_schema",
            sessionResume: false
          },
          model: {
            strategy: "provider_default",
            reasoningEffort: "provider_default"
          },
        skills: [
          {
            id: "staticcomic-script-editor",
            sha256: hash,
            invocation: "implicit"
          }
        ]
      }
    });
  });

  it("rejects a custom production binding even if its registry entry claims model selection", async () => {
    const current = profile();
    const execute = vi.fn();
    const service = new AgentSettingsService({
      loadProfiles: vi.fn(async () => ({
        revision: "b".repeat(64),
        profiles: [current]
      })),
      loadSkills: vi.fn(async () => [
        { id: "staticcomic-script-editor", sha256: hash }
      ]),
      updateProfile: execute,
      installationStore: {
        list: vi.fn(async () => [
          installation({
            installationId: "cli_installation_custom_fixture",
            kind: "custom",
            executablePath: "/private/tool",
            capabilities: ["interactive", "model_selection"]
          })
        ]),
        addCustom: vi.fn()
      },
      synchronizeCliInstallations: vi.fn(async () => undefined)
    });

    await expect(
      service.update({
        expectedRevision: "b".repeat(64),
        profile: {
          ...current,
          runner: {
            ...current.runner,
            kind: "custom",
            installationId: "cli_installation_custom_fixture"
          },
          model: { strategy: "pinned", model: "custom-model" }
        }
      })
    ).rejects.toMatchObject({ code: "agent.cli_production_unavailable" });
    expect(execute).not.toHaveBeenCalled();
  });

  it("registers a selected custom executable with interactive capability only", async () => {
    const addCustom = vi.fn(async () =>
      installation({
        installationId: "cli_installation_custom_fixture",
        kind: "custom",
        executablePath: "/private/story-helper",
        capabilities: ["interactive"]
      })
    );
    const service = new AgentSettingsService({
      loadProfiles: vi.fn(),
      loadSkills: vi.fn(),
      updateProfile: vi.fn(),
      installationStore: { list: vi.fn(), addCustom },
      synchronizeCliInstallations: vi.fn()
    });

    const projection = await service.registerCustom("/private/story-helper");

    expect(addCustom).toHaveBeenCalledWith({
      executablePath: "/private/story-helper",
      capabilities: ["interactive"]
    });
    expect(projection).not.toHaveProperty("executablePath");
    expect(projection.label).toBe("story-helper");
  });
});
