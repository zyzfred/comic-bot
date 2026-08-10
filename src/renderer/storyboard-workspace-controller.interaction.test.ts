import type { Dispatch, SetStateAction } from "react";
import { beforeEach, expect, test, vi } from "vitest";

import type { StaticComicDesktopApi } from "../shared/desktop-api";
import type { EpisodeStoryboardSnapshot } from "../shared/storyboard-api";

const hookHarness = vi.hoisted(() => ({
  stateCursor: 0,
  refCursor: 0,
  states: [] as unknown[],
  refs: [] as Array<{ current: unknown }>,
}));

vi.mock("react", () => ({
  useState: <T,>(initialState: T | (() => T)) => {
    const index = hookHarness.stateCursor;
    hookHarness.stateCursor += 1;
    if (!(index in hookHarness.states)) {
      hookHarness.states[index] =
        typeof initialState === "function"
          ? (initialState as () => T)()
          : initialState;
    }
    const setState: Dispatch<SetStateAction<T>> = (next) => {
      const current = hookHarness.states[index] as T;
      hookHarness.states[index] =
        typeof next === "function"
          ? (next as (value: T) => T)(current)
          : next;
    };
    return [hookHarness.states[index] as T, setState] as const;
  },
  useRef: <T,>(initialValue: T) => {
    const index = hookHarness.refCursor;
    hookHarness.refCursor += 1;
    if (!(index in hookHarness.refs)) {
      hookHarness.refs[index] = { current: initialValue };
    }
    return hookHarness.refs[index] as { current: T };
  },
  useCallback: <T,>(callback: T) => callback,
  useEffect: () => undefined,
}));

import { useStoryboardWorkspace } from "./storyboard-workspace-controller";

const snapshot = {
  projectRevision: "a".repeat(64),
  episodeId: "episode_fixture",
  timelineRevision: 7,
  storyboardRevision: 3,
  promptManifestRevision: 2,
  status: "ready",
  approvalStatus: "approved",
  fps: 30,
  durationFrames: 90,
  primaryAspectRatio: "9:16",
  allowedSourceRatios: ["9:16", "3:4"],
  projectImageModel: "jimeng-4.6",
  problem: null,
  shots: [
    {
      id: "shot_first",
      startFrame: 0,
      endFrame: 90,
      narrationSegmentIds: ["narration_segment_first"],
      narrationExcerpt: "少年走进山口。",
      narrativeBeat: "踏入山道",
      visualDescription: "少年走向山口",
      scene: "山口",
      characters: ["少年"],
      action: "前行",
      expression: "警觉",
      composition: "远景",
      lighting: "冷色晨光",
      props: [],
      characterStateIds: ["character_state_young"],
      textIdentityIds: ["identity_mountain_pass"],
      sourceRatio: "3:4",
      imageModel: "jimeng-4.6",
      motion: {
        type: "slow_push_in",
        startCrop: { x: 0, y: 0, width: 1, height: 1 },
        endCrop: { x: 0.05, y: 0.05, width: 0.9, height: 0.9 },
        easing: "ease_in_out",
      },
      promptId: "prompt_first",
      prompt: "少年走向寒冷山口",
      negativePrompt: "现代建筑",
      promptStatus: "ready",
      userEdited: false,
      problem: null,
    },
  ],
} satisfies EpisodeStoryboardSnapshot;

beforeEach(() => {
  hookHarness.stateCursor = 0;
  hookHarness.refCursor = 0;
  hookHarness.states.length = 0;
  hookHarness.refs.length = 0;
  vi.unstubAllGlobals();
});

test("保存返回底层错误时保留草稿与保存语境", async () => {
  const boundary = {
    getEpisodeStoryboard: vi.fn().mockResolvedValue({ ok: true, value: snapshot }),
    saveEpisodeStoryboardShot: vi.fn().mockResolvedValue({
      ok: false,
      problem: { code: "prompt_manifest.save_failed", retryable: true },
    }),
  } as unknown as StaticComicDesktopApi;
  vi.stubGlobal("window", { staticComic: boundary });

  let controller = renderController();
  await controller.reload();
  controller = renderController();
  controller.changeDraft({ action: "奔跑" });
  controller = renderController();

  await controller.saveShot();
  controller = renderController();

  expect(controller.draftDirty).toBe(true);
  expect(controller.draft?.action).toBe("奔跑");
  expect(controller.problemCode).toBe("prompt_manifest.save_failed");
  expect(controller.problemContext).toBe("save");
});

test("保存前规范化单值分镜文本的首尾空白", async () => {
  const saveEpisodeStoryboardShot = vi.fn().mockResolvedValue({
    ok: true,
    value: snapshot,
  });
  const boundary = {
    getEpisodeStoryboard: vi.fn().mockResolvedValue({ ok: true, value: snapshot }),
    saveEpisodeStoryboardShot,
  } as unknown as StaticComicDesktopApi;
  vi.stubGlobal("window", { staticComic: boundary });

  let controller = renderController();
  await controller.reload();
  controller = renderController();
  controller.changeDraft({
    visualDescription: "  少年走向山口\n",
    prompt: "  少年走向寒冷山口  ",
    negativePrompt: "现代建筑\n",
  });
  controller = renderController();

  await controller.saveShot();

  const saved = saveEpisodeStoryboardShot.mock.calls[0]?.[0];
  expect(saved.patch).toMatchObject({
    visualDescription: "少年走向山口",
    prompt: "少年走向寒冷山口",
  });
  expect(saved.patch).not.toHaveProperty("negativePrompt");
});

test("单镜重试返回 Agent 错误时保留重试语境", async () => {
  const boundary = {
    getEpisodeStoryboard: vi.fn().mockResolvedValue({ ok: true, value: snapshot }),
    retryEpisodeStoryboardShot: vi.fn().mockResolvedValue({
      ok: false,
      problem: { code: "prompt_writer.semantic_invalid", retryable: true },
    }),
  } as unknown as StaticComicDesktopApi;
  vi.stubGlobal("window", { staticComic: boundary });

  let controller = renderController();
  await controller.reload();
  controller = renderController();

  await controller.retryShot("shot_first");
  controller = renderController();

  expect(controller.problemCode).toBe("prompt_writer.semantic_invalid");
  expect(controller.problemContext).toBe("retry");
});

test("未保存镜头草稿在控制器边界阻止整集生成", async () => {
  const generateEpisodeStoryboard = vi.fn().mockResolvedValue({
    ok: true,
    value: snapshot,
  });
  const boundary = {
    getEpisodeStoryboard: vi.fn().mockResolvedValue({ ok: true, value: snapshot }),
    generateEpisodeStoryboard,
  } as unknown as StaticComicDesktopApi;
  vi.stubGlobal("window", { staticComic: boundary });

  let controller = renderController();
  await controller.reload();
  controller = renderController();
  controller.changeDraft({ action: "奔跑" });
  controller = renderController();

  await controller.generate("automatic");

  expect(controller.draftDirty).toBe(true);
  expect(generateEpisodeStoryboard).not.toHaveBeenCalled();
});

test("人工确认不等待后台项目刷新即可返回成功", async () => {
  const waiting = {
    ...snapshot,
    storyboardRevision: 2,
    promptManifestRevision: null,
    status: "waiting_approval" as const,
    approvalStatus: "unapproved" as const,
  } satisfies EpisodeStoryboardSnapshot;
  const approved = {
    ...waiting,
    projectRevision: "b".repeat(64),
    storyboardRevision: 3,
    status: "compiling_prompts" as const,
    approvalStatus: "approved" as const,
  } satisfies EpisodeStoryboardSnapshot;
  const boundary = {
    getEpisodeStoryboard: vi.fn().mockResolvedValue({ ok: true, value: waiting }),
    approveEpisodeStoryboard: vi.fn().mockResolvedValue({
      ok: true,
      value: approved,
    }),
  } as unknown as StaticComicDesktopApi;
  vi.stubGlobal("window", { staticComic: boundary });

  let controller = renderController(() => new Promise<never>(() => {}));
  await controller.reload();
  controller = renderController(() => new Promise<never>(() => {}));

  const outcome = await Promise.race([
    controller.approve().then((approvedResult) => ({
      kind: "approved" as const,
      approved: approvedResult,
    })),
    new Promise<{ kind: "timeout" }>((resolve) =>
      setTimeout(() => resolve({ kind: "timeout" }), 20),
    ),
  ]);

  expect(outcome).toEqual({ kind: "approved", approved });
});

function renderController(
  onProjectStateChanged: () => void | Promise<void> = vi.fn(),
) {
  hookHarness.stateCursor = 0;
  hookHarness.refCursor = 0;
  return useStoryboardWorkspace({
    projectRevision: snapshot.projectRevision,
    selectedEpisodeId: snapshot.episodeId,
    timelineRevision: snapshot.timelineRevision,
    onProjectStateChanged,
  });
}
