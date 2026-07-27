#!/usr/bin/env node

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
if (args.length === 1 && args[0] === "--version") {
  process.stdout.write("codex-cli 1.0.0\n");
  process.exit(0);
}
if (args.length === 2 && args[0] === "exec" && args[1] === "--help") {
  process.stdout.write(
    "--ephemeral --json --output-schema -o --output-last-message --model --strict-config --config --ignore-user-config --ignore-rules\n",
  );
  process.exit(0);
}
if (args.includes("sandbox")) {
  const requiredArguments = [
    'default_permissions="staticcomic_stage_probe"',
    'permissions.staticcomic_stage_probe.filesystem={ ":minimal" = "read", ":workspace_roots" = { "." = "write" } }',
    "permissions.staticcomic_stage_probe.network.enabled=false",
    "-P",
    "staticcomic_stage_probe",
    "-C",
    "--",
    "/bin/sh",
  ];
  process.exit(
    requiredArguments.every((argument) => args.includes(argument)) ? 0 : 42,
  );
}
if (args[0] !== "exec") {
  process.exit(2);
}

const fixtureDirectory = dirname(fileURLToPath(import.meta.url));
const countPath = join(fixtureDirectory, "invocation-count.txt");
const invocationCount =
  Number.parseInt(
    existsSync(countPath) ? readFileSync(countPath, "utf8") : "0",
    10,
  ) + 1;
writeFileSync(countPath, `${invocationCount}\n`, "utf8");

const releasePath = join(fixtureDirectory, `release-${invocationCount}.marker`);
const deadline = Date.now() + 10_000;
while (!existsSync(releasePath) && Date.now() < deadline) {
  await new Promise((resolve) => setTimeout(resolve, 20));
}
if (!existsSync(releasePath)) {
  process.exit(75);
}

const outputFlagIndex = args.findIndex(
  (argument) => argument === "--output-last-message" || argument === "-o",
);
const outputPath = args[outputFlagIndex + 1];
if (outputFlagIndex < 0 || outputPath === undefined) {
  process.exit(2);
}

const task = JSON.parse(readFileSync(join(process.cwd(), "TASK.json"), "utf8"));
const result =
  invocationCount === 1 ? { schemaVersion: 2 } : validAnalysis(task);
writeFileSync(outputPath, JSON.stringify(result), "utf8");
process.stdout.write(
  `${JSON.stringify({
    type: "turn.completed",
    usage: { input_tokens: 21, cached_input_tokens: 5, output_tokens: 13 },
  })}\n`,
);

function validAnalysis(task) {
  const sections = task.structure.sections;
  const narrationUnits = sections.map((section, index) => ({
    id: `narration_unit_${index + 1}`,
    text: section.content,
    kind: section.content.includes("“") ? "dialogue" : "sentence",
    sourceSpan: section.sourceSpan,
  }));
  return {
    schemaVersion: 2,
    sourceId: task.source.id,
    sourceSha256: task.source.sha256,
    agentRunId: task.runId,
    sections,
    narrationText: task.structure.narrationText,
    narrationUnits,
    storyBeats: sections.map((section, index) => ({
      id: `story_beat_${index + 1}`,
      summary: section.content.slice(0, 24),
      kind:
        section.kind === "ending_hook"
          ? "ending_hook"
          : section.kind === "hook"
            ? "hook"
            : "setup",
      sourceSpan: section.sourceSpan,
      importance: 0.8,
    })),
    boundaryCandidates: [
      {
        id: "boundary_1",
        afterNarrationUnitId: narrationUnits.at(-1).id,
        storyCompleteness: 0.82,
        reason: "结尾形成完整钩子",
        endsWithHook: true,
      },
    ],
    protagonistCandidates: [
      {
        name: "我",
        aliases: [],
        evidence: [sections[0].sourceSpan],
        confidence: 0.8,
      },
    ],
  };
}
