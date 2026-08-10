/** @vitest-environment happy-dom */

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import type {
  DesktopProductionEvent,
  StaticComicDesktopApi,
} from "../shared/desktop-api";
import type { EpisodeStoryboardSnapshot } from "../shared/storyboard-api";
import { useStoryboardWorkspace } from "./storyboard-workspace-controller";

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
  vi.unstubAllGlobals();
});

test("已持久化的分镜成功事件在原生成请求仍等待时结束生成并显示结果", async () => {
  let productionListener: ((event: DesktopProductionEvent) => void) | null =
    null;
  const initial = storyboardSnapshot(false);
  const completed = storyboardSnapshot(true);
  const getEpisodeStoryboard = vi
    .fn()
    .mockResolvedValueOnce({ ok: true, value: initial })
    .mockResolvedValue({ ok: true, value: completed });
  const boundary = {
    getEpisodeStoryboard,
    generateEpisodeStoryboard: vi
      .fn()
      .mockReturnValue(new Promise<never>(() => {})),
    onProductionEvent: vi.fn((listener) => {
      productionListener = listener;
      return () => {};
    }),
  } as unknown as StaticComicDesktopApi;
  vi.stubGlobal("window", { staticComic: boundary });

  await act(async () => root.render(createElement(StoryboardHarness)));
  await vi.waitFor(() =>
    expect(controllerState().dataset.shotCount).toBe("0"),
  );

  await act(async () => generateButton().click());
  await vi.waitFor(() =>
    expect(boundary.generateEpisodeStoryboard).toHaveBeenCalledOnce(),
  );
  expect(controllerState().dataset.operation).toBe("generate");

  await act(async () => {
    productionListener?.({
      cursor: 56,
      type: "storyboard.completed",
      projectId: "project_fixture",
      sourceId: "source_fixture",
      episodeId: initial.episodeId,
      occurredAt: "2026-08-10T05:48:59.709Z",
    });
  });

  await vi.waitFor(() =>
    expect(controllerState().dataset.shotCount).toBe("1"),
  );
  expect(controllerState().dataset.operation).toBe("none");
  expect(controllerState().dataset.status).toBe("waiting_approval");
  expect(getEpisodeStoryboard).toHaveBeenCalledTimes(2);
});

function StoryboardHarness() {
  const controller = useStoryboardWorkspace({
    projectRevision: "a".repeat(64),
    selectedEpisodeId: "episode_fixture",
    timelineRevision: 7,
    onProjectStateChanged: async () => {},
  });
  return createElement(
    "div",
    null,
    createElement("button", {
      id: "generate-storyboard",
      onClick: () => void controller.generate("manual"),
    }),
    createElement("div", {
      id: "storyboard-controller-state",
      "data-shot-count": String(controller.snapshot?.shots.length ?? 0),
      "data-operation": controller.operation?.kind ?? "none",
      "data-status": controller.snapshot?.status ?? "none",
    }),
  );
}

function controllerState(): HTMLDivElement {
  return container.querySelector("#storyboard-controller-state")!;
}

function generateButton(): HTMLButtonElement {
  return container.querySelector("#generate-storyboard")!;
}

function storyboardSnapshot(completed: boolean): EpisodeStoryboardSnapshot {
  return {
    projectRevision: (completed ? "b" : "a").repeat(64),
    episodeId: "episode_fixture",
    timelineRevision: 7,
    storyboardRevision: completed ? 1 : null,
    promptManifestRevision: null,
    status: completed ? "waiting_approval" : "blocked",
    approvalStatus: completed ? "unapproved" : null,
    fps: 30,
    durationFrames: 90,
    primaryAspectRatio: "9:16",
    allowedSourceRatios: ["9:16", "3:4"],
    projectImageModel: "jimeng-5.0-lite",
    shots: completed
      ? [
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
        ]
      : [],
    problem: null,
  };
}
