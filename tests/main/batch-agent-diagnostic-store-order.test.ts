import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, expect, test, vi } from "vitest";

const helper = vi.hoisted(() => ({
  completedRunIds: [] as string[],
  releaseFirst: null as (() => void) | null,
  startedRunIds: [] as string[],
}));

vi.mock("../../src/node/darwin-safe-delivery-fs", () => ({
  safeReplaceBatchAgentDiagnostic: vi.fn(
    async (input: { contents: Uint8Array }) => {
      const document = JSON.parse(
        Buffer.from(input.contents).toString("utf8"),
      ) as { runId: string };
      helper.startedRunIds.push(document.runId);
      if (document.runId === "agent_run_first") {
        await new Promise<void>((resolve) => {
          helper.releaseFirst = resolve;
        });
      }
      helper.completedRunIds.push(document.runId);
    },
  ),
}));

import { BatchAgentDiagnosticStore } from "../../src/main/batch-agent-diagnostic-store";

const temporaryRoots: string[] = [];

beforeEach(() => {
  helper.completedRunIds = [];
  helper.releaseFirst = null;
  helper.startedRunIds = [];
});

afterEach(async () => {
  helper.releaseFirst?.();
  await Promise.all(
    temporaryRoots
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

test("record serializes concurrent replacements so the last call remains latest", async () => {
  const rootPath = await realpath(
    await mkdtemp(join(tmpdir(), "static-comic-batch-diagnostic-order-")),
  );
  temporaryRoots.push(rootPath);
  const store = new BatchAgentDiagnosticStore(rootPath, {
    now: () => new Date("2026-07-31T06:00:00.000Z"),
  });

  const first = store.record({
    schemaVersion: 1,
    runId: "agent_run_first",
    exitCode: 23,
    signal: "none",
    protocolStage: "turn_failed",
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  const second = store.record({
    schemaVersion: 1,
    runId: "agent_run_second",
    exitCode: 24,
    signal: "none",
    protocolStage: "turn_failed",
  });
  await new Promise<void>((resolve) => setImmediate(resolve));

  expect(helper.startedRunIds).toEqual(["agent_run_first"]);
  helper.releaseFirst?.();
  await Promise.all([first, second]);
  expect(helper.completedRunIds).toEqual([
    "agent_run_first",
    "agent_run_second",
  ]);
});
