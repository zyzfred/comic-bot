import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, test, vi } from "vitest";

const finalWorkspaceHarness = vi.hoisted(() => ({
  useFinalWorkspace: vi.fn(() => ({
    snapshot: null,
    loading: false,
    operation: null,
    problemCode: null,
    videoUrl: null,
    videoKind: null,
    safeAreaEnabled: true,
    delivery: null,
    deliveryLoading: false,
    deliveryProblemCode: null,
    deliveryProblemRetryable: null,
    reload: vi.fn(),
    generatePreview: vi.fn(),
    renderFinal: vi.fn(),
    retry: vi.fn(),
    cancel: vi.fn(),
    revealFinal: vi.fn(),
    reloadDelivery: vi.fn(),
    exportDelivery: vi.fn(),
    toggleSafeArea: vi.fn(),
  })),
}));

vi.mock("./final-workspace-controller", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("./final-workspace-controller")>();
  return {
    ...actual,
    useFinalWorkspace: finalWorkspaceHarness.useFinalWorkspace,
  };
});

import { FinalWorkspaceStageBoundary } from "./app";

const baseProps = {
  episodeId: "episode_fixture",
  projectRevision: "a".repeat(64),
  candidateManifestRevision: 3,
  selectionManifestRevision: 2,
  candidateImagesLoading: false,
  onProjectStateChanged: vi.fn().mockResolvedValue(undefined),
};

beforeEach(() => {
  finalWorkspaceHarness.useFinalWorkspace.mockClear();
});

test("只有成片阶段激活工作区，离开后停用并允许重新进入", () => {
  const renderStage = (
    workspaceView: "stage" | "characters" | "settings",
    selectedStage:
      | "stage.script"
      | "stage.voice"
      | "stage.episodes"
      | "stage.rhythm"
      | "stage.characters"
      | "stage.storyboard"
      | "stage.images"
      | "stage.final",
  ) =>
    renderToStaticMarkup(
      createElement(FinalWorkspaceStageBoundary, {
        ...baseProps,
        onOpenProjectLibrary: vi.fn(),
        workspaceView,
        selectedStage,
      }),
    );

  expect(renderStage("stage", "stage.script")).toBe("");
  expect(finalWorkspaceHarness.useFinalWorkspace).not.toHaveBeenCalled();

  expect(renderStage("stage", "stage.final")).toContain("成片");
  expect(finalWorkspaceHarness.useFinalWorkspace).toHaveBeenCalledOnce();

  expect(renderStage("settings", "stage.final")).toBe("");
  expect(finalWorkspaceHarness.useFinalWorkspace).toHaveBeenCalledOnce();

  expect(renderStage("stage", "stage.final")).toContain("成片");
  expect(finalWorkspaceHarness.useFinalWorkspace).toHaveBeenCalledTimes(2);
});
