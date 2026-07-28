import { expect, test } from "vitest";

import { isBatchAgentTaskContext } from "../../src/agents/batch-agent-runner";

test("Character Designer task context accepts one fully validated Script Analysis authority", () => {
  const source = { id: "source_contract", sha256: "d".repeat(64) };
  const sourceText = "可旁白内容";
  const scriptAnalysis = portableScriptAnalysis();
  const context = {
    kind: "character_design",
    analysisSha256: "e".repeat(64),
    scriptAnalysis,
  };

  expect(isBatchAgentTaskContext(context, source, sourceText)).toBe(true);
  expect(
    isBatchAgentTaskContext(
      { ...context, provider: "must-not-cross" },
      source,
      sourceText,
    ),
  ).toBe(false);
  expect(
    isBatchAgentTaskContext(context, { ...source, sha256: "f".repeat(64) }, sourceText),
  ).toBe(false);
});

function portableScriptAnalysis() {
  return {
    schemaVersion: 2,
    sourceId: "source_contract",
    sourceSha256: "d".repeat(64),
    agentRunId: "agent_run_script_analysis",
    sections: [
      {
        id: "section_1",
        kind: "body",
        heading: "",
        headingNarrated: false,
        content: "可旁白内容",
        sourceSpan: { startCharacter: 0, endCharacter: 5 },
      },
    ],
    narrationText: "可旁白内容",
    narrationUnits: [
      {
        id: "narration_unit_1",
        text: "可旁白内容",
        kind: "sentence",
        sourceSpan: { startCharacter: 0, endCharacter: 5 },
      },
    ],
    storyBeats: [
      {
        id: "story_beat_1",
        summary: "可旁白内容",
        kind: "setup",
        sourceSpan: { startCharacter: 0, endCharacter: 5 },
        importance: 0.8,
      },
    ],
    boundaryCandidates: [
      {
        id: "boundary_1",
        afterNarrationUnitId: "narration_unit_1",
        storyCompleteness: 1,
        reason: "正文在此完整结束",
      },
    ],
    protagonistCandidates: [],
  };
}
