import { expect, test } from "vitest";

import {
  AgentRunnerProblem,
  buildInteractiveInvocation,
  resolveGrantedSecretSlot
} from "../../src/agents/agent-runner-adapter";

test("a portable Profile declaration cannot release a secret without a matching local grant", () => {
  const request = {
    kind: "codex" as const,
    installationId: "cli_installation_codex_default",
    profileSecretSlotIds: ["secret_slot_codex_api_key"]
  };

  expect(resolveGrantedSecretSlot({ ...request, localGrants: [] })).toBeNull();
  expect(
    resolveGrantedSecretSlot({
      ...request,
      localGrants: [
        {
          installationId: "cli_installation_codex_default",
          secretSlotId: "secret_slot_codex_api_key"
        }
      ]
    })
  ).toBe("secret_slot_codex_api_key");
});

test("Codex interactive invocation receives only its fixed credential and safe environment", () => {
  const sentinel = "codex-secret-visible-only-to-target";
  const invocation = buildInteractiveInvocation({
    kind: "codex",
    capabilities: ["interactive", "model_selection"],
    executablePath: "/opt/homebrew/bin/codex",
    projectPath: "/tmp/project.staticcomic",
    homePath: "/Users/creator",
    model: { strategy: "provider_default" },
    secret: sentinel,
    columns: 100,
    rows: 30
  });

  expect(invocation.environment).toEqual({
    CODEX_API_KEY: sentinel,
    HOME: "/Users/creator",
    LANG: "zh_CN.UTF-8",
    LC_ALL: "zh_CN.UTF-8",
    PATH: "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin",
    TERM: "xterm-256color"
  });
  expect(invocation.args).toEqual([]);
  expect(invocation.redactionValues).toEqual([sentinel]);
});

test("Kimi pinned models use the documented temporary model credential channel", () => {
  const sentinel = "kimi-secret-visible-only-to-target";
  const invocation = buildInteractiveInvocation({
    kind: "kimi",
    capabilities: ["interactive", "model_selection"],
    executablePath: "/Users/creator/.kimi-code/bin/kimi",
    projectPath: "/tmp/project.staticcomic",
    homePath: "/Users/creator",
    model: { strategy: "pinned", model: "kimi-k2.5" },
    secret: sentinel,
    columns: 80,
    rows: 24
  });

  expect(invocation.args).toEqual(["--model", "kimi-k2.5"]);
  expect(invocation.environment).toMatchObject({
    KIMI_MODEL_API_KEY: sentinel,
    KIMI_MODEL_NAME: "kimi-k2.5"
  });
  expect(invocation.environment).not.toHaveProperty("KIMI_API_KEY");
});

test("Kimi temporary credentials require an explicit model channel", () => {
  expect(() =>
    buildInteractiveInvocation({
      kind: "kimi",
      capabilities: ["interactive", "model_selection"],
      executablePath: "/Users/creator/.kimi-code/bin/kimi",
      projectPath: "/tmp/project.staticcomic",
      homePath: "/Users/creator",
      model: { strategy: "provider_default" },
      secret: "temporary-kimi-secret",
      columns: 80,
      rows: 24
    })
  ).toThrowError(new AgentRunnerProblem("agent.invocation_rejected"));
});

test("custom CLIs reject provider-specific pinned model semantics", () => {
  expect(() =>
    buildInteractiveInvocation({
      kind: "custom",
      capabilities: ["interactive"],
      executablePath: "/usr/local/bin/custom-agent",
      projectPath: "/tmp/project.staticcomic",
      homePath: "/Users/creator",
      model: { strategy: "pinned", model: "custom-model" },
      secret: null,
      columns: 80,
      rows: 24
    })
  ).toThrowError(new AgentRunnerProblem("agent.invocation_rejected"));
});

test("a built-in CLI rejects a pinned model when its current installation lacks the capability", () => {
  expect(() =>
    buildInteractiveInvocation({
      kind: "codex",
      capabilities: ["interactive"],
      executablePath: "/opt/homebrew/bin/codex",
      projectPath: "/tmp/project.staticcomic",
      homePath: "/Users/creator",
      model: { strategy: "pinned", model: "gpt-5.6" },
      secret: null,
      columns: 80,
      rows: 24
    })
  ).toThrowError(new AgentRunnerProblem("agent.invocation_rejected"));
});

test("an interactive invocation requires the current installation to declare interactive capability", () => {
  expect(() =>
    buildInteractiveInvocation({
      kind: "codex",
      capabilities: ["batch_jsonl", "model_selection"],
      executablePath: "/opt/homebrew/bin/codex",
      projectPath: "/tmp/project.staticcomic",
      homePath: "/Users/creator",
      model: { strategy: "provider_default" },
      secret: null,
      columns: 80,
      rows: 24
    })
  ).toThrowError(new AgentRunnerProblem("agent.invocation_rejected"));
});

test.each([" padded-model ", "m".repeat(129)])(
  "the invocation boundary rejects an unsafe pinned model value",
  (model) => {
    expect(() =>
      buildInteractiveInvocation({
        kind: "codex",
        capabilities: ["interactive", "model_selection"],
        executablePath: "/opt/homebrew/bin/codex",
        projectPath: "/tmp/project.staticcomic",
        homePath: "/Users/creator",
        model: { strategy: "pinned", model },
        secret: null,
        columns: 80,
        rows: 24
      })
    ).toThrowError(new AgentRunnerProblem("agent.invocation_rejected"));
  }
);

test("a custom installation cannot receive a Project-declared secret without a local grant", () => {
  expect(() =>
    buildInteractiveInvocation({
      kind: "custom",
      capabilities: ["interactive"],
      executablePath: "/usr/local/bin/custom-agent",
      projectPath: "/tmp/project.staticcomic",
      homePath: "/Users/creator",
      model: { strategy: "provider_default" },
      secret: "must-not-be-released",
      columns: 80,
      rows: 24
    })
  ).toThrowError(
    new AgentRunnerProblem("agent.credential_grant_required")
  );
});
