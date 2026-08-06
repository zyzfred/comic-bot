import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";

import type { EpisodeStoryboardSnapshot } from "../shared/storyboard-api";
import {
  StoryboardShotInspector,
  StoryboardWorkspace,
} from "./storyboard-workspace";

const snapshot: EpisodeStoryboardSnapshot = {
  projectRevision: "a".repeat(64),
  episodeId: "episode_fixture",
  timelineRevision: 7,
  storyboardRevision: 3,
  promptManifestRevision: 2,
  status: "ready",
  approvalStatus: "approved",
  fps: 30,
  durationFrames: 150,
  primaryAspectRatio: "9:16",
  allowedSourceRatios: ["9:16", "3:4"],
  projectImageModel: "jimeng-4.6",
  problem: null,
  shots: [
    {
      id: "shot_cliff",
      startFrame: 30,
      endFrame: 150,
      narrationSegmentIds: ["narration_segment_cliff"],
      narrationExcerpt: "崖壁忽然出现在眼前。",
      narrativeBeat: "险境显露",
      visualDescription: "低机位仰视陡峭崖壁",
      scene: "碎骨崖",
      characters: ["少年"],
      action: "抬头",
      expression: "震惊",
      composition: "低机位",
      lighting: "暮色",
      props: ["岩壁"],
      characterStateIds: ["character_state_young"],
      textIdentityIds: ["identity_broken_bone_cliff"],
      sourceRatio: "3:4",
      imageModel: "jimeng-4.6",
      motion: {
        type: "pan_vertical",
        startCrop: { x: 0, y: 0, width: 1, height: 1 },
        endCrop: { x: 0, y: 0.1, width: 1, height: 0.9 },
        easing: "ease_in_out",
      },
      promptId: "prompt_cliff",
      prompt: "低机位仰视碎骨崖",
      negativePrompt: "",
      promptStatus: "ready",
      userEdited: false,
      problem: null,
    },
  ],
};

test("镜头列表呈现时间、旁白、节拍、提示词、运镜、画幅与角色状态", () => {
  const markup = renderToStaticMarkup(
    createElement(StoryboardWorkspace, {
      snapshot,
      episodeOptions: [{ id: "episode_fixture", label: "第 01 集" }],
      selectedEpisodeId: "episode_fixture",
      selectedShotId: "shot_cliff",
      draftDirty: false,
      loading: false,
      operation: null,
      problemCode: null,
      onSelectEpisode: vi.fn(),
      onSelectShot: vi.fn(),
      onGenerate: vi.fn(),
      onReload: vi.fn(),
      onRetryShot: vi.fn(),
      onApprove: vi.fn(),
    }),
  );

  expect(markup).toContain('aria-label="分镜列表"');
  expect(markup).toContain("目标约 3 镜 · 当前 1 镜 · 平均 5.0 秒/镜");
  expect(markup).not.toContain('aria-label="分镜网格"');
  expect(markup).not.toContain('aria-label="分镜时间线"');
  expect(markup).toContain("00:01.000 — 00:05.000");
  expect(markup).toContain("崖壁忽然出现在眼前。");
  expect(markup).toContain("险境显露");
  expect(markup).toContain("提示词已就绪");
  expect(markup).toContain("纵向平移");
  expect(markup).toContain("3:4");
  expect(markup).toContain("1 个角色状态");
  expect(markup).not.toContain("character_state_young");
  expect(markup).not.toContain("identity_broken_bone_cliff");
});

test("旧分镜保留历史内容并明确引导更新五秒节奏", () => {
  const needsUpdateSnapshot: EpisodeStoryboardSnapshot = {
    ...snapshot,
    status: "needs_update",
    problem: {
      code: "storyboard.cadence_update_required",
      messageKey: "storyboard.cadence_update_required",
      retryable: true,
    },
  };
  const markup = renderToStaticMarkup(
    createElement(StoryboardWorkspace, {
      snapshot: needsUpdateSnapshot,
      episodeOptions: [{ id: "episode_fixture", label: "第 01 集" }],
      selectedEpisodeId: "episode_fixture",
      selectedShotId: "shot_cliff",
      draftDirty: false,
      loading: false,
      operation: null,
      problemCode: "storyboard.cadence_update_required",
      onSelectEpisode: vi.fn(),
      onSelectShot: vi.fn(),
      onGenerate: vi.fn(),
      onReload: vi.fn(),
      onRetryShot: vi.fn(),
      onApprove: vi.fn(),
    }),
  );
  const inspectorMarkup = renderToStaticMarkup(
    createElement(StoryboardShotInspector, {
      snapshot: needsUpdateSnapshot,
      selectedShotId: "shot_cliff",
      draft: null,
      draftDirty: false,
      operation: null,
      problemCode: "storyboard.cadence_update_required",
      onChangeDraft: vi.fn(),
      onSave: vi.fn(),
      onRetry: vi.fn(),
    }),
  );

  expect(markup).toContain("分镜节奏需要更新");
  expect(markup).toContain("历史候选图与已提交任务仍保留");
  expect(markup).toContain(">生成分镜<");
  expect(markup).toContain("崖壁忽然出现在眼前。");
  expect(markup).not.toContain("分镜数量过多");
  expect(markup).not.toContain("storyboard.cadence_update_required");
  expect(inspectorMarkup).toMatch(
    /<textarea name="visual-description"[^>]*disabled=""/u,
  );
  expect(inspectorMarkup).toMatch(
    /<button[^>]*disabled=""[^>]*>保存修改<\/button>/u,
  );
  expect(inspectorMarkup).toMatch(
    /<button[^>]*disabled=""[^>]*>重新生成本镜<\/button>/u,
  );
});

test("分镜读取失败只显示可恢复的中文问题与一个动作", () => {
  const markup = renderToStaticMarkup(
    createElement(StoryboardWorkspace, {
      snapshot: null,
      episodeOptions: [{ id: "episode_fixture", label: "第 01 集" }],
      selectedEpisodeId: "episode_fixture",
      selectedShotId: null,
      draftDirty: false,
      loading: false,
      operation: null,
      problemCode: "storyboard.workspace_failed",
      onSelectEpisode: vi.fn(),
      onSelectShot: vi.fn(),
      onGenerate: vi.fn(),
      onReload: vi.fn(),
      onRetryShot: vi.fn(),
      onApprove: vi.fn(),
    }),
  );

  expect(markup).toContain("无法读取分镜");
  expect(markup).toContain("请重新载入。若问题仍然存在，请重新打开项目。");
  expect(markup).toContain(">重新载入<");
  expect(markup).not.toContain("storyboard.workspace_failed");
});

test("不可用的分镜或提示词生产 Agent 只引导打开 Agent 设置", () => {
  const markup = renderToStaticMarkup(
    createElement(StoryboardWorkspace, {
      snapshot,
      episodeOptions: [{ id: "episode_fixture", label: "第 01 集" }],
      selectedEpisodeId: "episode_fixture",
      selectedShotId: "shot_cliff",
      draftDirty: false,
      loading: false,
      operation: null,
      problemCode: "agent.cli_production_unavailable",
      onSelectEpisode: vi.fn(),
      onSelectShot: vi.fn(),
      onGenerate: vi.fn(),
      onReload: vi.fn(),
      onOpenSettings: vi.fn(),
      onRetryShot: vi.fn(),
      onApprove: vi.fn(),
    }),
  );

  expect(markup).toContain("无法用于生产任务");
  expect(markup).toContain(
    "当前命令行程序不可用于生产任务。请选择已通过生产检查的 Codex；Kimi 与自定义 CLI 仍可用于 Agent 控制台。",
  );
  expect(markup).toContain(">打开 Agent 设置<");
  expect(markup).not.toContain(">再试一次<");
  expect(markup).toMatch(/<button[^>]*disabled[^>]*>生成分镜<\/button>/u);
  expect(markup).not.toContain("agent.cli_production_unavailable");
});

test("Codex 认证失效时明确引导重新登录", () => {
  const markup = renderToStaticMarkup(
    createElement(StoryboardWorkspace, {
      snapshot,
      episodeOptions: [{ id: "episode_fixture", label: "第 01 集" }],
      selectedEpisodeId: "episode_fixture",
      selectedShotId: "shot_cliff",
      draftDirty: false,
      loading: false,
      operation: null,
      problemCode: "agent.batch_authentication_required",
      onSelectEpisode: vi.fn(),
      onSelectShot: vi.fn(),
      onGenerate: vi.fn(),
      onReload: vi.fn(),
      onRetryShot: vi.fn(),
      onApprove: vi.fn(),
    }),
  );

  expect(markup).toContain("Agent 需要登录");
  expect(markup).toContain("请先在终端完成 Agent 登录，然后回到这里再试一次。");
  expect(markup).toContain("再试一次");
  expect(markup).not.toContain("agent.batch_authentication_required");
});

test.each([
  "storyboard_director.schema_invalid",
  "storyboard_director.semantic_invalid",
])("Agent 连续返回无效分镜 %s 时保留成功窗口并引导续跑", (problemCode) => {
  const markup = renderToStaticMarkup(
    createElement(StoryboardWorkspace, {
      snapshot,
      episodeOptions: [{ id: "episode_fixture", label: "第 01 集" }],
      selectedEpisodeId: "episode_fixture",
      selectedShotId: "shot_cliff",
      draftDirty: false,
      loading: false,
      operation: null,
      problemCode,
      onSelectEpisode: vi.fn(),
      onSelectShot: vi.fn(),
      onGenerate: vi.fn(),
      onReload: vi.fn(),
      onRetryShot: vi.fn(),
      onApprove: vi.fn(),
    }),
  );

  expect(markup).toContain("分镜结果无法使用");
  expect(markup).toContain("已完成的分镜窗口仍保留");
  expect(markup).toContain(">再试一次<");
  expect(markup).not.toContain("现有内容未更改");
  expect(markup).not.toContain(problemCode);
});

test.each([
  "storyboard_director.resource_limit",
  "storyboard.resource_limit",
  "prompt_writer.resource_limit",
  "prompt_manifest.resource_limit",
])("分镜资源上限 %s 不提供无效重试", (problemCode) => {
  const markup = renderToStaticMarkup(
    createElement(StoryboardWorkspace, {
      snapshot,
      episodeOptions: [{ id: "episode_fixture", label: "第 01 集" }],
      selectedEpisodeId: "episode_fixture",
      selectedShotId: "shot_cliff",
      draftDirty: false,
      loading: false,
      operation: null,
      problemCode,
      onSelectEpisode: vi.fn(),
      onSelectShot: vi.fn(),
      onGenerate: vi.fn(),
      onReload: vi.fn(),
      onRetryShot: vi.fn(),
      onApprove: vi.fn(),
    }),
  );

  expect(markup).toContain("分镜数量过多");
  expect(markup).toContain("请缩短当前分集或拆分内容后再试一次。");
  expect(markup).not.toContain(">再试一次<");
  expect(markup).not.toContain(problemCode);
});
