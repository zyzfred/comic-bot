import { expect, test, vi } from "vitest";

import type { EpisodeStoryboardSnapshot } from "../shared/storyboard-api";
import {
  approveStoryboard,
  runStoryboardGeneration,
  retryStoryboardShot,
  saveStoryboardShot,
  updateStoryboardProjectImageModel,
} from "./storyboard-workspace-controller";

const generatedSnapshot = {
  projectRevision: "b".repeat(64),
  episodeId: "episode_fixture",
  timelineRevision: 7,
  storyboardRevision: 1,
  promptManifestRevision: null,
  status: "waiting_approval",
  approvalStatus: "unapproved",
  fps: 30,
  durationFrames: 9_000,
  primaryAspectRatio: "9:16",
  allowedSourceRatios: ["9:16", "3:4"],
  projectImageModel: "jimeng-4.6",
  shots: [],
  problem: null,
} satisfies EpisodeStoryboardSnapshot;

test("生成分镜绑定当前 Project 与 Timeline 修订并进入人工确认", async () => {
  const generateEpisodeStoryboard = vi.fn().mockResolvedValue({
    ok: true,
    value: generatedSnapshot,
  });

  await expect(
    runStoryboardGeneration(
      { generateEpisodeStoryboard },
      {
        episodeId: "episode_fixture",
        projectRevision: "a".repeat(64),
        timelineRevision: 7,
        approvalMode: "manual",
      },
    ),
  ).resolves.toEqual({ ok: true, value: generatedSnapshot });
  expect(generateEpisodeStoryboard).toHaveBeenCalledWith({
    episodeId: "episode_fixture",
    expectedProjectRevision: "a".repeat(64),
    expectedTimelineRevision: 7,
    approvalMode: "manual",
  });

  await runStoryboardGeneration(
    { generateEpisodeStoryboard },
    {
      episodeId: "episode_fixture",
      projectRevision: "a".repeat(64),
      timelineRevision: 7,
      approvalMode: "automatic",
    },
  );
  expect(generateEpisodeStoryboard).toHaveBeenLastCalledWith({
    episodeId: "episode_fixture",
    expectedProjectRevision: "a".repeat(64),
    expectedTimelineRevision: 7,
    approvalMode: "automatic",
  });
});

test("更新项目默认即梦模型绑定当前 Episode 与 Project 修订", async () => {
  const updatedSnapshot = {
    ...generatedSnapshot,
    projectRevision: "c".repeat(64),
    projectImageModel: "jimeng-4.1" as const,
  } satisfies EpisodeStoryboardSnapshot;
  const updateProjectImageModel = vi.fn().mockResolvedValue({
    ok: true,
    value: updatedSnapshot,
  });

  await expect(
    updateStoryboardProjectImageModel(
      { updateProjectImageModel },
      generatedSnapshot,
      "jimeng-4.1",
    ),
  ).resolves.toEqual({ ok: true, value: updatedSnapshot });
  expect(updateProjectImageModel).toHaveBeenCalledWith({
    episodeId: "episode_fixture",
    expectedProjectRevision: "b".repeat(64),
    model: "jimeng-4.1",
  });
});

test("保存镜头绑定当前 Storyboard 修订并原子提交编辑", async () => {
  const savedSnapshot = {
    ...generatedSnapshot,
    projectRevision: "c".repeat(64),
    storyboardRevision: 2,
  } satisfies EpisodeStoryboardSnapshot;
  const saveEpisodeStoryboardShot = vi.fn().mockResolvedValue({
    ok: true,
    value: savedSnapshot,
  });
  const patch = {
    visualDescription: "低机位仰视被暮色笼罩的崖壁",
    sourceRatio: "3:4" as const,
    imageModelOverride: "jimeng-4.5" as const,
    prompt: "低机位仰视陡峭崖壁，暮色压迫",
    motion: {
      type: "pan_vertical" as const,
      startCrop: { x: 0, y: 0, width: 1, height: 1 },
      endCrop: { x: 0, y: 0.1, width: 1, height: 0.9 },
      easing: "ease_in_out" as const,
    },
  };

  await expect(
    saveStoryboardShot(
      { saveEpisodeStoryboardShot },
      { ...generatedSnapshot, storyboardRevision: 1 },
      "shot_second",
      patch,
    ),
  ).resolves.toEqual({ ok: true, value: savedSnapshot });
  expect(saveEpisodeStoryboardShot).toHaveBeenCalledWith({
    episodeId: "episode_fixture",
    shotId: "shot_second",
    expectedProjectRevision: "b".repeat(64),
    expectedStoryboardRevision: 1,
    patch,
  });
});

test("重试只提交当前选中的镜头", async () => {
  const retryEpisodeStoryboardShot = vi.fn().mockResolvedValue({
    ok: true,
    value: generatedSnapshot,
  });

  await expect(
    retryStoryboardShot(
      { retryEpisodeStoryboardShot },
      generatedSnapshot,
      "shot_second",
    ),
  ).resolves.toEqual({ ok: true, value: generatedSnapshot });
  expect(retryEpisodeStoryboardShot).toHaveBeenCalledWith({
    episodeId: "episode_fixture",
    shotId: "shot_second",
    expectedProjectRevision: "b".repeat(64),
    expectedStoryboardRevision: 1,
  });
});

test("人工确认绑定当前 Episode 的 Storyboard 修订", async () => {
  const approved = {
    ...generatedSnapshot,
    projectRevision: "c".repeat(64),
    status: "compiling_prompts" as const,
    approvalStatus: "approved" as const,
  } satisfies EpisodeStoryboardSnapshot;
  const approveEpisodeStoryboard = vi.fn().mockResolvedValue({
    ok: true,
    value: approved,
  });

  await expect(
    approveStoryboard({ approveEpisodeStoryboard }, generatedSnapshot),
  ).resolves.toEqual({ ok: true, value: approved });
  expect(approveEpisodeStoryboard).toHaveBeenCalledWith({
    episodeId: "episode_fixture",
    expectedProjectRevision: "b".repeat(64),
    expectedStoryboardRevision: 1,
  });
});
