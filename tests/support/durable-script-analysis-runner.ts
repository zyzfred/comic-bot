import { open } from "node:fs/promises";

import type {
  BatchAgentResolveRequest,
  BatchAgentRunRequest,
  BatchAgentRunner,
} from "../../src/agents/batch-agent-runner";

export class DurableScriptAnalysisRunner implements BatchAgentRunner {
  runCount = 0;

  constructor(private readonly callLogPath: string) {}

  async cancel(_runId: string): Promise<boolean> {
    return false;
  }

  async resolve(_request: BatchAgentResolveRequest) {
    return {
      kind: "codex" as const,
      installationId: "cli_installation_checkpoint_fixture",
      version: "1.2.3",
      model: "checkpoint-fixture-model",
      adapterVersion: "checkpoint-fixture/v1",
      executionFingerprint: "a".repeat(64),
    };
  }

  async run(request: BatchAgentRunRequest) {
    this.runCount += 1;
    await appendProviderCall(this.callLogPath, request.runId);

    const narrationUnits = request.structure.sections.map((section, index) => ({
      id: `narration_unit_${index + 1}`,
      text: section.content,
      kind: section.content.includes("“")
        ? ("dialogue" as const)
        : ("sentence" as const),
      sourceSpan: section.sourceSpan,
    }));
    return {
      structuredOutput: {
        schemaVersion: 2,
        sourceId: request.source.id,
        sourceSha256: request.source.sha256,
        agentRunId: request.runId,
        sections: request.structure.sections,
        narrationText: request.structure.narrationText,
        narrationUnits,
        storyBeats: request.structure.sections.map((section, index) => ({
          id: `story_beat_${index + 1}`,
          summary: section.content.slice(0, 24),
          kind:
            section.kind === "ending_hook"
              ? ("ending_hook" as const)
              : ("setup" as const),
          sourceSpan: section.sourceSpan,
          importance: 0.8,
        })),
        boundaryCandidates: [
          {
            id: "boundary_1",
            afterNarrationUnitId: narrationUnits.at(-1)!.id,
            storyCompleteness: 1,
            reason: "正文形成完整结束",
          },
        ],
        protagonistCandidates: [],
      },
      usage: { inputTokens: 101, cachedInputTokens: 23, outputTokens: 47 },
    };
  }
}

async function appendProviderCall(path: string, runId: string): Promise<void> {
  const handle = await open(path, "a", 0o600);
  try {
    await handle.writeFile(`${runId}\n`, "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
}
