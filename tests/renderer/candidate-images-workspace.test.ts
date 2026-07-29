import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";

import type { EpisodeCandidateImagesSnapshot } from "../../src/shared/candidate-image-api";
import {
  CandidateImagesInspector,
  CandidateImagesWorkspace,
} from "../../src/renderer/candidate-images-workspace";

const waitingSnapshot = {
  projectRevision: "a".repeat(64),
  episodeId: "episode_fixture",
  promptManifestRevision: 3,
  candidateManifestRevision: null,
  status: "waiting_for_user",
  requestedCandidates: 4,
  totalShotCount: 1,
  completedShotCount: 0,
  shots: [
    {
      shotId: "shot_first",
      prompt: "低机位仰视暮色中的峭峭崖壁",
      negativePrompt: "现代服饰",
      model: "jimeng-4.6",
      sourceRatio: "9:16",
      generationInputSha256: "b".repeat(64),
      status: "waiting_for_user",
      attempts: 1,
      candidates: [],
      failedOrdinals: [],
      problem: null,
    },
  ],
  interaction: {
    id: "interaction_login",
    shotId: "shot_first",
    kind: "login_required",
  },
} satisfies EpisodeCandidateImagesSnapshot;

test("人工验证接管是工作台唯一高优先级提示，并分离打开 Chrome 与继续生图", () => {
  const onOpenBrowser = vi.fn();
  const markup = renderToStaticMarkup(
    createElement(CandidateImagesWorkspace, {
      snapshot: waitingSnapshot,
      episodeOptions: [{ id: "episode_fixture", label: "第 01 集" }],
      selectedEpisodeId: "episode_fixture",
      loading: false,
      operation: null,
      problemCode: null,
      problemContext: null,
      onSelectEpisode: vi.fn(),
      onGenerate: vi.fn(),
      onOpenBrowser,
      onContinue: vi.fn(),
      onReload: vi.fn(),
      onReopenProject: vi.fn(),
      onRetryShot: vi.fn(),
    }),
  );

  expect(markup).toContain('data-priority="takeover"');
  expect(markup).toContain('role="alert"');
  expect(markup).toContain("需要你完成验证");
  expect(markup).toContain(
    "请在 Chrome 中完成登录或验证。完成后回到这里继续。",
  );
  expect(markup).toContain(">我已完成<");
  expect(markup).toContain(">打开 Chrome<");
  expect(markup).not.toContain("页面结构可能已变化");
  expect(markup).not.toContain(">开始生图<");
});

test("常规生图工具栏允许无状态打开专用 Chrome", () => {
  const markup = renderToStaticMarkup(
    createElement(CandidateImagesWorkspace, {
      snapshot: {
        ...waitingSnapshot,
        status: "not_started",
        interaction: null,
      },
      episodeOptions: [{ id: "episode_fixture", label: "第 01 集" }],
      selectedEpisodeId: "episode_fixture",
      loading: false,
      operation: null,
      problemCode: null,
      problemContext: null,
      onSelectEpisode: vi.fn(),
      onGenerate: vi.fn(),
      onOpenBrowser: vi.fn(),
      onContinue: vi.fn(),
      onReload: vi.fn(),
      onReopenProject: vi.fn(),
      onRetryShot: vi.fn(),
    }),
  );

  expect(markup).toContain(">打开 Chrome<");
  expect(markup).toContain(">开始生图<");
});

test("提交确认中断后明确进入人工核对且不会暗示自动重投", () => {
  const markup = renderToStaticMarkup(
    createElement(CandidateImagesWorkspace, {
      snapshot: {
        ...waitingSnapshot,
        interaction: {
          id: "interaction_recovery",
          shotId: "shot_first",
          kind: "recovery_required",
        },
      },
      episodeOptions: [{ id: "episode_fixture", label: "第 01 集" }],
      selectedEpisodeId: "episode_fixture",
      loading: false,
      operation: null,
      problemCode: null,
      problemContext: null,
      onSelectEpisode: vi.fn(),
      onGenerate: vi.fn(),
      onOpenBrowser: vi.fn(),
      onContinue: vi.fn(),
      onReload: vi.fn(),
      onReopenProject: vi.fn(),
      onRetryShot: vi.fn(),
    }),
  );

  expect(markup).toContain("需要检查即梦任务");
  expect(markup).toContain("工作台不会自动重复提交");
  expect(markup).toContain(">重新检查<");
  expect(markup).toContain(">打开 Chrome<");
  expect(markup).not.toContain(">我已完成<");
});

test("胶片接触表在无图片 URL 时密集呈现候选序号、尺寸、短哈希与单 Shot 重试", () => {
  const snapshot = {
    ...waitingSnapshot,
    candidateManifestRevision: 1,
    status: "partial" as const,
    totalShotCount: 2,
    completedShotCount: 1,
    shots: [
      {
        ...waitingSnapshot.shots[0]!,
        status: "partial" as const,
        candidates: [
          {
            id: "candidate_first_01",
            ordinal: 1 as const,
            sha256: "c".repeat(64),
            mediaType: "image/png" as const,
            bytes: 524_288,
            width: 1_024,
            height: 1_536,
          },
        ],
        failedOrdinals: [2, 3, 4] as const,
      },
      {
        ...waitingSnapshot.shots[0]!,
        shotId: "shot_failed",
        prompt: "中景跟随少年穿过山口",
        generationInputSha256: "d".repeat(64),
        status: "failed" as const,
        candidates: [],
        failedOrdinals: [],
        problem: { code: "images.generation_failed", retryable: true },
      },
    ],
    interaction: null,
  } satisfies EpisodeCandidateImagesSnapshot;

  const markup = renderToStaticMarkup(
    createElement(CandidateImagesWorkspace, {
      snapshot,
      episodeOptions: [{ id: "episode_fixture", label: "第 01 集" }],
      selectedEpisodeId: "episode_fixture",
      loading: false,
      operation: null,
      problemCode: null,
      problemContext: null,
      onSelectEpisode: vi.fn(),
      onGenerate: vi.fn(),
      onOpenBrowser: vi.fn(),
      onContinue: vi.fn(),
      onReload: vi.fn(),
      onReopenProject: vi.fn(),
      onRetryShot: vi.fn(),
    }),
  );

  expect(markup).toContain('aria-label="镜头与候选图"');
  expect(markup).toContain('data-shot-status="partial"');
  expect(markup).toContain("镜头 01");
  expect(markup).toContain("1 张候选图");
  expect(markup).toContain(">01<");
  expect(markup).toContain("1024 × 1536");
  expect(markup).toContain("cccccccccc");
  expect(markup).toContain(">重试本镜头<");
  expect(markup).not.toContain("candidate_first_01");
});

test("不可重试的失败镜头显示具体中文恢复指引且不消耗重试次数", () => {
  const snapshot = {
    ...waitingSnapshot,
    status: "failed" as const,
    shots: [
      {
        ...waitingSnapshot.shots[0]!,
        status: "failed" as const,
        candidates: [],
        failedOrdinals: [],
        problem: { code: "images.page_changed", retryable: false },
      },
    ],
    interaction: null,
  } satisfies EpisodeCandidateImagesSnapshot;
  const markup = renderToStaticMarkup(
    createElement(CandidateImagesWorkspace, {
      snapshot,
      episodeOptions: [{ id: "episode_fixture", label: "第 01 集" }],
      selectedEpisodeId: "episode_fixture",
      loading: false,
      operation: null,
      problemCode: null,
      problemContext: null,
      onSelectEpisode: vi.fn(),
      onGenerate: vi.fn(),
      onOpenBrowser: vi.fn(),
      onContinue: vi.fn(),
      onReload: vi.fn(),
      onReopenProject: vi.fn(),
      onRetryShot: vi.fn(),
    }),
  );

  expect(markup).toContain("即梦页面需要检查");
  expect(markup).toContain(
    "页面结构可能已变化。请打开 Chrome 检查当前任务。",
  );
  expect(markup).not.toContain("重试本镜头");
  expect(markup).not.toContain("images.page_changed");
});

test("加载、空状态与读取失败只暴露可行动的中文文案", () => {
  const renderState = (
    input: Pick<
      Parameters<typeof CandidateImagesWorkspace>[0],
      "loading" | "problemCode" | "problemContext" | "snapshot"
    >,
  ) =>
    renderToStaticMarkup(
      createElement(CandidateImagesWorkspace, {
        episodeOptions: [{ id: "episode_fixture", label: "第 01 集" }],
        selectedEpisodeId: "episode_fixture",
        operation: null,
        onSelectEpisode: vi.fn(),
        onGenerate: vi.fn(),
        onOpenBrowser: vi.fn(),
        onContinue: vi.fn(),
        onReload: vi.fn(),
        onReopenProject: vi.fn(),
        onRetryShot: vi.fn(),
        ...input,
      }),
    );

  const loading = renderState({
    snapshot: null,
    loading: true,
    problemCode: null,
    problemContext: null,
  });
  expect(loading).toContain("正在读取生图进度…");

  const empty = renderState({
    snapshot: {
      ...waitingSnapshot,
      promptManifestRevision: null,
      status: "not_started",
      totalShotCount: 0,
      shots: [],
      interaction: null,
    },
    loading: false,
    problemCode: null,
    problemContext: null,
  });
  expect(empty).toContain("还没有候选图");
  expect(empty).toContain("先确认分镜与提示词，再开始生图。");

  const failed = renderState({
    snapshot: null,
    loading: false,
    problemCode: "images.workspace_failed",
    problemContext: "load",
  });
  expect(failed).toContain("无法读取生图进度");
  expect(failed).toContain(">重新载入<");
  expect(failed).not.toContain("images.workspace_failed");

  const browserFailed = renderState({
    snapshot: {
      ...waitingSnapshot,
      status: "not_started",
      interaction: null,
    },
    loading: false,
    problemCode: "images.browser_open_failed",
    problemContext: "open_browser",
  });
  expect(browserFailed).toContain("无法打开 Chrome");
  expect(browserFailed).toContain("请确认 Chrome 可以正常启动，然后再试一次。");
  expect(browserFailed).not.toContain("部分镜头未能生成");
});

test("生图阶段的默认检查器直接定位当前阻断 Shot 而不引入候选选择", () => {
  const markup = renderToStaticMarkup(
    createElement(CandidateImagesInspector, { snapshot: waitingSnapshot }),
  );

  expect(markup).toContain("已完成 0 / 1 个镜头");
  expect(markup).toContain("镜头 01");
  expect(markup).toContain("低机位仰视暮色中的峭峭崖壁");
  expect(markup).toContain("jimeng-4.6");
  expect(markup).toContain("9:16");
  expect(markup).toContain("0 张候选图");
  expect(markup).not.toContain("shot_first");
});
