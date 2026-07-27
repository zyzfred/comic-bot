#!/usr/bin/env node

import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const protocol = process.env.FAKE_BATCH_PROTOCOL;
const scenario = process.env.FAKE_BATCH_SCENARIO ?? "success";

if (process.env.FAKE_BATCH_ARGV_PATH !== undefined) {
  writeFileSync(
    process.env.FAKE_BATCH_ARGV_PATH,
    JSON.stringify(process.argv.slice(2)),
    "utf8"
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
} else if (scenario === "skill-stage") {
  emitResult({
    skill: readFileSync(
      join(process.cwd(), ".agents/skills/fixture-skill/SKILL.md"),
      "utf8"
    )
  });
} else if (scenario === "skill-stage-payload") {
  emitResult({
    skillPayload: readFileSync(
      join(
        process.cwd(),
        ".agents/skills/fixture-skill/assets/payload.txt"
      ),
      "utf8"
    )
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
          text: JSON.stringify({ authority: "codex-jsonl-must-not-win" })
        }
      })}\n`
    );
    process.stdout.write(
      `${JSON.stringify({
        type: "turn.completed",
        usage: { input_tokens: 11, cached_input_tokens: 3, output_tokens: 7 }
      })}\n`
    );
    writeCodexResult({ authority: "codex-output-last-message" });
    return;
  }

  process.stdout.write(
    `${JSON.stringify({ role: "assistant", content: JSON.stringify({ authority: "old" }) })}\n`
  );
  process.stdout.write(
    `${JSON.stringify({
      role: "assistant",
      content: JSON.stringify({ authority: "tool-call-must-not-win" }),
      tool_calls: [{ id: "tool_1", type: "function" }]
    })}\n`
  );
  process.stdout.write(
    `${JSON.stringify({ role: "tool", content: "tool response" })}\n`
  );
  process.stdout.write(
    `${JSON.stringify({
      role: "assistant",
      content: JSON.stringify({ authority: "kimi-last-ordinary-assistant" }),
      usage: { input_tokens: 13, output_tokens: 5 }
    })}\n`
  );
}

function emitResult(result) {
  if (protocol === "codex") {
    process.stdout.write(`${JSON.stringify({ type: "turn.completed" })}\n`);
    writeCodexResult(result);
    return;
  }
  process.stdout.write(
    `${JSON.stringify({ role: "assistant", content: JSON.stringify(result) })}\n`
  );
}

function writeCodexResult(result) {
  const outputFlagIndex = process.argv.findIndex(
    (argument) => argument === "--output-last-message" || argument === "-o"
  );
  if (outputFlagIndex < 0 || process.argv[outputFlagIndex + 1] === undefined) {
    throw new Error("missing Codex output-last-message path");
  }
  writeFileSync(
    process.argv[outputFlagIndex + 1],
    JSON.stringify(result),
    "utf8"
  );
}

function spawnDescendant() {
  const descendant = spawn(
    process.execPath,
    ["-e", "setInterval(() => {}, 1000)"],
    { stdio: "ignore" }
  );
  descendant.unref();
  if (process.env.FAKE_BATCH_DESCENDANT_PID_PATH !== undefined) {
    writeFileSync(
      process.env.FAKE_BATCH_DESCENDANT_PID_PATH,
      String(descendant.pid),
      "utf8"
    );
  }
}
