import { describe, expect, it, vi } from "vitest";

import { RemoteBatchAgentRunner } from "../../src/engine/remote-batch-agent-runner";
import { productionUtilityProtocolVersion } from "../../src/engine/utility-transport";

describe("RemoteBatchAgentRunner", () => {
  it("only resolves a batch request from the matching parent response", async () => {
    const postMessage = vi.fn();
    const runner = new RemoteBatchAgentRunner(postMessage);

    const resolution = runner.resolve({
      profileId: "profile_script_editor",
      projectPath: "/tmp/story.static-comic",
      expectedProjectIdentity: fixtureProjectIdentity(
        "/tmp/story.static-comic",
      ),
    });
    const request = postMessage.mock.calls[0]?.[0];
    expect(request).toMatchObject({
      kind: "batch-agent-request",
      protocolVersion: productionUtilityProtocolVersion,
      operation: "resolve",
      payload: {
        profileId: "profile_script_editor",
        projectPath: "/tmp/story.static-comic",
        expectedProjectIdentity: fixtureProjectIdentity(
          "/tmp/story.static-comic",
        ),
      },
    });
    expect(request).not.toHaveProperty("executablePath");
    expect(request).not.toHaveProperty("secret");

    runner.receive({
      kind: "batch-agent-response",
      protocolVersion: productionUtilityProtocolVersion,
      id: "late-or-unknown-request",
      ok: true,
      value: {
        kind: "codex",
        installationId: "wrong",
        version: "0",
        model: "wrong",
        adapterVersion: "0",
        executionFingerprint: "b".repeat(64),
      },
    });
    await expect(
      Promise.race([resolution.then(() => "resolved"), tick()]),
    ).resolves.toBe("pending");

    runner.receive({
      kind: "batch-agent-response",
      protocolVersion: productionUtilityProtocolVersion,
      id: request.id,
      ok: true,
      value: {
        kind: "codex",
        installationId: "codex_default",
        version: "1.0.0",
        model: "gpt-5",
        adapterVersion: "script-analysis-v1",
        executionFingerprint: "a".repeat(64),
      },
    });

    await expect(resolution).resolves.toEqual({
      kind: "codex",
      installationId: "codex_default",
      version: "1.0.0",
      model: "gpt-5",
      adapterVersion: "script-analysis-v1",
      executionFingerprint: "a".repeat(64),
    });
  });

  it("rejects pending work when the main-process boundary closes", async () => {
    const postMessage = vi.fn();
    const runner = new RemoteBatchAgentRunner(postMessage);
    const run = runner.run({
      runId: "agent_run_1",
      expectedOutputSchemaSha256: "b".repeat(64),
      expectedRuntimeIdentity: {
        kind: "codex",
        installationId: "codex_default",
        version: "1.0.0",
        model: "gpt-5",
        adapterVersion: "script-analysis-v1",
        executionFingerprint: "a".repeat(64),
      },
      profileId: "profile_script_editor",
      projectPath: "/tmp/story.static-comic",
      expectedProjectIdentity: fixtureProjectIdentity(
        "/tmp/story.static-comic",
      ),
      source: {
        id: "source_1",
        originalFilename: "story.txt",
        importedAt: "2026-07-28T00:00:00.000Z",
        sha256: "a".repeat(64),
        relativePath: "sources/source_1.txt",
        analysisStatus: "ready",
      },
      sourceText: "正文",
      structure: {
        narrationText: "正文",
        sections: [],
      },
    });
    const request = postMessage.mock.calls[0]?.[0];

    runner.close();

    await expect(run).rejects.toMatchObject({
      code: "agent.batch_parent_unavailable",
    });
    expect(postMessage).toHaveBeenLastCalledWith({
      kind: "batch-agent-cancel",
      protocolVersion: productionUtilityProtocolVersion,
      id: request.id,
    });
    runner.receive({
      kind: "batch-agent-response",
      protocolVersion: productionUtilityProtocolVersion,
      id: request.id,
      ok: true,
      value: { structuredOutput: {} },
    });
    await expect(
      runner.resolve({
        profileId: "profile",
        projectPath: "/tmp/project",
        expectedProjectIdentity: fixtureProjectIdentity("/tmp/project"),
      }),
    ).rejects.toMatchObject({ code: "agent.batch_parent_unavailable" });
  });

  it("cancels only the matching Agent run and keeps its request pending for the terminal response", async () => {
    const postMessage = vi.fn();
    const runner = new RemoteBatchAgentRunner(postMessage);
    const run = runner.run(fixtureRunRequest("agent_run_exact_cancel"));
    const request = postMessage.mock.calls[0]?.[0];

    await expect(runner.cancel("agent_run_successor")).resolves.toBe(false);
    expect(postMessage).toHaveBeenCalledTimes(1);

    await expect(runner.cancel("agent_run_exact_cancel")).resolves.toBe(true);
    expect(postMessage).toHaveBeenLastCalledWith({
      kind: "batch-agent-cancel",
      protocolVersion: productionUtilityProtocolVersion,
      id: request.id,
    });
    await expect(
      Promise.race([run.then(() => "resolved", () => "rejected"), tick()]),
    ).resolves.toBe("pending");

    runner.receive({
      kind: "batch-agent-response",
      protocolVersion: productionUtilityProtocolVersion,
      id: request.id,
      ok: false,
      problem: {
        code: "agent.batch_cancelled",
        message: "agent.batch_cancelled",
        retryable: false,
      },
    });
    await expect(run).rejects.toMatchObject({
      code: "agent.batch_cancelled",
      retryable: false,
    });
  });

  it("preserves only the structured retry policy from a batch failure", async () => {
    const postMessage = vi.fn();
    const runner = new RemoteBatchAgentRunner(postMessage);
    const resolution = runner.resolve({
      profileId: "agent_profile_script_editor",
      projectPath: "/tmp/story.staticcomic",
      expectedProjectIdentity: fixtureProjectIdentity("/tmp/story.staticcomic"),
    });
    const request = postMessage.mock.calls[0]?.[0];

    runner.receive({
      kind: "batch-agent-response",
      protocolVersion: productionUtilityProtocolVersion,
      id: request.id,
      ok: false,
      problem: {
        code: "agent.batch_timed_out",
        message: "agent.batch_timed_out",
        retryable: true,
        rawProviderOutput: "must not cross the boundary",
      },
    });

    await expect(resolution).rejects.toMatchObject({
      code: "agent.batch_timed_out",
      retryable: true,
    });
  });

  it.each([
    "staticcomic-batch/\u0001v7",
    "staticcomic-batch/\u0085v7",
  ])(
    "rejects a malformed historical Adapter compatibility value from Main",
    async (priorAdapterVersion) => {
      const postMessage = vi.fn();
      const runner = new RemoteBatchAgentRunner(postMessage);
      const resolution = runner.resolve({
        profileId: "agent_profile_script_editor",
        projectPath: "/tmp/story.staticcomic",
        expectedProjectIdentity: fixtureProjectIdentity(
          "/tmp/story.staticcomic",
        ),
      });
      const request = postMessage.mock.calls[0]?.[0];

      runner.receive({
        kind: "batch-agent-response",
        protocolVersion: productionUtilityProtocolVersion,
        id: request.id,
        ok: true,
        value: {
          kind: "codex",
          installationId: "codex_default",
          version: "1.0.0",
          model: "gpt-5",
          adapterVersion: "staticcomic-batch/v8",
          executionFingerprint: "a".repeat(64),
          legacyArtifactResume: {
            priorAdapterVersions: [priorAdapterVersion],
          },
        },
      });

      await expect(resolution).rejects.toMatchObject({
        code: "agent.batch_response_invalid",
      });
    },
  );
});

async function tick(): Promise<"pending"> {
  await new Promise((resolve) => setTimeout(resolve, 0));
  return "pending";
}

function fixtureProjectIdentity(packagePath: string) {
  return {
    schemaVersion: 2,
    projectId: "project_remote_batch_fixture",
    packagePath,
    device: "1",
    inode: "1",
  };
}

function fixtureRunRequest(runId: string) {
  const projectPath = "/tmp/story.static-comic";
  return {
    runId,
    expectedOutputSchemaSha256: "b".repeat(64),
    expectedRuntimeIdentity: {
      kind: "codex" as const,
      installationId: "codex_default",
      version: "1.0.0",
      model: "gpt-5",
      adapterVersion: "script-analysis-v1",
      executionFingerprint: "a".repeat(64),
    },
    profileId: "profile_script_editor",
    projectPath,
    expectedProjectIdentity: fixtureProjectIdentity(projectPath),
    source: {
      id: "source_1",
      originalFilename: "story.txt",
      importedAt: "2026-07-28T00:00:00.000Z",
      sha256: "a".repeat(64),
      relativePath: "sources/source_1.txt",
      analysisStatus: "ready" as const,
    },
    sourceText: "正文",
    structure: {
      narrationText: "正文",
      sections: [],
    },
  };
}
