import { describe, expect, test } from "vitest";

import copy from "../../docs/copy.zh-CN.json";
import type {
  AgentTerminalPublicEvent,
  AgentTerminalSessionProjection
} from "../shared/agent-terminal-contract";
import {
  agentTerminalMetadataItems,
  agentTerminalProblemCopyFor,
  agentTerminalStatusCopyFor,
  appendAgentTerminalOutput,
  defaultAgentTerminalStartRequest,
  maximumAgentTerminalOutputCharacters,
  projectAgentTerminalEvent,
  type AgentTerminalEventProjection
} from "./app";

describe("Agent console presentation", () => {
  test("labels external output without overstating the redaction boundary", () => {
    expect(copy["agent.rawOutput"]).toBe(
      "以下内容来自外部 CLI，请勿输入敏感信息"
    );
    expect((copy as Record<string, string>)["agent.sessionHint"]).toBe(
      "这是交互式 CLI 会话；关联配置中的 Skill 与权限仅在生产任务中生效。"
    );
  });

  test("starts the script editor profile in a reasonable default terminal", () => {
    expect(defaultAgentTerminalStartRequest).toEqual({
      profileId: "agent_profile_script_editor",
      columns: 80,
      rows: 24
    });
  });

  test("shows the returned profile, CLI, model, and Skills metadata", () => {
    const session: AgentTerminalSessionProjection = {
      sessionId: "session-1",
      profileId: "agent_profile_script_editor",
      profileLabel: "剧本整理",
      runnerKind: "codex",
      model: "gpt-5.6",
      skillIds: ["tdd", "code-review"]
    };

    expect(agentTerminalMetadataItems(session)).toEqual([
      { label: "agent.profile", value: "剧本整理" },
      { label: "agent.cli", value: "Codex CLI" },
      { label: "agent.model", value: "gpt-5.6" },
      { label: "agent.skills", value: "tdd、code-review" }
    ]);
  });

  test.each([
    ["idle", "尚未运行"],
    ["starting", "正在启动…"],
    ["running", "正在运行"],
    ["stopping", "正在停止…"],
    ["exited", "已结束"],
    ["cancelled", "已停止"],
    ["failed", "运行中断"]
  ] as const)("%s exposes a stable status", (phase, status) => {
    expect(copy[agentTerminalStatusCopyFor(phase)]).toBe(status);
  });

  test("appends streamed output while retaining only a bounded readable tail", () => {
    expect(appendAgentTerminalOutput("first\n", "second\n")).toBe(
      "first\nsecond\n"
    );

    const oversizedOutput = `discard-${"x".repeat(
      maximumAgentTerminalOutputCharacters
    )}-keep`;
    const boundedOutput = appendAgentTerminalOutput("old", oversizedOutput);

    expect(boundedOutput.length).toBeLessThanOrEqual(
      maximumAgentTerminalOutputCharacters
    );
    expect(boundedOutput).not.toContain("discard-");
    expect(boundedOutput.endsWith("-keep")).toBe(true);
  });

  test.each([
    ["start", "无法启动 Agent", "检查命令行程序和 Agent 设置"],
    ["input", "无法发送内容", "Agent 仍在运行"],
    ["cancel", "无法停止 Agent", "Agent 可能仍在运行"],
    ["runtime", "Agent 已停止", "检查设置后重新运行"]
  ] as const)(
    "%s failures use stable Simplified Chinese recovery copy",
    (context, title, bodyFragment) => {
      const resolved = agentTerminalProblemCopyFor(
        "provider.raw.exception.must-not-render",
        context
      );

      expect(copy[resolved.title]).toBe(title);
      expect(copy[resolved.body]).toContain(bodyFragment);
      expect(`${copy[resolved.title]} ${copy[resolved.body]}`).not.toContain(
        "provider.raw.exception"
      );
    }
  );

  test("projects output, exit, cancellation, and problem events without raw errors", () => {
    const initial: AgentTerminalEventProjection = {
      output: "",
      phase: "running",
      problem: null
    };
    const events: AgentTerminalPublicEvent[] = [
      { type: "output", sessionId: "session-1", data: "working\n" },
      {
        type: "exit",
        sessionId: "session-1",
        reason: "cancelled",
        exitCode: 137
      }
    ];

    expect(events.reduce(projectAgentTerminalEvent, initial)).toEqual({
      output: "working\n",
      phase: "cancelled",
      problem: null
    });
    expect(
      projectAgentTerminalEvent(initial, {
        type: "exit",
        sessionId: "session-1",
        reason: "exited",
        exitCode: 0
      }).phase
    ).toBe("exited");
    expect(
      projectAgentTerminalEvent(initial, {
        type: "problem",
        sessionId: "session-1",
        code: "agent.terminal_interrupted"
      })
    ).toEqual({
      output: "",
      phase: "failed",
      problem: {
        code: "agent.terminal_interrupted",
        context: "runtime"
      }
    });
  });
});
