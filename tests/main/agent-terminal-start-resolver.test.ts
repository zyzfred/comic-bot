import { expect, test, vi } from "vitest";

import {
  resolveInteractiveAgentTerminalStart,
  type InteractiveAgentTerminalStartContext,
} from "../../src/main/agent-terminal-start-resolver";

const context: InteractiveAgentTerminalStartContext = {
  profiles: {
    revision: "profiles_revision_1",
    profiles: [
      {
        id: "agent_profile_script_editor",
        role: "script_editor",
        label: "剧本整理",
        enabled: true,
        runner: {
          kind: "codex",
          installationId: "cli_installation_codex_default",
          mode: "batch",
          workingDirectoryPolicy: "isolated_stage",
          structuredOutput: "jsonl_and_schema",
        },
        model: { strategy: "pinned", model: "gpt-production" },
        skills: [
          {
            id: "staticcomic-script-editor",
            sha256: "a".repeat(64),
            invocation: "explicit",
          },
        ],
        promptTemplate: "agents/prompts/script-editor.md",
        outputSchemaPath: "schemas/script-analysis.schema.json",
        permissions: {
          filesystem: "stage_workspace_write",
          network: "provider_only",
        },
        secretSlotIds: ["secret_slot_codex_api_key"],
        timeoutSeconds: 600,
      },
    ],
  },
  project: {
    revision: "project_revision_1",
    eventCursor: 1,
    project: {
      id: "project_fixture",
      title: "测试项目",
      packagePath: "/private/project.staticcomic",
      primaryAspectRatio: "16:9",
      createdAt: "2026-07-30T00:00:00.000Z",
      updatedAt: "2026-07-30T00:00:00.000Z",
      output: { width: 2560, height: 1440, fps: 30 },
    },
  },
  installations: [
    {
      installationId: "cli_installation_codex_default",
      kind: "codex",
      executablePath: "/private/codex",
      version: "1.2.3",
      capabilities: [
        "interactive",
        "model_selection",
        "production_batch_v1",
      ],
    },
    {
      installationId: "cli_installation_kimi_default",
      kind: "kimi",
      executablePath: "/private/kimi",
      version: "1.2.3",
      capabilities: ["interactive", "model_selection"],
    },
    {
      installationId: "cli_installation_custom_fixture",
      kind: "custom",
      executablePath: "/private/story-helper",
      version: "1.2.3",
      capabilities: ["interactive"],
    },
  ],
  homePath: "/private/home",
  localGrants: [],
  getSecret: vi.fn().mockResolvedValue("must-not-be-read"),
};

test.each([
  ["Kimi", "cli_installation_kimi_default", "kimi", "/private/kimi"],
  [
    "custom",
    "cli_installation_custom_fixture",
    "custom",
    "/private/story-helper",
  ],
] as const)(
  "the Agent console resolves selected %s independently of the production Profile",
  async (_label, installationId, runnerKind, executable) => {
    const getSecret = vi.fn().mockResolvedValue("must-not-be-read");

    const resolved = await resolveInteractiveAgentTerminalStart(
      {
        profileId: "agent_profile_script_editor",
        installationId,
        columns: 100,
        rows: 30,
      },
      { ...context, getSecret },
    );

    expect(resolved.invocation).toMatchObject({
      executable,
      args: [],
      cwd: "/private/project.staticcomic",
      columns: 100,
      rows: 30,
    });
    expect(resolved.invocation.environment).not.toHaveProperty("CODEX_API_KEY");
    expect(resolved.invocation.environment).not.toHaveProperty(
      "KIMI_MODEL_API_KEY",
    );
    expect(resolved.projection).toMatchObject({
      profileId: "agent_profile_script_editor",
      runnerKind,
      model: "跟随服务默认",
    });
    expect(getSecret).not.toHaveBeenCalled();
  },
);
