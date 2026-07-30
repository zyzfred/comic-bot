import { expect, test } from "vitest";

import copy from "../../docs/copy.zh-CN.json";
import type { AgentProfile } from "../shared/agent-profile-contract";
import type {
  AgentSettingsSnapshot,
  CliInstallationProjection
} from "../shared/agent-settings-contract";
import {
  agentProfileFormsMatch,
  agentProfileFormWithInstallation,
  nextAgentProfileTabIndex,
  agentSettingsWithInstallation,
  agentSettingsProblemCopyFor,
  buildAgentProfileUpdateRequest,
  productionAgentInstallations
} from "./app";

const hashA = "a".repeat(64);
const hashB = "b".repeat(64);

test("a Codex Agent Profile update binds the fixed installation, model, and discovered Skills without changing credential requirements", () => {
  const settings = agentSettingsSnapshot();

  expect(
    buildAgentProfileUpdateRequest(settings, "agent_profile_script_editor", {
      installationId: "cli_installation_codex_default",
      modelStrategy: "pinned",
      pinnedModel: "  gpt-5.6  ",
      selectedSkillIds: ["staticcomic-review", "staticcomic-script-editor"]
    })
  ).toEqual({
    expectedRevision: "profiles-revision-1",
    profile: {
      ...baseProfile,
      runner: {
        ...baseProfile.runner,
        kind: "codex",
        installationId: "cli_installation_codex_default"
      },
      model: {
        strategy: "pinned",
        model: "gpt-5.6",
        reasoningEffort: "provider_default"
      },
      skills: [
        {
          id: "staticcomic-review",
          sha256: hashB,
          invocation: "explicit"
        },
        {
          id: "staticcomic-script-editor",
          sha256: hashA,
          invocation: "implicit"
        }
      ],
      secretSlotIds: ["secret_slot_existing_requirement"]
    }
  });
});

test.each([
  ["Kimi", "cli_installation_kimi_default"],
  ["custom", "cli_installation_local-tool"]
] as const)(
  "a console-only %s installation cannot be submitted for a production Profile",
  (_label, selectedInstallationId) => {
    const request = buildAgentProfileUpdateRequest(
      agentSettingsSnapshot(),
      "agent_profile_script_editor",
      {
        installationId: selectedInstallationId,
        modelStrategy: "provider_default",
        pinnedModel: "ignored-model",
        selectedSkillIds: ["staticcomic-script-editor"]
      }
    );

    expect(request).toBeNull();
  }
);

test("production Profile choices contain only admitted installations", () => {
  expect(
    productionAgentInstallations(agentSettingsSnapshot().installations).map(
      ({ installationId }) => installationId
    )
  ).toEqual(["cli_installation_codex_default"]);
});

test("an Agent Profile without a discovered Skill cannot be saved", () => {
  expect(
    buildAgentProfileUpdateRequest(
      agentSettingsSnapshot(),
      "agent_profile_script_editor",
      {
        installationId: "cli_installation_codex_default",
        modelStrategy: "provider_default",
        pinnedModel: "",
        selectedSkillIds: []
      }
    )
  ).toBeNull();
});

test("a pinned model cannot be saved for an installation without model-selection capability", () => {
  const settings = agentSettingsSnapshot();
  settings.installations[2] = {
    ...settings.installations[2]!,
    capabilities: ["interactive", "model_selection"]
  };

  expect(
    buildAgentProfileUpdateRequest(settings, "agent_profile_script_editor", {
      installationId: "cli_installation_local-tool",
      modelStrategy: "pinned",
      pinnedModel: "custom-model",
      selectedSkillIds: ["staticcomic-script-editor"]
    })
  ).toBeNull();
});

test("choosing an installation without model selection returns the form to provider default", () => {
  expect(
    agentProfileFormWithInstallation(
      {
        installationId: "cli_installation_codex_default",
        modelStrategy: "pinned",
        pinnedModel: "gpt-5.6",
        selectedSkillIds: ["staticcomic-script-editor"]
      },
      {
        ...installation(
          "cli_installation_local-tool",
          "custom",
          "Local Tool"
        ),
        capabilities: ["interactive", "model_selection"]
      }
    )
  ).toEqual({
    installationId: "cli_installation_local-tool",
    modelStrategy: "provider_default",
    pinnedModel: "gpt-5.6",
    selectedSkillIds: ["staticcomic-script-editor"]
  });
});

test("provider-default forms ignore a cached pinned-model draft", () => {
  expect(
    agentProfileFormsMatch(
      {
        installationId: "cli_installation_codex_default",
        modelStrategy: "provider_default",
        pinnedModel: "",
        selectedSkillIds: ["staticcomic-script-editor"]
      },
      {
        installationId: "cli_installation_codex_default",
        modelStrategy: "provider_default",
        pinnedModel: "gpt-5.6",
        selectedSkillIds: ["staticcomic-script-editor"]
      }
    )
  ).toBe(true);
});

test.each([
  ["ArrowRight", 0, 5, 1],
  ["ArrowRight", 4, 5, 0],
  ["ArrowLeft", 0, 5, 4],
  ["Home", 3, 5, 0],
  ["End", 1, 5, 4],
  ["Enter", 1, 5, null]
] as const)(
  "%s resolves the next accessible Agent Profile tab",
  (key, currentIndex, count, expectedIndex) => {
    expect(nextAgentProfileTabIndex(key, currentIndex, count)).toBe(
      expectedIndex
    );
  }
);

test("a chosen custom CLI refreshes the installation options without mutating the snapshot", () => {
  const settings = agentSettingsSnapshot();
  const chosen = installation(
    "cli_installation_new-local-tool",
    "custom",
    "New Local Tool"
  );

  const refreshed = agentSettingsWithInstallation(settings, chosen);

  expect(refreshed.installations).toEqual([...settings.installations, chosen]);
  expect(settings.installations).toHaveLength(3);
});

test("a stale Agent Profile update explains that the latest settings must be reloaded", () => {
  const resolved = agentSettingsProblemCopyFor(
    "agent.profiles_stale",
    "save"
  );

  expect(copy[resolved.title]).toBe("Agent 配置已更新");
  expect(copy[resolved.body]).toBe(
    "项目中的 Agent 配置已发生变化。请重新载入后再修改。"
  );
});

test("a revoked production admission explains the console-only boundary", () => {
  const resolved = agentSettingsProblemCopyFor(
    "agent.cli_production_unavailable",
    "save"
  );

  expect(copy[resolved.title]).toBe("无法用于生产任务");
  expect(copy[resolved.body]).toBe(
    "当前命令行程序不可用于生产任务。请选择已通过生产检查的 Codex；Kimi 与自定义 CLI 仍可用于 Agent 控制台。"
  );
});

test.each([
  ["load", "无法读取 Agent 配置"],
  ["save", "无法保存 Agent 配置"],
  ["custom", "无法添加命令行程序"]
] as const)("%s failures hide raw errors behind stable copy", (context, title) => {
  const resolved = agentSettingsProblemCopyFor(
    "raw.provider.exception",
    context
  );

  expect(copy[resolved.title]).toBe(title);
  expect(`${copy[resolved.title]} ${copy[resolved.body]}`).not.toContain(
    "raw.provider.exception"
  );
});

const baseProfile: AgentProfile = {
  id: "agent_profile_script_editor",
  label: "剧本整理",
  role: "script_editor",
  enabled: true,
  runner: {
    kind: "kimi",
    installationId: "cli_installation_kimi_default",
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
      sha256: hashA,
      invocation: "implicit"
    }
  ],
  promptTemplate: "整理剧本。",
  outputSchemaPath: "agents/schemas/script-analysis.schema.json",
  permissions: {
    filesystem: "stage_workspace_write",
    network: "provider_only"
  },
  secretSlotIds: ["secret_slot_existing_requirement"],
  timeoutSeconds: 600,
  retryLimit: 1,
  userEditable: true
};

function agentSettingsSnapshot(): AgentSettingsSnapshot {
  return {
    profiles: {
      revision: "profiles-revision-1",
      profiles: [baseProfile]
    },
    skills: [
      { id: "staticcomic-script-editor", sha256: hashA },
      { id: "staticcomic-review", sha256: hashB }
    ],
    installations: [
      installation("cli_installation_codex_default", "codex", "Codex CLI"),
      installation("cli_installation_kimi_default", "kimi", "Kimi CLI"),
      installation("cli_installation_local-tool", "custom", "Local Tool")
    ]
  };
}

function installation(
  installationId: string,
  kind: CliInstallationProjection["kind"],
  label: string
): CliInstallationProjection {
  return {
    installationId,
    kind,
    label,
    version: "1.0.0",
    capabilities:
      kind === "codex"
        ? ["production_batch_v1", "model_selection"]
        : ["model_selection"]
  };
}
