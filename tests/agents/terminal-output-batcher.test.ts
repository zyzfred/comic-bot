import { afterEach, expect, test, vi } from "vitest";

import { TerminalOutputBatcher } from "../../src/agents/terminal-output-batcher";

afterEach(() => {
  vi.useRealTimers();
});

test("terminal output is coalesced into a bounded message rate", () => {
  vi.useFakeTimers();
  const emitted: string[] = [];
  const batcher = new TerminalOutputBatcher((data) => emitted.push(data), {
    flushIntervalMs: 32,
    maximumPendingCharacters: 64,
    truncationNotice: "[输出过多，已截断]"
  });

  batcher.push("first");
  batcher.push(" second");
  expect(emitted).toEqual([]);
  vi.advanceTimersByTime(31);
  expect(emitted).toEqual([]);
  vi.advanceTimersByTime(1);
  expect(emitted).toEqual(["first second"]);
});

test("overflow keeps a bounded tail and emits one explicit truncation notice", () => {
  vi.useFakeTimers();
  const emitted: string[] = [];
  const batcher = new TerminalOutputBatcher((data) => emitted.push(data), {
    flushIntervalMs: 32,
    maximumPendingCharacters: 48,
    truncationNotice: "[输出过多，已截断]"
  });

  batcher.push(`discard-${"x".repeat(100)}-tail`);
  batcher.flush();

  expect(emitted).toHaveLength(1);
  expect(emitted[0]?.length).toBeLessThanOrEqual(48);
  expect(emitted[0]).toContain("[输出过多，已截断]");
  expect(emitted[0]).not.toContain("discard-");
  expect(emitted[0]?.endsWith("-tail")).toBe(true);
  vi.runAllTimers();
  expect(emitted).toHaveLength(1);
});
