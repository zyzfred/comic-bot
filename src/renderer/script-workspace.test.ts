import {
  createElement,
  isValidElement,
  type ReactElement,
  type ReactNode,
} from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";

import type {
  SourceAnalysisSnapshot,
  SourceScriptProjection,
} from "../shared/script-analysis-contract";
import {
  nextSourceScriptIndex,
  projectScriptAnalysisActiveRun,
  projectScriptAnalysisProgressPhase,
  reconcileCompletedNarrationSave,
  reconcileNarrationDraft,
  NarrationInvalidationDialog,
  runProjectSourcesRefresh,
  scriptAnalysisProblemCopy,
  scriptAnalysisProblemCodeForSnapshot,
  sourceReplacementChangedContent,
  stageRailStateFor,
  ScriptInspectorView,
  ScriptWorkspaceView,
  scriptSourceSelectionAllowed,
} from "./app";
import type { DesktopProductionEvent } from "../shared/desktop-api";

const source: SourceScriptProjection = {
  id: "source_fixture",
  relativePath: "sources/source_fixture.txt",
  originalFilename: "凡人1-out.txt",
  sha256: "a".repeat(64),
  importedAt: "2026-07-28T00:00:00.000Z",
  analysisPath: "sources/analysis/source_fixture.analysis.json",
  analysisStatus: "complete",
};

const completedAnalysis: SourceAnalysisSnapshot = {
  sourceId: source.id,
  status: "complete",
  problem: null,
  analysis: {
    schemaVersion: 2,
    sourceId: source.id,
    sourceSha256: source.sha256,
    agentRunId: "agent_run_fixture",
    sections: [
      {
        id: "section_hook",
        kind: "hook",
        heading: "【爆款 Hook】：",
        headingNarrated: false,
        content: "指甲抠进岩缝。",
        sourceSpan: { startCharacter: 12, endCharacter: 20 },
      },
      {
        id: "section_ending_hook",
        kind: "ending_hook",
        heading: "【结尾钩子】：",
        headingNarrated: false,
        content: "这地方，门是从外面锁死的。",
        sourceSpan: { startCharacter: 32, endCharacter: 48 },
      },
    ],
    narrationText: "指甲抠进岩缝。\n\n这地方，门是从外面锁死的。",
    narrationUnits: [
      {
        id: "narration_unit_1",
        text: "指甲抠进岩缝。",
        kind: "sentence",
        sourceSpan: { startCharacter: 12, endCharacter: 20 },
      },
    ],
    storyBeats: [],
    boundaryCandidates: [
      {
        id: "boundary_1",
        afterNarrationUnitId: "narration_unit_1",
        storyCompleteness: 0.82,
        reason: "结尾形成完整钩子",
        endsWithHook: true,
      },
    ],
    protagonistCandidates: [],
  },
  agentRunAction: null,
};

test("a running Script Analysis pins its Source until the run is terminal", () => {
  expect(
    scriptSourceSelectionAllowed("source_running", "source_other", true),
  ).toBe(false);
  expect(
    scriptSourceSelectionAllowed("source_running", "source_running", true),
  ).toBe(true);
  expect(
    scriptSourceSelectionAllowed("source_running", "source_other", false),
  ).toBe(true);
});

test("the stage rail exposes persisted downstream staleness", () => {
  expect(
    stageRailStateFor("stage.voice", "complete", {
      "stage.script": "stale",
      "stage.voice": "stale",
      "stage.episodes": "notStarted",
      "stage.rhythm": "notStarted",
      "stage.characters": "notStarted",
      "stage.storyboard": "notStarted",
      "stage.images": "notStarted",
      "stage.final": "notStarted",
    }),
  ).toBe("stale");
});

test("重复选择同一剧本时重开批量导入，不修改已有剧本", () => {
  const onImport = vi.fn();
  const onReplace = vi.fn();
  const onAnalyze = vi.fn();
  const view = ScriptWorkspaceView({
    sources: [source],
    selectedSourceId: source.id,
    analysis: completedAnalysis,
    draftNarration: completedAnalysis.analysis!.narrationText,
    dirty: false,
    loading: false,
    importing: false,
    running: false,
    problemCode: "source.duplicate_selection",
    resultDisposition: null,
    onImport,
    onReplace,
    onSelectSource: vi.fn(),
    onAnalyze,
    onChangeNarration: vi.fn(),
  });

  expect(scriptAnalysisProblemCopy("source.duplicate_selection")).toEqual({
    title: "script.problem.duplicateImport.title",
    body: "script.problem.duplicateImport.body",
  });
  const action = findButtonByText(view, "重新选择");
  expect(action).not.toBeNull();

  action!.props.onClick?.();

  expect(onImport).toHaveBeenCalledOnce();
  expect(onReplace).not.toHaveBeenCalled();
  expect(onAnalyze).not.toHaveBeenCalled();
});

test("导入选择过期时重开导入，不改为分析或替换", () => {
  const onImport = vi.fn();
  const noop = vi.fn();
  const view = ScriptWorkspaceView({
    sources: [source],
    selectedSourceId: source.id,
    analysis: completedAnalysis,
    draftNarration: completedAnalysis.analysis!.narrationText,
    dirty: false,
    loading: false,
    importing: false,
    running: false,
    problemCode: "source.import_failed",
    resultDisposition: null,
    onImport,
    onReplace: noop,
    onSelectSource: noop,
    onAnalyze: noop,
    onChangeNarration: noop,
  });
  const action = findButtonByText(view, "重新选择");
  expect(action).not.toBeNull();

  action!.props.onClick?.();

  expect(onImport).toHaveBeenCalledOnce();
  expect(noop).not.toHaveBeenCalled();
});

test.each([
  { label: "空项目", sources: [] },
  { label: "已有剧本", sources: [source] },
])("$label 遇到批量发布恢复时重新打开项目", ({ sources }) => {
  const onReopenProject = vi.fn();
  const noop = vi.fn();
  const view = ScriptWorkspaceView({
    sources,
    selectedSourceId: sources[0]?.id ?? null,
    analysis: sources.length === 0 ? null : completedAnalysis,
    draftNarration:
      sources.length === 0 ? "" : completedAnalysis.analysis!.narrationText,
    dirty: false,
    loading: false,
    importing: false,
    running: false,
    problemCode: "project.recovery_required",
    resultDisposition: null,
    onImport: noop,
    onReplace: noop,
    onSelectSource: noop,
    onAnalyze: noop,
    onReopenProject,
    onChangeNarration: noop,
  });
  const action = findButtonByText(view, "重新打开项目…");
  expect(action).not.toBeNull();

  action!.props.onClick?.();

  expect(onReopenProject).toHaveBeenCalledOnce();
  expect(noop).not.toHaveBeenCalled();
});

function findButtonByText(
  node: ReactNode,
  label: string,
): ReactElement<{ onClick?: (event?: unknown) => void }> | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const match = findButtonByText(child, label);
      if (match !== null) return match;
    }
    return null;
  }
  if (
    !isValidElement<{
      children?: ReactNode;
      onClick?: (event?: unknown) => void;
    }>(node)
  ) {
    return null;
  }
  if (node.type === "button" && textContent(node.props.children) === label) {
    return node;
  }
  return findButtonByText(node.props.children, label);
}

function textContent(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map(textContent).join("");
  }
  return isValidElement<{ children?: ReactNode }>(node)
    ? textContent(node.props.children)
    : "";
}

test("narration revision sync refreshes Sources even while a Script action is busy", async () => {
  const latest = { revision: "b".repeat(64), sources: [] };
  const refresh = vi.fn().mockResolvedValue(latest);

  await expect(
    runProjectSourcesRefresh(
      "narration_revision_sync",
      true,
      refresh,
    ),
  ).resolves.toEqual(latest);
  expect(refresh).toHaveBeenCalledOnce();

  refresh.mockClear();
  await expect(
    runProjectSourcesRefresh("user_reload", true, refresh),
  ).resolves.toBeNull();
  expect(refresh).not.toHaveBeenCalled();
});

test("locked narration changes require an explicit Chinese confirmation", () => {
  const markup = renderToStaticMarkup(
    createElement(NarrationInvalidationDialog, {
      intent: "spoken_text",
      onDecision: vi.fn(),
    }),
  );

  expect(markup).toContain("旁白母版将失效");
  expect(markup).toContain(
    "修改旁白内容或声音设置后，需要重新生成并锁定旁白。",
  );
  expect(markup).toContain(">保留当前母版<");
  expect(markup).toContain(">继续修改<");
});

test("Script reanalysis uses its own locked-master confirmation copy", () => {
  const markup = renderToStaticMarkup(
    createElement(NarrationInvalidationDialog, {
      intent: "script_analysis",
      onDecision: vi.fn(),
    }),
  );

  expect(markup).toContain("旁白母版将失效");
  expect(markup).toContain("重新分析后，需要重新生成并锁定旁白。");
  expect(markup).toContain("保留当前母版");
  expect(markup).toContain("继续分析");
  expect(markup).not.toContain("继续修改");
});

test("an empty Script workspace offers one accessible import action", () => {
  const markup = renderToStaticMarkup(
    createElement(ScriptWorkspaceView, {
      sources: [],
      selectedSourceId: null,
      analysis: null,
      draftNarration: "",
      dirty: false,
      loading: false,
      importing: false,
      running: false,
      problemCode: null,
      resultDisposition: null,
      onImport: vi.fn(),
      onReplace: vi.fn(),
      onSelectSource: vi.fn(),
      onAnalyze: vi.fn(),
      onChangeNarration: vi.fn(),
    }),
  );

  expect(markup).toContain('role="region"');
  expect(markup).toContain('aria-label="剧本工作区"');
  expect(markup).toContain("还没有剧本");
  expect(markup).toContain("导入剧本");
  expect(markup).not.toContain("分析剧本");
});

test("a completed analysis exposes editable narration while marking structural headings as not narrated", () => {
  const noop = vi.fn();
  const markup = renderToStaticMarkup(
    createElement(
      "div",
      null,
      createElement(ScriptWorkspaceView, {
        sources: [source],
        selectedSourceId: source.id,
        analysis: completedAnalysis,
        draftNarration: completedAnalysis.analysis!.narrationText,
        dirty: false,
        loading: false,
        importing: false,
        running: false,
        problemCode: null,
        resultDisposition: "generated",
        onImport: noop,
        onReplace: noop,
        onSelectSource: noop,
        onAnalyze: noop,
        onChangeNarration: noop,
      }),
      createElement(ScriptInspectorView, {
        source,
        analysis: completedAnalysis,
        loading: false,
        running: false,
        problemCode: null,
        resultDisposition: "generated",
      }),
    ),
  );

  expect(markup).toContain('role="listbox"');
  expect(markup).toContain('aria-label="源剧本"');
  expect(markup).toContain('aria-label="可朗读内容"');
  expect(markup).toContain("指甲抠进岩缝。");
  expect(markup).toContain("这地方，门是从外面锁死的。");
  expect(markup).toContain("【爆款 Hook】：");
  expect(markup).toContain("【结尾钩子】：");
  expect(markup.match(/不朗读/gu)).toHaveLength(2);
  expect(markup).toContain("结尾形成完整钩子");
  expect(markup).toContain("没有发现问题");
});

test("an edited narration exposes a save action and macOS shortcut", () => {
  const noop = vi.fn();
  const markup = renderToStaticMarkup(
    createElement(ScriptWorkspaceView, {
      sources: [source],
      selectedSourceId: source.id,
      analysis: completedAnalysis,
      draftNarration: "人工调整后的旁白。",
      dirty: true,
      loading: false,
      importing: false,
      saving: false,
      running: false,
      problemCode: null,
      resultDisposition: null,
      onImport: noop,
      onReplace: noop,
      onSelectSource: noop,
      onAnalyze: noop,
      onSaveNarration: noop,
      onChangeNarration: noop,
    }),
  );

  expect(markup).toContain("保存修改");
  expect(markup).toContain('aria-keyshortcuts="Meta+S"');
  const saveButton = markup.match(
    /<button[^>]*aria-keyshortcuts="Meta\+S"[^>]*>保存修改<\/button>/u,
  );
  expect(saveButton?.[0]).not.toContain("disabled");
});

test("a saved narration edit receives an explicit success announcement", () => {
  const noop = vi.fn();
  const markup = renderToStaticMarkup(
    createElement(ScriptWorkspaceView, {
      sources: [source],
      selectedSourceId: source.id,
      analysis: completedAnalysis,
      draftNarration: "已保存的人工旁白。",
      dirty: false,
      saved: true,
      loading: false,
      importing: false,
      saving: false,
      running: false,
      problemCode: null,
      resultDisposition: null,
      onImport: noop,
      onReplace: noop,
      onSelectSource: noop,
      onAnalyze: noop,
      onSaveNarration: noop,
      onChangeNarration: noop,
    }),
  );

  expect(markup).toContain("旁白修改已保存");
  expect(markup).not.toContain("当前内容与分析结果一致");
});

test("a running Script analysis exposes an indeterminate progress announcement", () => {
  const noop = vi.fn();
  const runningSource = { ...source, analysisStatus: "running" as const };
  const markup = renderToStaticMarkup(
    createElement(ScriptWorkspaceView, {
      sources: [runningSource],
      selectedSourceId: runningSource.id,
      analysis: {
        sourceId: runningSource.id,
        status: "running",
        analysis: null,
        problem: null,
        agentRunAction: null,
      },
      draftNarration: "",
      dirty: false,
      loading: false,
      importing: false,
      running: true,
      analysisPhase: "cache_check",
      problemCode: null,
      resultDisposition: null,
      onImport: noop,
      onReplace: noop,
      onSelectSource: noop,
      onAnalyze: noop,
      onChangeNarration: noop,
    }),
  );

  expect(markup).toContain('role="progressbar"');
  expect(markup).toContain('aria-label="剧本分析进度"');
  expect(markup).toContain('aria-valuetext="正在检查可复用结果…"');
  expect(markup).not.toContain("aria-valuenow");
  expect(markup).toContain("正在检查可复用结果…");
  expect(markup).toContain('aria-live="polite"');
});

test("a started Script Analysis event exposes an exact run-bound stop action", () => {
  const onCancel = vi.fn();
  const activeRun = projectScriptAnalysisActiveRun(
    null,
    {
      cursor: 8,
      type: "script.analysis.started",
      projectId: "project_fixture",
      sourceId: source.id,
      runId: "agent_run_active_fixture",
      occurredAt: "2026-07-30T00:00:00.000Z",
    },
    source.id,
  );
  const view = ScriptWorkspaceView({
    sources: [{ ...source, analysisStatus: "running" }],
    selectedSourceId: source.id,
    analysis: {
      sourceId: source.id,
      status: "running",
      analysis: null,
      problem: null,
      agentRunAction: null,
    },
    draftNarration: "",
    dirty: false,
    loading: false,
    importing: false,
    running: true,
    activeRunId: activeRun?.runId ?? null,
    stopping: false,
    problemCode: null,
    resultDisposition: null,
    onImport: vi.fn(),
    onReplace: vi.fn(),
    onSelectSource: vi.fn(),
    onAnalyze: vi.fn(),
    onCancel,
    onChangeNarration: vi.fn(),
  });

  const stop = findButtonByText(view, "停止分析");
  expect(stop).not.toBeNull();
  stop!.props.onClick?.();
  expect(onCancel).toHaveBeenCalledWith("agent_run_active_fixture");
});

test("a late terminal event cannot clear a successor Script Analysis run", () => {
  const successor = {
    sourceId: source.id,
    runId: "agent_run_successor_fixture",
  };
  const event = (runId: string): DesktopProductionEvent => ({
    cursor: 9,
    type: "script.analysis.cancelled",
    projectId: "project_fixture",
    sourceId: source.id,
    runId,
    occurredAt: "2026-07-30T00:00:01.000Z",
  });

  expect(
    projectScriptAnalysisActiveRun(
      successor,
      event("agent_run_predecessor_fixture"),
      source.id,
    ),
  ).toEqual(successor);
  expect(
    projectScriptAnalysisActiveRun(
      successor,
      event(successor.runId),
      source.id,
    ),
  ).toBeNull();
});

test("a pending stop uses a calm disabled action label", () => {
  const markup = renderToStaticMarkup(
    createElement(ScriptWorkspaceView, {
      sources: [{ ...source, analysisStatus: "running" }],
      selectedSourceId: source.id,
      analysis: {
        sourceId: source.id,
        status: "running",
        analysis: null,
        problem: null,
        agentRunAction: {
          kind: "cancel",
          runId: "agent_run_stopping_fixture",
        },
      },
      draftNarration: "",
      dirty: false,
      loading: false,
      importing: false,
      running: true,
      activeRunId: "agent_run_stopping_fixture",
      stopping: true,
      problemCode: null,
      resultDisposition: null,
      onImport: vi.fn(),
      onReplace: vi.fn(),
      onSelectSource: vi.fn(),
      onAnalyze: vi.fn(),
      onCancel: vi.fn(),
      onChangeNarration: vi.fn(),
    }),
  );

  expect(markup).toContain("正在停止…");
  expect(markup).toContain("disabled");
  expect(markup).not.toContain(">停止分析<");
});

test.each([
  {
    kind: "resume" as const,
    label: "继续恢复",
    problem: {
      code: "script.analysis_resume_available",
      messageKey: "script.analysis.resume_available",
      retryable: true,
    },
    title: "可以继续恢复",
    body: "本地已有完整结果，继续恢复不会再次调用 Agent。",
  },
  {
    kind: "retry" as const,
    label: "重新运行",
    problem: {
      code: "agent.run_interrupted",
      messageKey: "script.analysis.interrupted",
      retryable: true,
    },
    title: "剧本分析已中断",
    body: "上次运行未完成，不会自动再次调用 Agent。确认后可重新运行。",
  },
])(
  "a $kind continuation exposes its exact action and calm explanation",
  ({ kind, label, problem, title, body }) => {
    const onAnalyze = vi.fn();
    const runId = `agent_run_${kind}_fixture`;
    const view = ScriptWorkspaceView({
      sources: [{ ...source, analysisStatus: "failed" }],
      selectedSourceId: source.id,
      analysis: {
        sourceId: source.id,
        status: "failed",
        analysis: null,
        problem,
        agentRunAction: { kind, runId },
      },
      draftNarration: "",
      dirty: false,
      loading: false,
      importing: false,
      running: false,
      problemCode: null,
      resultDisposition: null,
      onImport: vi.fn(),
      onReplace: vi.fn(),
      onSelectSource: vi.fn(),
      onAnalyze,
      onChangeNarration: vi.fn(),
    });

    expect(renderToStaticMarkup(view)).toContain(title);
    expect(renderToStaticMarkup(view)).toContain(body);
    const action = findButtonByText(view, label);
    expect(action).not.toBeNull();
    action!.props.onClick?.();
    expect(onAnalyze).toHaveBeenCalledWith({
      kind,
      expectedRunId: runId,
    });
  },
);

test("a resumed result states that no Agent call was repeated", () => {
  const markup = renderToStaticMarkup(
    createElement(ScriptWorkspaceView, {
      sources: [source],
      selectedSourceId: source.id,
      analysis: completedAnalysis,
      draftNarration: completedAnalysis.analysis!.narrationText,
      dirty: false,
      loading: false,
      importing: false,
      running: false,
      problemCode: null,
      resultDisposition: "resumed",
      onImport: vi.fn(),
      onReplace: vi.fn(),
      onSelectSource: vi.fn(),
      onAnalyze: vi.fn(),
      onChangeNarration: vi.fn(),
    }),
  );

  expect(markup).toContain("已继续恢复分析结果");
  expect(markup).toContain("本次使用本地已完成结果，没有再次调用 Agent。");
});

test("a local resume reports recovery without false analysis progress", () => {
  const markup = renderToStaticMarkup(
    createElement(ScriptWorkspaceView, {
      sources: [{ ...source, analysisStatus: "stale" }],
      selectedSourceId: source.id,
      analysis: {
        ...completedAnalysis,
        status: "stale",
        agentRunAction: {
          kind: "resume",
          runId: completedAnalysis.analysis!.agentRunId,
        },
      },
      draftNarration: completedAnalysis.analysis!.narrationText,
      dirty: false,
      loading: false,
      importing: false,
      running: true,
      restoringLocally: true,
      problemCode: null,
      resultDisposition: null,
      onImport: vi.fn(),
      onReplace: vi.fn(),
      onSelectSource: vi.fn(),
      onAnalyze: vi.fn(),
      onChangeNarration: vi.fn(),
    }),
  );

  expect(markup).toContain("正在恢复本地分析结果…");
  expect(markup).not.toContain('role="progressbar"');
  expect(markup).not.toContain("正在分析剧本…");
});

test("a cancelled run is reported calmly without a generic failure claim", () => {
  const onAnalyze = vi.fn();
  const cancelledSnapshot: SourceAnalysisSnapshot = {
    sourceId: source.id,
    status: "failed",
    analysis: null,
    problem: {
      code: "agent.batch_cancelled",
      messageKey: "script.analysis.cancelled",
      retryable: false,
    },
    agentRunAction: {
      kind: "retry",
      runId: "agent_run_cancelled_fixture",
    },
  };
  const view = ScriptWorkspaceView({
    sources: [{ ...source, analysisStatus: "failed" }],
    selectedSourceId: source.id,
    analysis: cancelledSnapshot,
    draftNarration: "",
    dirty: false,
    loading: false,
    importing: false,
    running: false,
    problemCode: null,
    resultDisposition: null,
    onImport: vi.fn(),
    onReplace: vi.fn(),
    onSelectSource: vi.fn(),
    onAnalyze,
    onChangeNarration: vi.fn(),
  });
  const markup = renderToStaticMarkup(view);

  expect(markup).toContain("剧本分析已取消");
  expect(markup).toContain("原剧本没有更改，需要时可重新运行。");
  expect(markup).toContain("重新运行");
  expect(markup).not.toContain("无法分析剧本");
  expect(scriptAnalysisProblemCodeForSnapshot(cancelledSnapshot)).toBeNull();
  const rerun = findButtonByText(view, "重新运行");
  expect(rerun).not.toBeNull();
  rerun!.props.onClick?.();
  expect(onAnalyze).toHaveBeenCalledWith({
    kind: "retry",
    expectedRunId: "agent_run_cancelled_fixture",
  });
});

test("only the selected Source Script's ordered Production Events drive its progress phase", () => {
  const event = (
    sourceId: string,
    type: string,
    phase?: DesktopProductionEvent["phase"],
  ): DesktopProductionEvent => ({
    cursor: 1,
    type,
    projectId: "project_fixture",
    sourceId,
    occurredAt: "2026-07-28T00:00:00.000Z",
    ...(phase === undefined ? {} : { phase }),
  });

  expect(
    projectScriptAnalysisProgressPhase(
      "agent",
      event("source_other", "script.analysis.progress", "saving"),
      source.id,
    ),
  ).toBe("agent");
  expect(
    projectScriptAnalysisProgressPhase(
      "agent",
      event(source.id, "script.analysis.progress", "validating"),
      source.id,
    ),
  ).toBe("validating");
  expect(
    projectScriptAnalysisProgressPhase(
      "validating",
      event(source.id, "script.analysis.completed"),
      source.id,
    ),
  ).toBeNull();
});

test("an invalid structured result offers a Chinese retry without exposing raw validation details", () => {
  const noop = vi.fn();
  const failedSource = { ...source, analysisStatus: "failed" as const };
  const markup = renderToStaticMarkup(
    createElement(
      "div",
      null,
      createElement(ScriptWorkspaceView, {
        sources: [failedSource],
        selectedSourceId: failedSource.id,
        analysis: {
          sourceId: failedSource.id,
          status: "failed",
          analysis: null,
          problem: {
            code: "script.analysis_invalid",
            messageKey: "script.analysis.invalid",
            retryable: true,
          },
          agentRunAction: null,
        },
        draftNarration: "",
        dirty: false,
        loading: false,
        importing: false,
        running: false,
        problemCode: "script.analysis_invalid",
        resultDisposition: null,
        onImport: noop,
        onReplace: noop,
        onSelectSource: noop,
        onAnalyze: noop,
        onChangeNarration: noop,
      }),
      createElement(ScriptInspectorView, {
        source: failedSource,
        analysis: null,
        loading: false,
        running: false,
        problemCode: "script.analysis_invalid",
        resultDisposition: null,
      }),
    ),
  );

  expect(markup).toContain('role="alert"');
  expect(markup).toContain("分析结果需要检查");
  expect(markup).toContain("再试一次");
  expect(markup).toContain('aria-label="验证问题"');
  expect(markup).not.toContain("analysis_invalid");
  expect(markup).not.toContain("instancePath");
});

test("a Script resource limit offers a clear replacement action without a futile retry", () => {
  const noop = vi.fn();
  const failedSource = { ...source, analysisStatus: "failed" as const };
  const markup = renderToStaticMarkup(
    createElement(ScriptWorkspaceView, {
      sources: [failedSource],
      selectedSourceId: failedSource.id,
      analysis: {
        sourceId: failedSource.id,
        status: "failed",
        analysis: null,
        problem: {
          code: "script_analysis.resource_limit",
          messageKey: "script.analysis.resource_limit",
          retryable: false,
        },
        agentRunAction: null,
      },
      draftNarration: "",
      dirty: false,
      loading: false,
      importing: false,
      running: false,
      problemCode: "script_analysis.resource_limit",
      resultDisposition: null,
      onImport: noop,
      onReplace: noop,
      onSelectSource: noop,
      onAnalyze: noop,
      onChangeNarration: noop,
    }),
  );

  expect(markup).toContain("剧本内容超出处理范围");
  expect(markup).toContain("请精简原文，或替换为较短的 TXT 文件。");
  expect(markup).toContain(">替换原文<");
  expect(markup).not.toContain(">再试一次<");
  expect(markup).not.toContain(">重新分析<");
  expect(markup).not.toContain("script_analysis.resource_limit");
  expect(markup).not.toContain("documentStrings");
});

test("a timed-out Script Analysis names the timeout and points to connectivity recovery", () => {
  const noop = vi.fn();
  const onAnalyze = vi.fn();
  const failedSource = { ...source, analysisStatus: "failed" as const };
  const analysis: SourceAnalysisSnapshot = {
    sourceId: failedSource.id,
    status: "failed",
    analysis: null,
    problem: {
      code: "agent.batch_timed_out",
      messageKey: "script.analysis.failed",
      retryable: true,
    },
    agentRunAction: {
      kind: "retry",
      runId: "agent_run_timed_out_fixture",
    },
  };
  expect(scriptAnalysisProblemCodeForSnapshot(analysis)).toBe(
    "agent.batch_timed_out",
  );
  const view = ScriptWorkspaceView({
    sources: [failedSource],
    selectedSourceId: failedSource.id,
    analysis,
    draftNarration: "",
    dirty: false,
    loading: false,
    importing: false,
    running: false,
    problemCode: "agent.batch_timed_out",
    resultDisposition: null,
    onImport: noop,
    onReplace: noop,
    onSelectSource: noop,
    onAnalyze,
    onChangeNarration: noop,
  });
  const markup = renderToStaticMarkup(view);

  expect(markup).toContain("剧本分析超时");
  expect(markup).toContain(
    "剧本整理 Agent 等待时间过长，本次分析已停止，原剧本未更改。请确认命令行程序能够连接服务，然后再试一次。",
  );
  expect(markup).toContain(">再试一次<");
  expect(markup).not.toContain("请检查剧本整理 Agent 的设置");
  expect(markup).not.toContain("剧本分析已中断");
  expect(markup).not.toContain("agent.batch_timed_out");
  const retry = findButtonByText(view, "再试一次");
  expect(retry).not.toBeNull();
  retry!.props.onClick?.({ type: "click" });
  expect(onAnalyze).toHaveBeenCalledWith({
    kind: "retry",
    expectedRunId: "agent_run_timed_out_fixture",
  });
});

test("a failed reanalysis keeps the previous narration without reporting validation success", () => {
  const noop = vi.fn();
  const markup = renderToStaticMarkup(
    createElement(
      "div",
      null,
      createElement(ScriptWorkspaceView, {
        sources: [source],
        selectedSourceId: source.id,
        analysis: completedAnalysis,
        draftNarration: completedAnalysis.analysis!.narrationText,
        dirty: false,
        loading: false,
        importing: false,
        running: false,
        problemCode: "script.analysis_invalid",
        resultDisposition: null,
        onImport: noop,
        onReplace: noop,
        onSelectSource: noop,
        onAnalyze: noop,
        onChangeNarration: noop,
      }),
      createElement(ScriptInspectorView, {
        source,
        analysis: completedAnalysis,
        loading: false,
        running: false,
        problemCode: "script.analysis_invalid",
        resultDisposition: null,
      }),
    ),
  );

  expect(markup).toContain("指甲抠进岩缝。");
  expect(markup).toContain("分析结果需要检查");
  expect(markup).toContain('aria-label="验证问题"');
  expect(markup).not.toContain("没有发现问题");
});

test("an unchanged analysis reports that the previous result was reused", () => {
  const noop = vi.fn();
  const markup = renderToStaticMarkup(
    createElement(ScriptWorkspaceView, {
      sources: [source],
      selectedSourceId: source.id,
      analysis: completedAnalysis,
      draftNarration: completedAnalysis.analysis!.narrationText,
      dirty: false,
      loading: false,
      importing: false,
      running: false,
      problemCode: null,
      resultDisposition: "reused",
      onImport: noop,
      onReplace: noop,
      onSelectSource: noop,
      onAnalyze: noop,
      onChangeNarration: noop,
    }),
  );

  expect(markup).toContain('aria-label="分析状态"');
  expect(markup).toContain("已复用上次结果");
  expect(markup).toContain("剧本、分析设置和运行环境均未变化。");
});

test("a runtime-stale analysis explains that analysis must be updated", () => {
  const noop = vi.fn();
  const markup = renderToStaticMarkup(
    createElement(ScriptWorkspaceView, {
      sources: [source],
      selectedSourceId: source.id,
      analysis: {
        sourceId: source.id,
        status: "stale",
        analysis: null,
        problem: null,
        agentRunAction: null,
      },
      draftNarration: "",
      dirty: false,
      loading: false,
      importing: false,
      running: false,
      problemCode: null,
      resultDisposition: null,
      onImport: noop,
      onReplace: noop,
      onSelectSource: noop,
      onAnalyze: noop,
      onChangeNarration: noop,
    }),
  );

  expect(markup).toContain("分析结果需要更新");
  expect(markup).toContain("剧本、分析设置或运行环境已变化。请重新分析。");
  expect(markup).toContain("重新分析");
  expect(markup).toContain("替换原文");
});

test.each([
  ["ArrowDown", 0, 3, 1],
  ["ArrowDown", 2, 3, 0],
  ["ArrowUp", 0, 3, 2],
  ["Home", 2, 3, 0],
  ["End", 0, 3, 2],
])(
  "%s moves Source Script selection through the accessible listbox",
  (key, current, count, expected) => {
    expect(nextSourceScriptIndex(key, current, count)).toBe(expected);
  },
);

test("a completed narration save keeps edits typed while the request was in flight", () => {
  expect(
    reconcileCompletedNarrationSave(
      "请求发出后继续输入的旁白。",
      "本次请求提交的旁白。",
    ),
  ).toEqual({
    baselineNarration: "本次请求提交的旁白。",
    draftNarration: "请求发出后继续输入的旁白。",
    saved: false,
  });
  expect(
    reconcileCompletedNarrationSave(
      "本次请求提交的旁白。",
      "本次请求提交的旁白。",
    ),
  ).toEqual({
    baselineNarration: "本次请求提交的旁白。",
    draftNarration: "本次请求提交的旁白。",
    saved: true,
  });
});

test("Source replacement only invalidates the workspace when bytes changed", () => {
  expect(sourceReplacementChangedContent(source.sha256, source)).toBe(false);
  expect(
    sourceReplacementChangedContent(source.sha256, {
      ...source,
      sha256: "b".repeat(64),
    }),
  ).toBe(true);
});

test.each([
  ["未改动的旧结果", "未改动的旧结果", "新分析结果", "新分析结果"],
  ["我的本地修改", "未改动的旧结果", "新分析结果", "我的本地修改"],
])(
  "reanalysis reconciles the narration draft without losing local edits",
  (currentDraft, currentBaseline, nextNarration, expected) => {
    expect(
      reconcileNarrationDraft(currentDraft, currentBaseline, nextNarration),
    ).toBe(expected);
  },
);

test("a rejected Source Script import explains how to choose a usable file", () => {
  const noop = vi.fn();
  const markup = renderToStaticMarkup(
    createElement(ScriptWorkspaceView, {
      sources: [],
      selectedSourceId: null,
      analysis: null,
      draftNarration: "",
      dirty: false,
      loading: false,
      importing: false,
      running: false,
      problemCode: "source.encoding_invalid",
      resultDisposition: null,
      onImport: noop,
      onReplace: noop,
      onSelectSource: noop,
      onAnalyze: noop,
      onChangeNarration: noop,
    }),
  );

  expect(markup).toContain('role="alert"');
  expect(markup).toContain("无法导入剧本");
  expect(markup).toContain("请选择 UTF-8 编码且包含内容的 TXT 文件。");
  expect(markup).toContain("重新选择");
  expect(markup).not.toContain("encoding_invalid");
});

test("an analysis persistence failure is not mislabeled as an import problem", () => {
  expect(scriptAnalysisProblemCopy("source.analysis_save_failed")).toEqual({
    title: "script.problem.analysis.title",
    body: "script.problem.analysis.body",
  });
});

test("the released writer limit explains how to continue without exposing a raw code", () => {
  expect(scriptAnalysisProblemCopy("source.resource_limit")).toEqual({
    title: "script.problem.sourceLimit.title",
    body: "script.problem.sourceLimit.body",
  });
});

test("a narration persistence failure preserves the draft and offers a save retry", () => {
  const noop = vi.fn();
  const markup = renderToStaticMarkup(
    createElement(ScriptWorkspaceView, {
      sources: [source],
      selectedSourceId: source.id,
      analysis: completedAnalysis,
      draftNarration: "仍保留在编辑器中的修改。",
      dirty: true,
      loading: false,
      importing: false,
      saving: false,
      running: false,
      problemCode: "source.narration_save_failed",
      resultDisposition: null,
      onImport: noop,
      onReplace: noop,
      onSelectSource: noop,
      onAnalyze: noop,
      onSaveNarration: noop,
      onChangeNarration: noop,
    }),
  );

  expect(scriptAnalysisProblemCopy("source.narration_save_failed")).toEqual({
    title: "script.problem.narrationSave.title",
    body: "script.problem.narrationSave.body",
  });
  expect(markup).toContain("无法保存旁白");
  expect(markup).toContain("修改仍保留在编辑器中。请再试一次。");
  expect(markup).toContain("再试一次");
  expect(markup).not.toContain("重新选择");
});

test.each([
  "agent.batch_configuration_invalid",
  "agent.profile_unavailable",
  "agent.profiles_invalid",
  "agent.profiles_unavailable",
  "agent.output_schema_unavailable",
])("%s routes recovery to Agent settings", (problemCode) => {
  const noop = vi.fn();
  const markup = renderToStaticMarkup(
    createElement(ScriptWorkspaceView, {
      sources: [source],
      selectedSourceId: source.id,
      analysis: completedAnalysis,
      draftNarration: completedAnalysis.analysis!.narrationText,
      dirty: false,
      loading: false,
      importing: false,
      running: false,
      problemCode,
      resultDisposition: null,
      onImport: noop,
      onReplace: noop,
      onSelectSource: noop,
      onAnalyze: noop,
      onOpenSettings: noop,
      onChangeNarration: noop,
    }),
  );

  expect(markup).toContain("无法分析剧本");
  expect(markup).toContain("打开 Agent 设置");
  expect(markup).not.toContain(">再试一次<");
});

test("an ineligible production CLI offers only the Agent Settings recovery", () => {
  const onOpenSettings = vi.fn();
  const view = ScriptWorkspaceView({
    sources: [source],
    selectedSourceId: source.id,
    analysis: completedAnalysis,
    draftNarration: completedAnalysis.analysis!.narrationText,
    dirty: false,
    loading: false,
    importing: false,
    running: false,
    problemCode: "agent.cli_production_unavailable",
    resultDisposition: null,
    onImport: vi.fn(),
    onReplace: vi.fn(),
    onSelectSource: vi.fn(),
    onAnalyze: vi.fn(),
    onOpenSettings,
    onChangeNarration: vi.fn(),
  });
  const markup = renderToStaticMarkup(view);

  expect(markup).toContain("无法用于生产任务");
  expect(markup).toContain(
    "当前命令行程序不可用于生产任务。请选择已通过生产检查的 Codex；Kimi 与自定义 CLI 仍可用于 Agent 控制台。",
  );
  expect(markup).not.toContain(">再试一次<");
  expect(markup).not.toContain(">重新分析<");
  const action = findButtonByText(view, "打开 Agent 设置");
  expect(action).not.toBeNull();
  action!.props.onClick?.();
  expect(onOpenSettings).toHaveBeenCalledOnce();
});

test("a Source Script list failure offers a read retry instead of a file chooser", () => {
  const markup = renderToStaticMarkup(
    createElement(ScriptWorkspaceView, {
      sources: [],
      selectedSourceId: null,
      analysis: null,
      draftNarration: "",
      dirty: false,
      loading: false,
      importing: false,
      running: false,
      problemCode: "source.list_failed",
      resultDisposition: null,
      onImport: vi.fn(),
      onReplace: vi.fn(),
      onSelectSource: vi.fn(),
      onAnalyze: vi.fn(),
      onChangeNarration: vi.fn(),
    }),
  );

  expect(markup).toContain("再试一次");
  expect(markup).not.toContain("重新选择");
});
