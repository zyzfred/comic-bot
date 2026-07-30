import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, test, vi } from "vitest";

import type { WritableProjectSnapshot } from "../shared/production-contract";
import type { RhythmWorkspaceController } from "./rhythm-workspace-controller";

const rhythmHarness = vi.hoisted(() => ({
  useRhythmWorkspace: vi.fn(),
}));

vi.mock("./rhythm-workspace-controller", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("./rhythm-workspace-controller")>();
  return {
    ...actual,
    useRhythmWorkspace: rhythmHarness.useRhythmWorkspace,
  };
});

import { ProjectWorkspace } from "./app";

const snapshot: WritableProjectSnapshot = {
  revision: "a".repeat(64),
  eventCursor: 0,
  project: {
    id: "project_stage_navigation_fixture",
    title: "阶段导航验收",
    packagePath: "/Projects/Stage Navigation.staticcomic",
    primaryAspectRatio: "9:16",
    createdAt: "2026-07-30T00:00:00.000Z",
    updatedAt: "2026-07-30T00:00:00.000Z",
    output: { width: 1_080, height: 1_920, fps: 30 },
  },
};

beforeEach(() => {
  vi.stubGlobal("window", {
    staticComic: {},
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    confirm: vi.fn(),
  });
});

test("配乐受保护操作进行时项目工作区禁用全部制作阶段导航", () => {
  rhythmHarness.useRhythmWorkspace.mockReturnValue(
    rhythmController({ importing: true }),
  );

  const markup = renderProjectWorkspace();
  const stageNavigation = markup.match(
    /<nav class="stage-rail"[^>]*>[\s\S]*?<\/nav>/,
  )?.[0];

  expect(stageNavigation).toBeDefined();
  expect(stageNavigation?.match(/<button/g)).toHaveLength(6);
  expect(stageNavigation?.match(/ disabled=""/g)).toHaveLength(6);
});

test("受保护操作完成后项目工作区恢复制作阶段导航", () => {
  rhythmHarness.useRhythmWorkspace.mockReturnValue(rhythmController());

  const markup = renderProjectWorkspace();
  const stageNavigation = markup.match(
    /<nav class="stage-rail"[^>]*>[\s\S]*?<\/nav>/,
  )?.[0];

  expect(stageNavigation).toBeDefined();
  expect(stageNavigation?.match(/<button/g)).toHaveLength(6);
  expect(stageNavigation).not.toContain('disabled=""');
});

function renderProjectWorkspace(): string {
  return renderToStaticMarkup(
    createElement(ProjectWorkspace, {
      snapshot,
      projectProblemCode: null,
      engineProblemCode: null,
      recoveringEngine: false,
      onRetryEngine: vi.fn(),
      onReopenProject: vi.fn(),
    }),
  );
}

function rhythmController(
  overrides: Partial<RhythmWorkspaceController> = {},
): RhythmWorkspaceController {
  return {
    snapshot: null,
    selectedClipId: null,
    auditioningTrackId: null,
    auditioningRoughMix: false,
    auditionUrl: null,
    loading: false,
    importing: false,
    saving: false,
    generating: false,
    planDirty: false,
    problemCode: null,
    reload: vi.fn(),
    importTrack: vi.fn(),
    selectClip: vi.fn(),
    addTrack: vi.fn(),
    moveClip: vi.fn(),
    removeClip: vi.fn(),
    changeClip: vi.fn(),
    changeDucking: vi.fn(),
    changeSnapTolerance: vi.fn(),
    discardPlan: vi.fn(),
    savePlan: vi.fn(),
    generate: vi.fn(),
    auditionTrack: vi.fn(),
    auditionRoughMix: vi.fn(),
    stopAudition: vi.fn(),
    ...overrides,
  };
}
