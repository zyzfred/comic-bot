/** @vitest-environment happy-dom */

import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import type { EpisodeStoryboardSnapshot } from "../shared/storyboard-api";
import { useStoryboardApprovalTransition } from "./app";
import { StoryboardWorkspace } from "./storyboard-workspace";

let container: HTMLDivElement;
let root: Root;
const reactActEnvironment = globalThis as typeof globalThis & {
  IS_REACT_ACT_ENVIRONMENT: boolean;
};

beforeEach(() => {
  reactActEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  reactActEnvironment.IS_REACT_ACT_ENVIRONMENT = false;
});

test("点击真实确认按钮后以审批返回的新修订进入生图阶段", async () => {
  const approved = approvedSnapshot();
  const approve = vi.fn().mockResolvedValue(approved);
  await renderHarness(approve);

  await act(async () => confirmButton().click());

  await vi.waitFor(() =>
    expect(state().dataset.stage).toBe("stage.images"),
  );
  expect(state().dataset.candidateProjectRevision).toBe(
    approved.projectRevision,
  );
  expect(approve).toHaveBeenCalledOnce();

  await act(async () => newerProjectRevisionButton().click());
  expect(state().dataset.candidateProjectRevision).toBe("c".repeat(64));
});

test("确认失败时真实分镜页面保持可见且不切换修订", async () => {
  const approve = vi.fn().mockResolvedValue(null);
  await renderHarness(approve);

  await act(async () => confirmButton().click());
  await Promise.resolve();

  expect(state().dataset.stage).toBe("stage.storyboard");
  expect(state().dataset.candidateProjectRevision).toBe("a".repeat(64));
  expect(confirmButton()).toBeInstanceOf(HTMLButtonElement);
});

function ApprovalHarness({
  approve,
}: {
  approve(): Promise<EpisodeStoryboardSnapshot | null>;
}) {
  const [selectedStage, setSelectedStage] = useState<
    "stage.storyboard" | "stage.images"
  >("stage.storyboard");
  const [projectRevision, setProjectRevision] = useState("a".repeat(64));
  const transition = useStoryboardApprovalTransition(
    projectRevision,
    setSelectedStage,
  );
  return createElement(
    "div",
    null,
    createElement("output", {
      id: "approval-transition-state",
      "data-stage": selectedStage,
      "data-candidate-project-revision":
        transition.candidateProjectRevision,
    }),
    createElement("button", {
      id: "publish-newer-project-revision",
      onClick: () => setProjectRevision("c".repeat(64)),
    }),
    selectedStage === "stage.storyboard"
      ? createElement(StoryboardWorkspace, {
          snapshot: waitingSnapshot(),
          episodeOptions: [{ id: "episode_fixture", label: "第 01 集" }],
          selectedEpisodeId: "episode_fixture",
          selectedShotId: "shot_first",
          draftDirty: false,
          loading: false,
          operation: null,
          problemCode: null,
          onSelectEpisode: vi.fn(),
          onSelectShot: vi.fn(),
          onGenerate: vi.fn(),
          onReload: vi.fn(),
          onRetryShot: vi.fn(),
          onApprove: () => void transition.approveAndOpenImages(approve),
        })
      : createElement("section", { "aria-label": "生图" }, "生图"),
  );
}

async function renderHarness(
  approve: () => Promise<EpisodeStoryboardSnapshot | null>,
): Promise<void> {
  await act(async () =>
    root.render(createElement(ApprovalHarness, { approve })),
  );
}

function confirmButton(): HTMLButtonElement {
  const button = Array.from(container.querySelectorAll("button")).find(
    (candidate) => candidate.textContent?.trim() === "确认分镜",
  );
  expect(button).toBeDefined();
  return button!;
}

function state(): HTMLOutputElement {
  return container.querySelector("#approval-transition-state")!;
}

function newerProjectRevisionButton(): HTMLButtonElement {
  return container.querySelector("#publish-newer-project-revision")!;
}

function approvedSnapshot(): EpisodeStoryboardSnapshot {
  return {
    ...waitingSnapshot(),
    projectRevision: "b".repeat(64),
    storyboardRevision: 3,
    status: "compiling_prompts",
    approvalStatus: "approved",
  };
}

function waitingSnapshot(): EpisodeStoryboardSnapshot {
  return {
    projectRevision: "a".repeat(64),
    episodeId: "episode_fixture",
    timelineRevision: 7,
    storyboardRevision: 2,
    promptManifestRevision: null,
    status: "waiting_approval",
    approvalStatus: "unapproved",
    fps: 30,
    durationFrames: 90,
    primaryAspectRatio: "9:16",
    allowedSourceRatios: ["9:16", "3:4"],
    projectImageModel: "jimeng-5.0-lite",
    shots: [
      {
        id: "shot_first",
        startFrame: 0,
        endFrame: 90,
        narrationSegmentIds: ["narration_first"],
        narrationExcerpt: "正午的炼骨崖直插云天。",
        narrativeBeat: "炼骨崖建立",
        visualDescription: "正午的炼骨崖直插云天",
        scene: "炼骨崖",
        characters: [],
        action: "云雾流动",
        expression: "",
        composition: "远景",
        lighting: "正午日光",
        props: [],
        characterStateIds: [],
        textIdentityIds: [],
        sourceRatio: "9:16",
        imageModel: "jimeng-5.0-lite",
        motion: {
          type: "slow_push_in",
          startCrop: { x: 0, y: 0, width: 1, height: 1 },
          endCrop: { x: 0.05, y: 0.05, width: 0.9, height: 0.9 },
          easing: "ease_in_out",
        },
        promptStatus: "missing",
        userEdited: false,
        problem: null,
      },
    ],
    problem: null,
  };
}
