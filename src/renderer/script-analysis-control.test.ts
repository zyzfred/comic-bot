import { expect, test, vi } from "vitest";

import type { SourceAnalysisSnapshot } from "../shared/script-analysis-contract";
import {
  buildSourceAnalysisRunRequest,
  cancelSourceAnalysisAndRefresh,
  refreshSourceAnalysisAfterRunFailure,
  runSourceAnalysisWithIntent,
} from "./script-analysis-control";

const sourceId = "source_control_fixture";
const expectedSourceSha256 = "a".repeat(64);

test.each(["resume", "retry"] as const)(
  "a %s action is transported as the exact Script Analysis intent",
  (kind) => {
    expect(
      buildSourceAnalysisRunRequest({
        sourceId,
        expectedSourceSha256,
        intent: {
          kind,
          expectedRunId: `agent_run_${kind}_control_fixture`,
        },
        confirmLockedMasterInvalidation: true,
      }),
    ).toEqual({
      sourceId,
      expectedSourceSha256,
      intent: {
        kind,
        expectedRunId: `agent_run_${kind}_control_fixture`,
      },
      confirmLockedMasterInvalidation: true,
    });
  },
);

test.each(["resume", "retry"] as const)(
  "the run boundary receives the selected %s intent unchanged",
  async (kind) => {
    const result = {
      ok: false as const,
      problem: { code: "fixture.complete" },
    };
    const runSourceAnalysis = vi.fn().mockResolvedValue(result);
    const request = {
      sourceId,
      expectedSourceSha256,
      intent: {
        kind,
        expectedRunId: `agent_run_${kind}_boundary_fixture`,
      },
    };

    await expect(
      runSourceAnalysisWithIntent({ runSourceAnalysis }, request),
    ).resolves.toBe(result);
    expect(runSourceAnalysis).toHaveBeenCalledWith(request);
  },
);

test("an accepted stop targets the exact run and returns its authoritative snapshot", async () => {
  const cancelled = snapshot({
    problem: {
      code: "agent.batch_cancelled",
      messageKey: "script.analysis.cancelled",
      retryable: false,
    },
  });
  const cancelSourceAnalysis = vi.fn().mockResolvedValue({
    ok: true,
    value: cancelled,
  });
  const getSourceAnalysis = vi.fn();

  await expect(
    cancelSourceAnalysisAndRefresh(
      { cancelSourceAnalysis, getSourceAnalysis },
      {
        sourceId,
        expectedRunId: "agent_run_cancel_control_fixture",
      },
    ),
  ).resolves.toEqual({
    kind: "snapshot",
    snapshot: cancelled,
    cancellationAccepted: true,
  });
  expect(cancelSourceAnalysis).toHaveBeenCalledWith({
    sourceId,
    expectedRunId: "agent_run_cancel_control_fixture",
  });
  expect(getSourceAnalysis).not.toHaveBeenCalled();
});

test("a late stop failure refreshes authority without claiming that the successor stopped", async () => {
  const successor = snapshot({
    status: "running",
    problem: null,
    agentRunAction: {
      kind: "cancel",
      runId: "agent_run_successor_control_fixture",
    },
  });
  const cancelSourceAnalysis = vi.fn().mockResolvedValue({
    ok: false,
    problem: { code: "script.analysis_not_running" },
  });
  const getSourceAnalysis = vi.fn().mockResolvedValue({
    ok: true,
    value: successor,
  });

  await expect(
    cancelSourceAnalysisAndRefresh(
      { cancelSourceAnalysis, getSourceAnalysis },
      {
        sourceId,
        expectedRunId: "agent_run_predecessor_control_fixture",
      },
    ),
  ).resolves.toEqual({
    kind: "snapshot",
    snapshot: successor,
    cancellationAccepted: false,
  });
  expect(getSourceAnalysis).toHaveBeenCalledWith({ sourceId });
});

test("a terminal run failure refreshes the persisted exact retry authority", async () => {
  const retry = snapshot({
    problem: {
      code: "agent.batch_timed_out",
      messageKey: "script.analysis.failed",
      retryable: true,
    },
    agentRunAction: {
      kind: "retry",
      runId: "agent_run_failed_control_fixture",
    },
  });
  const getSourceAnalysis = vi.fn().mockResolvedValue({
    ok: true,
    value: retry,
  });

  await expect(
    refreshSourceAnalysisAfterRunFailure({ getSourceAnalysis }, sourceId),
  ).resolves.toEqual(retry);
  expect(getSourceAnalysis).toHaveBeenCalledWith({ sourceId });
});

function snapshot(
  overrides: Partial<SourceAnalysisSnapshot> = {},
): SourceAnalysisSnapshot {
  return {
    sourceId,
    status: "failed",
    analysis: null,
    problem: null,
    agentRunAction: null,
    ...overrides,
  };
}
