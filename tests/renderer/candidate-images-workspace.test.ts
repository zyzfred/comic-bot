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
  projectImageModel: "jimeng-4.6",
  episodeId: "episode_fixture",
  promptManifestRevision: 3,
  candidateManifestRevision: null,
  selectionManifestRevision: null,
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
      selection: null,
      problem: null,
    },
  ],
  interaction: {
    id: "interaction_login",
    shotId: "shot_first",
    kind: "login_required",
  },
} satisfies EpisodeCandidateImagesSnapshot;

test("生图运行时显示停止按钮，停止请求进行中显示单一状态", () => {
  const runningSnapshot = {
    ...waitingSnapshot,
    status: "running" as const,
    interaction: null,
    shots: [
      {
        ...waitingSnapshot.shots[0]!,
        status: "running" as const,
      },
    ],
  } satisfies EpisodeCandidateImagesSnapshot;
  const baseProps = {
    snapshot: runningSnapshot,
    episodeOptions: [{ id: "episode_fixture", label: "第 01 集" }],
    selectedEpisodeId: "episode_fixture",
    loading: false,
    operation: { kind: "generate" as const },
    problemCode: null,
    problemContext: null,
    onSelectEpisode: vi.fn(),
    onChangeProjectImageModel: vi.fn(),
    onCompilePrompts: vi.fn(),
    onOpenAgentSettings: vi.fn(),
    onGenerate: vi.fn(),
    onStop: vi.fn(),
    onOpenBrowser: vi.fn(),
    onContinue: vi.fn(),
    onReload: vi.fn(),
    onReopenProject: vi.fn(),
    onRetryFailures: vi.fn(),
    onRetryShot: vi.fn(),
    onSelectCandidate: vi.fn(),
  };

  const ready = renderToStaticMarkup(
    createElement(CandidateImagesWorkspace, {
      ...baseProps,
      stopping: false,
    } as never),
  );
  const stopping = renderToStaticMarkup(
    createElement(CandidateImagesWorkspace, {
      ...baseProps,
      stopping: true,
    } as never),
  );
  const regenerating = renderToStaticMarkup(
    createElement(CandidateImagesWorkspace, {
      ...baseProps,
      operation: { kind: "regenerate", shotId: "shot_first" },
      stopping: false,
    } as never),
  );

  expect(ready).toContain(">停止生图<");
  expect(regenerating).toContain(">停止生图<");
  expect(stopping).toContain(">正在停止…<");
  expect(stopping.match(/正在停止…/gu)).toHaveLength(1);
});

test("已有有效进度且失败项仍在重试时不显示阻断式读取错误", () => {
  const runningSnapshot = {
    ...waitingSnapshot,
    candidateManifestRevision: 7,
    status: "running" as const,
    totalShotCount: 62,
    completedShotCount: 19,
    interaction: null,
    shots: [
      {
        ...waitingSnapshot.shots[0]!,
        status: "running" as const,
      },
    ],
  } satisfies EpisodeCandidateImagesSnapshot;
  const markup = renderToStaticMarkup(
    createElement(CandidateImagesWorkspace, {
      snapshot: runningSnapshot,
      episodeOptions: [{ id: "episode_fixture", label: "第 01 集" }],
      selectedEpisodeId: "episode_fixture",
      loading: false,
      operation: { kind: "retry_failures" },
      problemCode: "images.workspace_failed",
      problemContext: "load",
      onSelectEpisode: vi.fn(),
      onChangeProjectImageModel: vi.fn(),
      onCompilePrompts: vi.fn(),
      onOpenAgentSettings: vi.fn(),
      onGenerate: vi.fn(),
      onStop: vi.fn(),
      onOpenBrowser: vi.fn(),
      onContinue: vi.fn(),
      onReload: vi.fn(),
      onReopenProject: vi.fn(),
      onRetryFailures: vi.fn(),
      onRetryShot: vi.fn(),
      onSelectCandidate: vi.fn(),
    }),
  );

  expect(markup).toContain("已完成 19 / 62 个镜头");
  expect(markup).toContain(">停止生图<");
  expect(markup).toContain("正在重试失败镜头…");
  expect(markup).not.toContain("无法读取生图进度");
  expect(markup).not.toContain(">重新载入<");
});

test("生图停止后重新启用即梦模型选择", () => {
  const stoppedSnapshot = {
    ...waitingSnapshot,
    candidateManifestRevision: 4,
    status: "failed" as const,
    interaction: null,
    shots: [
      {
        ...waitingSnapshot.shots[0]!,
        status: "failed" as const,
        problem: { code: "images.recovery_available", retryable: true },
      },
    ],
  } satisfies EpisodeCandidateImagesSnapshot;
  const markup = renderToStaticMarkup(
    createElement(CandidateImagesWorkspace, {
      snapshot: stoppedSnapshot,
      episodeOptions: [{ id: "episode_fixture", label: "第 01 集" }],
      selectedEpisodeId: "episode_fixture",
      loading: false,
      operation: null,
      problemCode: null,
      problemContext: null,
      onSelectEpisode: vi.fn(),
      onChangeProjectImageModel: vi.fn(),
      onCompilePrompts: vi.fn(),
      onOpenAgentSettings: vi.fn(),
      onGenerate: vi.fn(),
      onOpenBrowser: vi.fn(),
      onContinue: vi.fn(),
      onReload: vi.fn(),
      onReopenProject: vi.fn(),
      onRetryFailures: vi.fn(),
      onRetryShot: vi.fn(),
      onSelectCandidate: vi.fn(),
    }),
  );
  const modelSelect = markup.match(
    /<select name="candidate-image-model"[^>]*>/u,
  )?.[0];

  expect(modelSelect).toBeDefined();
  expect(modelSelect).not.toContain("disabled");
  expect(markup).toContain(
    '<option value="jimeng-5.0-lite">即梦 5.0 Lite</option>',
  );
});

test("即梦登录接管明确要求在专用 Chrome 登录且不会混入安全验证", () => {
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
      onChangeProjectImageModel: vi.fn(),
      onCompilePrompts: vi.fn(),
      onOpenAgentSettings: vi.fn(),
      onGenerate: vi.fn(),
      onOpenBrowser,
      onContinue: vi.fn(),
      onReload: vi.fn(),
      onReopenProject: vi.fn(),
      onRetryFailures: vi.fn(),
      onRetryShot: vi.fn(),
      onSelectCandidate: vi.fn(),
    }),
  );

  expect(markup).toContain('data-priority="takeover"');
  expect(markup).toContain('role="alert"');
  expect(markup).toContain("在 Chrome 中登录即梦");
  expect(markup).toContain(
    "请在专用 Chrome 窗口中登录。登录状态只保存在浏览器中。",
  );
  expect(markup).toContain(">我已登录<");
  expect(markup).toContain(">打开 Chrome<");
  expect(markup).toContain("等待人工操作");
  expect(markup).not.toContain("安全验证");
  expect(markup).not.toContain("等待验证");
  expect(markup).not.toContain(">我已完成验证<");
  expect(markup).not.toContain("页面结构可能已变化");
  expect(markup).not.toContain(">开始生图<");
});

test("即梦安全验证接管只呈现验证动作且不会误导用户重新登录", () => {
  const markup = renderToStaticMarkup(
    createElement(CandidateImagesWorkspace, {
      snapshot: {
        ...waitingSnapshot,
        interaction: {
          id: "interaction_verification",
          shotId: "shot_first",
          kind: "verification_required",
        },
      },
      episodeOptions: [{ id: "episode_fixture", label: "第 01 集" }],
      selectedEpisodeId: "episode_fixture",
      loading: false,
      operation: null,
      problemCode: null,
      problemContext: null,
      onSelectEpisode: vi.fn(),
      onChangeProjectImageModel: vi.fn(),
      onCompilePrompts: vi.fn(),
      onOpenAgentSettings: vi.fn(),
      onGenerate: vi.fn(),
      onOpenBrowser: vi.fn(),
      onContinue: vi.fn(),
      onReload: vi.fn(),
      onReopenProject: vi.fn(),
      onRetryFailures: vi.fn(),
      onRetryShot: vi.fn(),
      onSelectCandidate: vi.fn(),
    }),
  );

  expect(markup).toContain("需要完成安全验证");
  expect(markup).toContain(
    "请在 Chrome 中完成即梦的安全验证。完成后回到这里继续。",
  );
  expect(markup).toContain(">我已完成验证<");
  expect(markup).toContain(">打开 Chrome<");
  expect(markup).toContain("等待人工操作");
  expect(markup).not.toContain("在 Chrome 中登录即梦");
  expect(markup).not.toContain("等待验证");
  expect(markup).not.toContain(">我已登录<");
  expect(markup).not.toContain(">重新检查<");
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
      onChangeProjectImageModel: vi.fn(),
      onCompilePrompts: vi.fn(),
      onOpenAgentSettings: vi.fn(),
      onGenerate: vi.fn(),
      onOpenBrowser: vi.fn(),
      onContinue: vi.fn(),
      onReload: vi.fn(),
      onReopenProject: vi.fn(),
      onRetryFailures: vi.fn(),
      onRetryShot: vi.fn(),
      onSelectCandidate: vi.fn(),
    }),
  );

  expect(markup).toContain(">打开 Chrome<");
  expect(markup).toContain(">开始生图<");
});

test("候选图阶段在提交前呈现即梦模型选择", () => {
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
      onChangeProjectImageModel: vi.fn(),
      onCompilePrompts: vi.fn(),
      onOpenAgentSettings: vi.fn(),
      onGenerate: vi.fn(),
      onOpenBrowser: vi.fn(),
      onContinue: vi.fn(),
      onReload: vi.fn(),
      onReopenProject: vi.fn(),
      onRetryFailures: vi.fn(),
      onRetryShot: vi.fn(),
      onSelectCandidate: vi.fn(),
    }),
  );

  expect(markup).toContain('name="candidate-image-model"');
  expect(markup).toContain("即梦模型");
  expect(markup).toContain(
    '<option value="jimeng-5.0-lite">即梦 5.0 Lite</option>',
  );
});

test("候选画廊工具栏只在存在可重试的失败镜头时启用批量重试", () => {
  const failedSnapshot = {
    ...waitingSnapshot,
    status: "failed" as const,
    interaction: null,
    shots: [
      {
        ...waitingSnapshot.shots[0]!,
        status: "failed" as const,
        problem: { code: "images.generation_failed", retryable: true },
      },
    ],
  } satisfies EpisodeCandidateImagesSnapshot;
  const props = {
    snapshot: failedSnapshot,
    episodeOptions: [{ id: "episode_fixture", label: "第 01 集" }],
    selectedEpisodeId: "episode_fixture",
    loading: false,
    operation: null,
    problemCode: null,
    problemContext: null,
    onSelectEpisode: vi.fn(),
    onChangeProjectImageModel: vi.fn(),
    onCompilePrompts: vi.fn(),
    onOpenAgentSettings: vi.fn(),
    onGenerate: vi.fn(),
    onOpenBrowser: vi.fn(),
    onContinue: vi.fn(),
    onReload: vi.fn(),
    onReopenProject: vi.fn(),
    onRetryFailures: vi.fn(),
    onRetryShot: vi.fn(),
    onSelectCandidate: vi.fn(),
  };

  const enabled = renderToStaticMarkup(
    createElement(CandidateImagesWorkspace, props),
  );
  const disabled = renderToStaticMarkup(
    createElement(CandidateImagesWorkspace, {
      ...props,
      snapshot: {
        ...failedSnapshot,
        shots: [
          {
            ...failedSnapshot.shots[0]!,
            problem: { code: "images.page_changed", retryable: false },
          },
        ],
      },
    }),
  );
  const retrying = renderToStaticMarkup(
    createElement(CandidateImagesWorkspace, {
      ...props,
      operation: { kind: "retry_failures" },
    }),
  );
  const waitingForVerification = renderToStaticMarkup(
    createElement(CandidateImagesWorkspace, {
      ...props,
      snapshot: {
        ...failedSnapshot,
        status: "waiting_for_user",
        totalShotCount: 2,
        shots: [
          {
            ...failedSnapshot.shots[0]!,
            status: "waiting_for_user",
            problem: null,
          },
          {
            ...failedSnapshot.shots[0]!,
            shotId: "shot_second",
          },
        ],
        interaction: {
          id: "interaction_login",
          shotId: "shot_first",
          kind: "login_required",
        },
      },
    }),
  );

  expect(enabled).toContain(">重试失败项<");
  expect(enabled).not.toContain('disabled="">重试失败项<');
  expect(disabled).toContain('disabled="">重试失败项<');
  expect(retrying).toContain('disabled="">正在重试失败镜头…<');
  expect(waitingForVerification).toContain('disabled="">重试失败项<');
  expect(waitingForVerification).toContain(
    '<button type="button" disabled="">重试本镜头</button>',
  );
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
      onChangeProjectImageModel: vi.fn(),
      onCompilePrompts: vi.fn(),
      onOpenAgentSettings: vi.fn(),
      onGenerate: vi.fn(),
      onOpenBrowser: vi.fn(),
      onContinue: vi.fn(),
      onReload: vi.fn(),
      onReopenProject: vi.fn(),
      onRetryFailures: vi.fn(),
      onRetryShot: vi.fn(),
      onSelectCandidate: vi.fn(),
    }),
  );

  expect(markup).toContain("需要检查即梦任务");
  expect(markup).toContain("工作台不会自动重复提交");
  expect(markup).toContain(">重新检查<");
  expect(markup).toContain(">打开 Chrome<");
  expect(markup).toContain("等待人工操作");
  expect(markup).not.toContain("在 Chrome 中登录即梦");
  expect(markup).not.toContain("需要完成安全验证");
  expect(markup).not.toContain("等待验证");
  expect(markup).not.toContain(">我已登录<");
  expect(markup).not.toContain(">我已完成验证<");
  expect(markup).not.toContain(">开始生图<");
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
        problem: { code: "images.provider_busy", retryable: true },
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
      onChangeProjectImageModel: vi.fn(),
      onCompilePrompts: vi.fn(),
      onOpenAgentSettings: vi.fn(),
      onGenerate: vi.fn(),
      onOpenBrowser: vi.fn(),
      onContinue: vi.fn(),
      onReload: vi.fn(),
      onReopenProject: vi.fn(),
      onRetryFailures: vi.fn(),
      onRetryShot: vi.fn(),
      onSelectCandidate: vi.fn(),
    }),
  );

  expect(markup).toContain('aria-label="镜头与候选图"');
  expect(markup).toContain('data-shot-status="partial"');
  expect(markup).toContain("镜头 01");
  expect(markup).toContain("1 张候选图");
  expect(markup).toContain(">01<");
  expect(markup).toContain("原图 1024 × 1536");
  expect(markup).toContain("预览按比例缩小，成片使用原始素材。");
  expect(markup).toContain("cccccccccc");
  expect(markup).toContain("即梦服务繁忙");
  expect(markup).toContain("已保存成功候选图，请稍后重新生成本镜头");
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
      onChangeProjectImageModel: vi.fn(),
      onCompilePrompts: vi.fn(),
      onOpenAgentSettings: vi.fn(),
      onGenerate: vi.fn(),
      onOpenBrowser: vi.fn(),
      onContinue: vi.fn(),
      onReload: vi.fn(),
      onReopenProject: vi.fn(),
      onRetryFailures: vi.fn(),
      onRetryShot: vi.fn(),
      onSelectCandidate: vi.fn(),
    }),
  );

  expect(markup).toContain("无法确认即梦中的当前任务状态");
  expect(markup).toContain(
    "页面可能跳转或结构变化。请打开 Chrome 核对当前任务；若任务已不存在，请重新生成本镜。",
  );
  expect(markup).not.toContain("重试本镜头");
  expect(markup).not.toContain("images.page_changed");
});

test("即梦页面状态异常说明无法确认任务状态并保留重新生成入口", () => {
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
      onChangeProjectImageModel: vi.fn(),
      onCompilePrompts: vi.fn(),
      onOpenAgentSettings: vi.fn(),
      onGenerate: vi.fn(),
      onOpenBrowser: vi.fn(),
      onContinue: vi.fn(),
      onReload: vi.fn(),
      onReopenProject: vi.fn(),
      onRetryFailures: vi.fn(),
      onRetryShot: vi.fn(),
      onRegenerateShot: vi.fn(),
      onSelectCandidate: vi.fn(),
    }),
  );

  expect(markup).toContain("无法确认即梦中的当前任务状态");
  expect(markup).toContain("页面可能跳转或结构变化");
  expect(markup).toContain(">打开 Chrome<");
  expect(markup).toContain(">重新生成本镜<");
});

test("历史任务恢复与用户主动重新生成是两个始终可执行的镜头动作", () => {
  const snapshot = {
    ...waitingSnapshot,
    status: "failed" as const,
    shots: [
      {
        ...waitingSnapshot.shots[0]!,
        status: "failed" as const,
        candidates: [],
        failedOrdinals: [],
        canContinueSubmittedTask: true,
        problem: { code: "images.task_not_found", retryable: true },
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
      onChangeProjectImageModel: vi.fn(),
      onCompilePrompts: vi.fn(),
      onOpenAgentSettings: vi.fn(),
      onGenerate: vi.fn(),
      onStop: vi.fn(),
      stopping: false,
      onOpenBrowser: vi.fn(),
      onContinue: vi.fn(),
      onReload: vi.fn(),
      onReopenProject: vi.fn(),
      onRetryFailures: vi.fn(),
      onRetryShot: vi.fn(),
      onRegenerateShot: vi.fn(),
      onSelectCandidate: vi.fn(),
    } as never),
  );

  expect(markup).toContain("找不到原即梦任务");
  expect(markup).toContain(
    "请在 Chrome 中确认历史任务仍存在。如已删除，请重新生成本镜头。",
  );
  expect(markup).toContain(">继续获取已有结果<");
  expect(markup).toContain(">重新生成本镜<");
  expect(markup).not.toContain("达到重试上限");
  expect(markup).not.toContain("修改分镜");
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
        onChangeProjectImageModel: vi.fn(),
        onCompilePrompts: vi.fn(),
        onOpenAgentSettings: vi.fn(),
        onGenerate: vi.fn(),
        onOpenBrowser: vi.fn(),
        onContinue: vi.fn(),
        onReload: vi.fn(),
        onReopenProject: vi.fn(),
        onRetryFailures: vi.fn(),
        onRetryShot: vi.fn(),
        onSelectCandidate: vi.fn(),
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

  const failedAfterOperation = renderState({
    snapshot: waitingSnapshot,
    loading: false,
    problemCode: "images.workspace_failed",
    problemContext: "load",
  });
  expect(failedAfterOperation).toContain("无法读取生图进度");
  expect(failedAfterOperation).toContain(">重新载入<");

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

  const promptCompileFailed = renderState({
    snapshot: {
      ...waitingSnapshot,
      promptManifestRevision: null,
      status: "not_started",
      totalShotCount: 0,
      shots: [],
      interaction: null,
    },
    loading: false,
    problemCode: "images.prompt_compile_failed",
    problemContext: "compile_prompts",
  });
  expect(promptCompileFailed).toContain("无法编译提示词");
  expect(promptCompileFailed).toContain(">编译提示词<");

  const retiredModelLock = renderState({
    snapshot: {
      ...waitingSnapshot,
      interaction: null,
    },
    loading: false,
    problemCode: "images.model_locked",
    problemContext: "update_model",
  });
  expect(retiredModelLock).not.toContain("即梦模型已锁定");
  expect(retiredModelLock).not.toContain("当前项目已有候选图");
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

test("候选画廊呈现双视图、互斥筛选、默认与手动选择标记", () => {
  const candidate = (shotId: string, ordinal: 1 | 2) => ({
    id: `${shotId}-candidate-${ordinal}`,
    ordinal,
    sha256: String(ordinal).repeat(64),
    mediaType: "image/png" as const,
    bytes: 128,
    width: 1_024,
    height: 1_536,
  });
  const snapshot = {
    ...waitingSnapshot,
    candidateManifestRevision: 4,
    selectionManifestRevision: 2,
    status: "ready" as const,
    totalShotCount: 2,
    completedShotCount: 2,
    interaction: null,
    shots: [
      {
        ...waitingSnapshot.shots[0]!,
        status: "ready" as const,
        candidates: [candidate("shot_first", 1)],
        selection: {
          candidateId: "shot_first-candidate-1",
          ordinal: 1 as const,
          sha256: "1".repeat(64),
          mode: "default" as const,
        },
      },
      {
        ...waitingSnapshot.shots[0]!,
        shotId: "shot_second",
        status: "ready" as const,
        generationInputSha256: "c".repeat(64),
        candidates: [candidate("shot_second", 2)],
        selection: {
          candidateId: "shot_second-candidate-2",
          ordinal: 2 as const,
          sha256: "2".repeat(64),
          mode: "manual" as const,
        },
      },
    ],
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
      onChangeProjectImageModel: vi.fn(),
      onCompilePrompts: vi.fn(),
      onOpenAgentSettings: vi.fn(),
      onGenerate: vi.fn(),
      onOpenBrowser: vi.fn(),
      onContinue: vi.fn(),
      onReload: vi.fn(),
      onReopenProject: vi.fn(),
      onRetryFailures: vi.fn(),
      onRetryShot: vi.fn(),
      onSelectCandidate: vi.fn(),
    }),
  );

  expect(markup).toContain('aria-label="显示方式"');
  expect(markup).toContain('aria-pressed="true">列表');
  expect(markup).toContain(">网格</button>");
  expect(markup).toContain('aria-label="筛选镜头"');
  expect(markup).toContain(">全部 2</button>");
  expect(markup).toContain(">缺图 0</button>");
  expect(markup).toContain(">生成失败 0</button>");
  expect(markup).toContain(">默认 1</button>");
  expect(markup).toContain(">手动 1</button>");
  expect(markup).toContain('data-selection-mode="default"');
  expect(markup).toContain('data-selection-mode="manual"');
  expect(markup).toContain('aria-keyshortcuts="Enter"');
  expect(markup).toContain("正在载入预览…");
  expect(markup).not.toContain("shot_first-candidate-1");
});
