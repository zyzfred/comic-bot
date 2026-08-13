#!/usr/bin/env node

import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const protocol = process.env.FAKE_BATCH_PROTOCOL;
const scenario = process.env.FAKE_BATCH_SCENARIO ?? "success";
const unsupportedCodexStrictValidationKeywords = new Set([
  "minLength",
  "maxLength",
  "pattern",
  "format",
  "minimum",
  "maximum",
  "multipleOf",
  "minItems",
  "maxItems",
  "uniqueItems",
]);

if (process.env.FAKE_BATCH_ARGV_PATH !== undefined) {
  writeFileSync(
    process.env.FAKE_BATCH_ARGV_PATH,
    JSON.stringify(process.argv.slice(2)),
    "utf8",
  );
}

if (process.env.FAKE_BATCH_PID_PATH !== undefined) {
  writeFileSync(process.env.FAKE_BATCH_PID_PATH, String(process.pid), "utf8");
}

if (scenario === "hang" || scenario === "hang-with-descendant") {
  if (scenario === "hang-with-descendant") {
    spawnDescendant();
  }
  setInterval(() => {}, 1_000);
} else if (scenario === "linger-after-success") {
  spawnDescendant();
  emitSuccess();
} else if (scenario === "result-then-hang-with-descendant") {
  spawnDescendant();
  writeCodexResult({ authority: "codex-output-last-message" });
  setInterval(() => {}, 1_000);
} else if (scenario === "result-replaced-on-sigint") {
  process.once("SIGINT", () => {
    writeCodexResult({ authority: "replaced-after-verification" });
    process.exit(0);
  });
  writeCodexResult({ authority: "codex-output-last-message" });
  setInterval(() => {}, 1_000);
} else if (scenario === "result-followed-by-turn-failed") {
  writeCodexResult({ authority: "codex-output-last-message" });
  setTimeout(() => {
    process.stdout.write(
      `${JSON.stringify({
        type: "turn.failed",
        error: { message: "fixture turn failed after result" },
      })}\n`,
    );
  }, 200);
  setInterval(() => {}, 1_000);
} else if (scenario === "invalid-jsonl") {
  process.stdout.write("{not-json}\n");
} else if (scenario === "invalid-utf8") {
  process.stdout.write(Buffer.from([0xff, 0x0a]));
} else if (scenario === "stdout-flood") {
  process.stdout.write("x".repeat(128 * 1024));
} else if (scenario === "secret-result") {
  emitResult({ value: process.env.FAKE_BATCH_SECRET });
} else if (scenario === "oversized-result") {
  emitResult({ value: "x".repeat(128 * 1024) });
} else if (scenario === "exit-75") {
  process.exitCode = 75;
} else if (scenario === "exit-1") {
  process.exitCode = 1;
} else if (scenario === "codex-turn-failed-hang-with-descendant") {
  spawnDescendant();
  process.stdout.write(
    `${JSON.stringify({
      type: "turn.failed",
      error: { message: "fixture turn failed" },
    })}\n`,
  );
  setInterval(() => {}, 1_000);
} else if (scenario === "codex-turn-failed-exit-23") {
  process.stdout.write(
    `${JSON.stringify({ type: "thread.started", thread_id: "PRIVATE_THREAD_ID" })}\n`,
  );
  process.stdout.write(`${JSON.stringify({ type: "turn.started" })}\n`);
  process.stdout.write(
    `${JSON.stringify({ type: "error", message: "authentication failed: PRIVATE_DIAGNOSTIC_TEXT" })}\n`,
  );
  process.stdout.write(
    `${JSON.stringify({ type: "turn.failed", error: { message: "PRIVATE_DIAGNOSTIC_TEXT" } })}\n`,
  );
  process.stderr.write("PRIVATE_STDERR_TEXT\n");
  process.exitCode = 23;
} else if (scenario === "codex-turn-failed-invalid-tail-exit-23") {
  process.stdout.write(
    `${JSON.stringify({ type: "turn.failed", error: { message: "PRIVATE_DIAGNOSTIC_TEXT" } })}\n`,
  );
  process.stdout.write('{"type":');
  process.exitCode = 23;
} else if (scenario === "signal-term") {
  process.kill(process.pid, "SIGTERM");
} else if (scenario === "strict-output-schema") {
  const schema = JSON.parse(readCodexOutputSchema());
  if (!isStrictOutputSchema(schema)) {
    process.exitCode = 1;
  } else {
    emitSuccess();
  }
} else if (scenario === "strict-schema-identity") {
  const schema = JSON.parse(readCodexOutputSchema());
  if (
    !isStrictOutputSchema(schema) ||
    schema.$schema !== "https://json-schema.org/draft/2020-12/schema" ||
    schema.$id !==
      "https://staticcomic.local/schemas/relative-root.schema.json" ||
    schema.title !== "Relative Reference Root" ||
    schema.properties?.span?.$ref !== "definitions/source-span.schema.json"
  ) {
    process.exitCode = 1;
  } else {
    emitSuccess();
  }
} else if (scenario === "strict-type-constrained-output-schema") {
  const schema = JSON.parse(readCodexOutputSchema());
  if (!isCodexCompatibleStrictOutputSchema(schema)) {
    process.exitCode = 1;
  } else {
    emitSuccess();
  }
} else if (scenario === "strict-const-as-enum-output-schema") {
  const schema = JSON.parse(readCodexOutputSchema());
  writeDerivedCodexOutputSchema(schema);
  if (
    !isCodexCompatibleStrictOutputSchema(schema) ||
    !containsNoCodexConst(schema)
  ) {
    process.exitCode = 1;
  } else {
    emitSuccess();
  }
} else if (scenario === "strict-script-analysis-canonical-projection") {
  const schema = JSON.parse(readCodexOutputSchema());
  const canonicalFields = [
    "schemaVersion",
    "sourceId",
    "sourceSha256",
    "agentRunId",
    "sections",
    "narrationText",
    "narrationUnits",
  ];
  const retainedFields = [
    "storyBeats",
    "boundaryCandidates",
    "protagonistCandidates",
    "warnings",
  ];
  const requiredFields = retainedFields;
  const storyBeatProperties = schema.properties?.storyBeats?.items?.properties;
  const boundaryProperties =
    schema.properties?.boundaryCandidates?.items?.properties;
  const protagonistProperties =
    schema.properties?.protagonistCandidates?.items?.properties;
  if (
    !isCodexCompatibleStrictOutputSchema(schema) ||
    schema.$id !==
      "https://staticcomic.local/schemas/script-analysis-inference.schema.json" ||
    schema.title !== "Script Analysis Inference" ||
    canonicalFields.some(
      (field) =>
        schema.properties?.[field] !== undefined ||
        schema.required?.includes(field),
    ) ||
    !hasExactFieldSet(Object.keys(schema.properties ?? {}), retainedFields) ||
    !hasExactFieldSet(schema.required, requiredFields) ||
    !hasExactFieldSet(Object.keys(storyBeatProperties ?? {}), [
      "summary",
      "kind",
      "sectionId",
      "importance",
    ]) ||
    !hasExactFieldSet(Object.keys(boundaryProperties ?? {}), [
      "afterSectionId",
      "storyCompleteness",
      "reason",
      "endsWithHook",
    ]) ||
    !hasExactFieldSet(Object.keys(protagonistProperties ?? {}), [
      "name",
      "aliases",
      "evidenceSectionIds",
      "confidence",
    ]) ||
    JSON.stringify(storyBeatProperties?.sectionId?.enum) !==
      JSON.stringify(["section_1"])
  ) {
    process.exitCode = 1;
  } else {
    emitSuccess();
  }
} else if (scenario === "strict-character-designer-inference-projection") {
  const schema = JSON.parse(readCodexOutputSchema());
  const canonicalFields = [
    "schemaVersion",
    "sourceId",
    "sourceSha256",
    "analysisSha256",
    "agentRunId",
  ];
  const retainedFields = ["protagonists", "textIdentities"];
  const protagonistProperties =
    schema.properties?.protagonists?.items?.properties;
  const stateProperties = protagonistProperties?.states?.items?.properties;
  const visualProfileProperties = stateProperties?.visualProfile?.properties;
  const identityProperties =
    schema.properties?.textIdentities?.items?.properties;
  if (
    !isCodexCompatibleStrictOutputSchema(schema) ||
    schema.$id !==
      "https://staticcomic.local/schemas/character-designer-inference.schema.json" ||
    schema.title !== "Character Designer Inference" ||
    canonicalFields.some(
      (field) =>
        schema.properties?.[field] !== undefined ||
        schema.required?.includes(field),
    ) ||
    !hasExactFieldSet(Object.keys(schema.properties ?? {}), retainedFields) ||
    !hasExactFieldSet(schema.required, retainedFields) ||
    !hasExactFieldSet(Object.keys(protagonistProperties ?? {}), [
      "name",
      "aliases",
      "evidenceSectionIds",
      "states",
    ]) ||
    !hasExactFieldSet(Object.keys(stateProperties ?? {}), [
      "label",
      "stateBasis",
      "stateDescription",
      "evidenceSectionIds",
      "identityPrompt",
      "negativePrompt",
      "visualProfile",
    ]) ||
    !hasExactFieldSet(Object.keys(visualProfileProperties ?? {}), [
      "height",
      "occupation",
      "temperament",
      "personality",
      "age",
      "facialFeatures",
      "costumeAndProps",
    ]) ||
    !hasExactFieldSet(Object.keys(identityProperties ?? {}), [
      "kind",
      "name",
      "aliases",
      "description",
      "negativeDescription",
      "evidenceSectionIds",
    ]) ||
    JSON.stringify(protagonistProperties?.evidenceSectionIds?.items?.enum) !==
      JSON.stringify(["section_1"]) ||
    JSON.stringify(stateProperties?.stateBasis?.enum) !==
      JSON.stringify(["age", "clothing", "form"]) ||
    JSON.stringify(stateProperties?.negativePrompt?.type) !==
      JSON.stringify(["string", "null"])
  ) {
    process.exitCode = 1;
  } else {
    emitSuccess();
  }
} else if (scenario === "strict-storyboard-inference-projection") {
  const schema = JSON.parse(readCodexOutputSchema());
  const shotProperties = schema.properties?.shots?.items?.properties;
  const motionProperties = shotProperties?.motion?.properties;
  const retainedShotFields = [
    "narrativeBeat",
    "visualDescription",
    "scene",
    "characters",
    "action",
    "expression",
    "composition",
    "lighting",
    "props",
    "characterStateIds",
    "textIdentityIds",
    "motion",
  ];
  if (
    !isCodexCompatibleStrictOutputSchema(schema) ||
    schema.$id !==
      "https://staticcomic.local/schemas/storyboard-director-inference.schema.json" ||
    schema.title !== "Storyboard Director Inference" ||
    !hasExactFieldSet(Object.keys(schema.properties ?? {}), ["shots"]) ||
    !hasExactFieldSet(schema.required, ["shots"]) ||
    !hasExactFieldSet(Object.keys(shotProperties ?? {}), retainedShotFields) ||
    !hasExactFieldSet(
      schema.properties?.shots?.items?.required,
      retainedShotFields,
    ) ||
    !hasExactFieldSet(Object.keys(motionProperties ?? {}), [
      "type",
      "easing",
    ]) ||
    !hasExactFieldSet(
      schema.properties?.shots?.items?.properties?.motion?.required,
      ["type", "easing"],
    )
  ) {
    process.exitCode = 1;
  } else {
    emitSuccess();
  }
} else if (scenario === "strict-script-analysis-same-id-not-projected") {
  const schema = JSON.parse(readCodexOutputSchema());
  const canonicalFields = [
    "schemaVersion",
    "sourceId",
    "sourceSha256",
    "agentRunId",
    "sections",
    "narrationText",
    "narrationUnits",
  ];
  const retainedFields = [
    "storyBeats",
    "boundaryCandidates",
    "protagonistCandidates",
    "warnings",
  ];
  const allFields = [...canonicalFields, ...retainedFields];
  const requiredFields = allFields;
  if (
    !isCodexCompatibleStrictOutputSchema(schema) ||
    schema.title !== "Different Script Analysis Contract" ||
    !hasExactFieldSet(Object.keys(schema.properties ?? {}), allFields) ||
    !hasExactFieldSet(schema.required, requiredFields)
  ) {
    process.exitCode = 1;
  } else {
    emitSuccess();
  }
} else if (scenario === "strict-schema-data") {
  const schema = JSON.parse(readCodexOutputSchema());
  const propertyNames = Object.keys(schema.properties ?? {});
  const literal = schema.properties?.literal?.enum?.[0];
  if (
    !isStrictOutputSchema(schema) ||
    !propertyNames.includes("properties") ||
    !propertyNames.includes("constructor") ||
    !propertyNames.includes("__proto__") ||
    JSON.stringify(literal) !==
      JSON.stringify({
        type: "object",
        properties: { untouched: true },
        uniqueItems: true,
      })
  ) {
    process.exitCode = 1;
  } else {
    emitSuccess();
  }
} else if (scenario === "strict-character-output-schema") {
  const schema = JSON.parse(readCodexOutputSchema());
  if (
    !isStrictOutputSchema(schema) ||
    schema.$defs?.protagonistState?.anyOf !== undefined
  ) {
    process.exitCode = 1;
  } else {
    emitSuccess();
  }
} else if (scenario === "original-output-schema") {
  const expected = Buffer.from(
    process.env.FAKE_BATCH_EXPECTED_SCHEMA_BASE64 ?? "",
    "base64",
  );
  const actual = readFileSync(join(process.cwd(), "OUTPUT_SCHEMA.json"));
  if (!actual.equals(expected)) {
    process.exitCode = 1;
  } else {
    emitSuccess();
  }
} else if (scenario === "skill-stage") {
  emitResult({
    skill: readFileSync(
      join(process.cwd(), ".agents/skills/fixture-skill/SKILL.md"),
      "utf8",
    ),
  });
} else if (scenario === "skill-stage-payload") {
  emitResult({
    skillPayload: readFileSync(
      join(process.cwd(), ".agents/skills/fixture-skill/assets/payload.txt"),
      "utf8",
    ),
  });
} else {
  emitSuccess();
}

function emitSuccess() {
  if (protocol === "codex") {
    process.stdout.write(
      `${JSON.stringify({
        type: "item.completed",
        item: {
          type: "agent_message",
          text: JSON.stringify({ authority: "codex-jsonl-must-not-win" }),
        },
      })}\n`,
    );
    process.stdout.write(
      `${JSON.stringify({
        type: "turn.completed",
        usage: { input_tokens: 11, cached_input_tokens: 3, output_tokens: 7 },
      })}\n`,
    );
    writeCodexResult({ authority: "codex-output-last-message" });
    return;
  }

  process.stdout.write(
    `${JSON.stringify({ role: "assistant", content: JSON.stringify({ authority: "old" }) })}\n`,
  );
  process.stdout.write(
    `${JSON.stringify({
      role: "assistant",
      content: JSON.stringify({ authority: "tool-call-must-not-win" }),
      tool_calls: [{ id: "tool_1", type: "function" }],
    })}\n`,
  );
  process.stdout.write(
    `${JSON.stringify({ role: "tool", content: "tool response" })}\n`,
  );
  process.stdout.write(
    `${JSON.stringify({
      role: "assistant",
      content: JSON.stringify({ authority: "kimi-last-ordinary-assistant" }),
      usage: { input_tokens: 13, output_tokens: 5 },
    })}\n`,
  );
}

function emitResult(result) {
  if (protocol === "codex") {
    process.stdout.write(`${JSON.stringify({ type: "turn.completed" })}\n`);
    writeCodexResult(result);
    return;
  }
  process.stdout.write(
    `${JSON.stringify({ role: "assistant", content: JSON.stringify(result) })}\n`,
  );
}

function writeCodexResult(result) {
  const outputFlagIndex = process.argv.findIndex(
    (argument) => argument === "--output-last-message" || argument === "-o",
  );
  if (outputFlagIndex < 0 || process.argv[outputFlagIndex + 1] === undefined) {
    throw new Error("missing Codex output-last-message path");
  }
  writeFileSync(
    process.argv[outputFlagIndex + 1],
    JSON.stringify(result),
    "utf8",
  );
}

function readCodexOutputSchema() {
  const schemaFlagIndex = process.argv.indexOf("--output-schema");
  if (schemaFlagIndex < 0 || process.argv[schemaFlagIndex + 1] === undefined) {
    throw new Error("missing Codex output-schema path");
  }
  return readFileSync(process.argv[schemaFlagIndex + 1], "utf8");
}

function writeDerivedCodexOutputSchema(schema) {
  if (process.env.FAKE_BATCH_DERIVED_SCHEMA_PATH !== undefined) {
    writeFileSync(
      process.env.FAKE_BATCH_DERIVED_SCHEMA_PATH,
      JSON.stringify(schema),
      "utf8",
    );
  }
}

function isStrictOutputSchema(schema) {
  if (typeof schema === "boolean") {
    return true;
  }
  if (schema === null || typeof schema !== "object" || Array.isArray(schema)) {
    return false;
  }
  if (schema.uniqueItems !== undefined) {
    return false;
  }
  const types = Array.isArray(schema.type) ? schema.type : [schema.type];
  if (types.includes("object") || schema.properties !== undefined) {
    const properties = schema.properties;
    if (
      properties === null ||
      typeof properties !== "object" ||
      Array.isArray(properties) ||
      schema.additionalProperties !== false ||
      !Array.isArray(schema.required)
    ) {
      return false;
    }
    const propertyNames = Object.keys(properties);
    if (
      schema.required.length !== propertyNames.length ||
      !propertyNames.every((name) => schema.required.includes(name)) ||
      !Object.values(properties).every(isStrictOutputSchema)
    ) {
      return false;
    }
  }
  for (const keyword of ["$defs", "definitions"]) {
    const definitions = schema[keyword];
    if (
      definitions !== undefined &&
      (definitions === null ||
        typeof definitions !== "object" ||
        Array.isArray(definitions) ||
        !Object.values(definitions).every(isStrictOutputSchema))
    ) {
      return false;
    }
  }
  if (schema.items !== undefined && !isStrictOutputSchema(schema.items)) {
    return false;
  }
  if (
    schema.anyOf !== undefined &&
    (!Array.isArray(schema.anyOf) || !schema.anyOf.every(isStrictOutputSchema))
  ) {
    return false;
  }
  return true;
}

function isCodexCompatibleStrictOutputSchema(schema) {
  if (!isStrictOutputSchema(schema)) {
    return false;
  }
  return containsNoUnsupportedCodexStrictValidationKeyword(schema);
}

function containsNoUnsupportedCodexStrictValidationKeyword(schema) {
  if (typeof schema === "boolean") {
    return true;
  }
  if (schema === null || typeof schema !== "object" || Array.isArray(schema)) {
    return false;
  }
  if (
    [...unsupportedCodexStrictValidationKeywords].some(
      (keyword) => schema[keyword] !== undefined,
    )
  ) {
    return false;
  }
  for (const keyword of ["properties", "$defs", "definitions"]) {
    const children = schema[keyword];
    if (
      children !== undefined &&
      !Object.values(children).every(
        containsNoUnsupportedCodexStrictValidationKeyword,
      )
    ) {
      return false;
    }
  }
  if (
    schema.items !== undefined &&
    !containsNoUnsupportedCodexStrictValidationKeyword(schema.items)
  ) {
    return false;
  }
  return (
    schema.anyOf === undefined ||
    (Array.isArray(schema.anyOf) &&
      schema.anyOf.every(containsNoUnsupportedCodexStrictValidationKeyword))
  );
}

function containsNoCodexConst(schema) {
  if (typeof schema === "boolean") {
    return true;
  }
  if (schema === null || typeof schema !== "object" || Array.isArray(schema)) {
    return false;
  }
  if (schema.const !== undefined) {
    return false;
  }
  for (const keyword of ["properties", "$defs", "definitions"]) {
    const children = schema[keyword];
    if (
      children !== undefined &&
      !Object.values(children).every(containsNoCodexConst)
    ) {
      return false;
    }
  }
  if (schema.items !== undefined && !containsNoCodexConst(schema.items)) {
    return false;
  }
  return (
    schema.anyOf === undefined ||
    (Array.isArray(schema.anyOf) && schema.anyOf.every(containsNoCodexConst))
  );
}

function hasExactFieldSet(actual, expected) {
  return (
    Array.isArray(actual) &&
    actual.length === expected.length &&
    actual.every(
      (field) => typeof field === "string" && expected.includes(field),
    )
  );
}

function spawnDescendant() {
  const descendant = spawn(
    process.execPath,
    ["-e", "setInterval(() => {}, 1000)"],
    { stdio: "ignore" },
  );
  descendant.unref();
  if (process.env.FAKE_BATCH_DESCENDANT_PID_PATH !== undefined) {
    writeFileSync(
      process.env.FAKE_BATCH_DESCENDANT_PID_PATH,
      String(descendant.pid),
      "utf8",
    );
  }
}
