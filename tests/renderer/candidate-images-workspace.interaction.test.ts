/** @vitest-environment happy-dom */

import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import {
  CandidateImagesFailureDialog,
  CandidateImagesFailureNoticeDialog,
  CandidateImagesWorkspace,
} from "../../src/renderer/candidate-images-workspace";
import {
  useCandidateImagesFailureNoticeQueue,
  useCandidateImagesFailureProjection,
} from "../../src/renderer/candidate-images-failure-notice-queue";
import type { EpisodeCandidateImagesSnapshot } from "../../src/shared/candidate-image-api";
import type {
  CandidateImagesFailureNotice,
  CandidateImagesOperation,
} from "../../src/renderer/candidate-images-workspace-controller";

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

test("失败镜头的重新生成动作新建 generation 而不是恢复旧任务", async () => {
  const onRetryShot = vi.fn();
  const onRegenerateShot = vi.fn();

  await act(async () =>
    root.render(
      createElement(CandidateImagesWorkspace, {
        snapshot: failedSnapshot,
        episodeOptions: [{ id: failedSnapshot.episodeId, label: "第 01 集" }],
        selectedEpisodeId: failedSnapshot.episodeId,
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
        onRetryShot,
        onRegenerateShot,
        onSelectCandidate: vi.fn(),
      }),
    ),
  );

  await act(async () => button("重新生成本镜").click());

  expect(onRegenerateShot).toHaveBeenCalledWith("shot_044");
  expect(onRetryShot).not.toHaveBeenCalled();
});

test("部分完成且仍有未开始镜头时，用户可显式继续生成剩余镜头", async () => {
  const onContinue = vi.fn();

  await act(async () =>
    root.render(
      createElement(CandidateImagesWorkspace, {
        snapshot: partiallyGeneratedSnapshot,
        episodeOptions: [
          { id: partiallyGeneratedSnapshot.episodeId, label: "第 01 集" },
        ],
        selectedEpisodeId: partiallyGeneratedSnapshot.episodeId,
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
        onContinue,
        onReload: vi.fn(),
        onReopenProject: vi.fn(),
        onRetryFailures: vi.fn(),
        onRetryShot: vi.fn(),
        onRegenerateShot: vi.fn(),
        onSelectCandidate: vi.fn(),
      }),
    ),
  );

  expect(onContinue).not.toHaveBeenCalled();
  await act(async () => button("继续生成剩余 2 个镜头").click());
  expect(onContinue).toHaveBeenCalledOnce();
});

test("仅剩可重试失败镜头时，用户仍可显式继续生成", async () => {
  const onContinue = vi.fn();

  await act(async () =>
    root.render(
      createElement(CandidateImagesWorkspace, {
        snapshot: failedSnapshot,
        episodeOptions: [{ id: failedSnapshot.episodeId, label: "第 01 集" }],
        selectedEpisodeId: failedSnapshot.episodeId,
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
        onContinue,
        onReload: vi.fn(),
        onReopenProject: vi.fn(),
        onRetryFailures: vi.fn(),
        onRetryShot: vi.fn(),
        onRegenerateShot: vi.fn(),
        onSelectCandidate: vi.fn(),
      }),
    ),
  );

  expect(onContinue).not.toHaveBeenCalled();
  await act(async () => button("继续生成剩余 1 个镜头").click());
  expect(onContinue).toHaveBeenCalledOnce();
});

test("生图失败原因跨工作区持续位于应用顶层，直到用户关闭", async () => {
  const trigger = document.createElement("button");
  trigger.textContent = "重新生成本镜";
  document.body.append(trigger);
  trigger.focus();
  await act(async () => root.render(createElement(FailureDialogHarness)));

  const dialog = document.querySelector<HTMLDialogElement>(
    ".candidate-images-failure-dialog",
  );
  expect(dialog).not.toBeNull();
  expect(dialog?.open).toBe(true);
  expect(dialog?.getAttribute("aria-modal")).toBe("true");
  expect(dialog?.getAttribute("role")).toBe("alertdialog");
  expect(dialog?.textContent).toContain("镜头 44");
  expect(dialog?.textContent).toContain("无法确认即梦中的当前任务状态");
  expect(dialog?.textContent).toContain(
    "页面可能跳转或结构变化。请打开 Chrome 核对当前任务；若任务已不存在，请重新生成本镜。",
  );
  expect(document.activeElement?.textContent).toBe("关闭");

  await act(async () => button("切换工作区").click());
  expect(container.querySelector("[data-workspace='images']")).toBeNull();
  expect(container.querySelector("[data-workspace='final']")).not.toBeNull();
  expect(document.querySelector(".candidate-images-failure-dialog")).toBe(
    dialog,
  );

  await act(async () => button("关闭").click());
  expect(document.querySelector(".candidate-images-failure-dialog")).toBeNull();
  expect(document.activeElement).toBe(trigger);
  trigger.remove();
});

test("顶层失败层可用 Escape 关闭并把焦点还给恢复动作", async () => {
  const trigger = document.createElement("button");
  trigger.textContent = "重新生成本镜";
  document.body.append(trigger);
  trigger.focus();
  await act(async () => root.render(createElement(FailureDialogHarness)));

  const dialog = document.querySelector<HTMLDialogElement>(
    ".candidate-images-failure-dialog",
  )!;
  await act(async () => {
    dialog.dispatchEvent(new Event("cancel", { cancelable: true }));
  });

  expect(document.querySelector(".candidate-images-failure-dialog")).toBeNull();
  expect(document.activeElement).toBe(trigger);
  trigger.remove();
});

test("关闭一条失败后下一条以新的模态层重新聚焦并宣告", async () => {
  await act(async () =>
    root.render(
      createElement(FailureNoticeLifecycleHarness, {
        snapshot: multipleFailedSnapshot,
        operation: null,
      }),
    ),
  );
  const firstDialog = document.querySelector<HTMLDialogElement>(
    ".candidate-images-failure-dialog",
  )!;
  expect(firstDialog.textContent).toContain("镜头 01");

  await act(async () => button("关闭").click());

  const secondDialog = document.querySelector<HTMLDialogElement>(
    ".candidate-images-failure-dialog",
  )!;
  expect(secondDialog).not.toBe(firstDialog);
  expect(secondDialog.open).toBe(true);
  expect(secondDialog.textContent).toContain("镜头 02");
  expect(document.activeElement?.textContent).toBe("关闭");
});

test("中间快照无失败时，迟到的持久失败仍会打开顶层提示", async () => {
  const intermediate = {
    ...failedSnapshot,
    status: "not_started" as const,
    shots: failedSnapshot.shots.map((shot) => ({
      ...shot,
      status: "not_started" as const,
      attempts: 0,
      problem: null,
    })),
  } satisfies EpisodeCandidateImagesSnapshot;
  await act(async () =>
    root.render(
      createElement(FailureNoticeLifecycleHarness, {
        snapshot: intermediate,
        operation: null,
      }),
    ),
  );
  expect(document.querySelector(".candidate-images-failure-dialog")).toBeNull();

  await act(async () =>
    root.render(
      createElement(FailureNoticeLifecycleHarness, {
        snapshot: failedSnapshot,
        operation: null,
      }),
    ),
  );
  expect(
    document.querySelector(".candidate-images-failure-dialog"),
  ).not.toBeNull();
});

test("无 running 快照时，恢复后同尝试同错误仍作为新失败再次置顶", async () => {
  const eventNotice = {
    occurrenceId: "failure:episode_fixture:shot_044:1:images.page_changed",
    episodeId: "episode_fixture",
    shotId: "shot_044",
    shotOrdinal: 44,
    code: "images.page_changed",
    context: "retry" as const,
  } satisfies CandidateImagesFailureNotice;
  await act(async () =>
    root.render(
      createElement(FailureNoticeLifecycleHarness, {
        snapshot: failedSnapshot,
        operation: null,
        eventNotice,
      }),
    ),
  );
  expect(
    document.querySelectorAll(".candidate-images-failure-dialog"),
  ).toHaveLength(1);

  await act(async () => button("模拟失败事件").click());
  expect(
    document.querySelectorAll(".candidate-images-failure-dialog"),
  ).toHaveLength(1);
  await act(async () => button("关闭").click());
  expect(document.querySelector(".candidate-images-failure-dialog")).toBeNull();

  await act(async () =>
    root.render(
      createElement(FailureNoticeLifecycleHarness, {
        snapshot: failedSnapshot,
        operation: null,
        eventNotice,
      }),
    ),
  );
  expect(document.querySelector(".candidate-images-failure-dialog")).toBeNull();

  const recoveredSnapshot = {
    ...failedSnapshot,
    status: "not_started" as const,
    shots: failedSnapshot.shots.map((shot) => ({
      ...shot,
      status: "not_started" as const,
      attempts: 0,
      problem: null,
    })),
  } satisfies EpisodeCandidateImagesSnapshot;
  await act(async () =>
    root.render(
      createElement(FailureNoticeLifecycleHarness, {
        snapshot: recoveredSnapshot,
        operation: null,
        eventNotice,
      }),
    ),
  );
  expect(document.querySelector(".candidate-images-failure-dialog")).toBeNull();

  await act(async () =>
    root.render(
      createElement(FailureNoticeLifecycleHarness, {
        snapshot: failedSnapshot,
        operation: null,
        eventNotice,
      }),
    ),
  );
  expect(
    document.querySelector(".candidate-images-failure-dialog")?.textContent,
  ).toContain("无法确认即梦中的当前任务状态");
  await act(async () => button("关闭").click());

  await act(async () =>
    root.render(
      createElement(FailureNoticeLifecycleHarness, {
        snapshot: failedSnapshot,
        operation: { kind: "retry", shotId: "shot_044" },
        eventNotice,
      }),
    ),
  );
  expect(document.querySelector(".candidate-images-failure-dialog")).toBeNull();

  await act(async () => button("模拟失败事件").click());
  expect(
    document.querySelector(".candidate-images-failure-dialog")?.textContent,
  ).toContain("无法确认即梦中的当前任务状态");
});

test("历史生图失败显示生成原因，不误报为读取进度失败", async () => {
  await act(async () =>
    root.render(
      createElement(CandidateImagesFailureDialog, {
        code: "images.generation_failed",
        context: "generate",
        shotOrdinal: 44,
        onClose: vi.fn(),
      }),
    ),
  );

  const copy = document.querySelector(
    ".candidate-images-failure-dialog",
  )?.textContent;
  expect(copy).toContain("部分镜头未能生成");
  expect(copy).not.toContain("无法读取生图进度");
});

test("分集级失败不显示虚假的镜头编号", async () => {
  await act(async () =>
    root.render(
      createElement(CandidateImagesFailureDialog, {
        code: "images.provider_busy",
        context: "generate",
        shotOrdinal: null,
        onClose: vi.fn(),
      }),
    ),
  );

  expect(document.querySelector(".candidate-images-failure-shot")).toBeNull();
});

function FailureDialogHarness() {
  const [visible, setVisible] = useState(true);
  const [workspace, setWorkspace] = useState("images");
  return createElement(
    "div",
    null,
    createElement(
      "button",
      { onClick: () => setWorkspace("final") },
      "切换工作区",
    ),
    createElement(
      "section",
      { key: workspace, "data-workspace": workspace },
      workspace,
    ),
    visible
      ? createElement(CandidateImagesFailureDialog, {
          code: "images.page_changed",
          context: "retry",
          shotOrdinal: 44,
          onClose: () => setVisible(false),
        })
      : null,
  );
}

function FailureNoticeLifecycleHarness({
  snapshot,
  operation,
  eventNotice,
}: {
  snapshot: EpisodeCandidateImagesSnapshot;
  operation: CandidateImagesOperation;
  eventNotice?: CandidateImagesFailureNotice;
}) {
  const queue = useCandidateImagesFailureNoticeQueue();
  useCandidateImagesFailureProjection(snapshot, operation, queue);
  const notice = queue.notices[0];
  return createElement(
    "div",
    null,
    createElement(
      "button",
      {
        onClick: () => {
          if (eventNotice !== undefined) queue.enqueue(eventNotice);
        },
      },
      "模拟失败事件",
    ),
    notice === undefined
      ? null
      : createElement(CandidateImagesFailureNoticeDialog, {
          notice,
          onClose: queue.dismiss,
        }),
  );
}

const failedSnapshot = {
  projectRevision: "a".repeat(64),
  projectImageModel: "jimeng-5.0-lite",
  episodeId: "episode_fixture",
  promptManifestRevision: 1,
  candidateManifestRevision: 52,
  selectionManifestRevision: 52,
  status: "failed",
  requestedCandidates: 4,
  totalShotCount: 62,
  completedShotCount: 52,
  shots: [
    {
      shotId: "shot_044",
      prompt: "冷脸师兄抱着韩墨越过炼骨崖顶边缘",
      negativePrompt: "",
      model: "jimeng-5.0-lite",
      sourceRatio: "16:9",
      generationInputSha256: "b".repeat(64),
      status: "failed",
      attempts: 1,
      candidates: [],
      failedOrdinals: [],
      selection: null,
      canContinueSubmittedTask: true,
      problem: { code: "images.page_changed", retryable: true },
    },
  ],
  interaction: null,
} satisfies EpisodeCandidateImagesSnapshot;

const partiallyGeneratedSnapshot = {
  projectRevision: "d".repeat(64),
  projectImageModel: "jimeng-5.0-lite",
  episodeId: "episode_fixture",
  promptManifestRevision: 1,
  candidateManifestRevision: 1,
  selectionManifestRevision: 1,
  status: "partial",
  requestedCandidates: 4,
  totalShotCount: 3,
  completedShotCount: 1,
  shots: [
    {
      shotId: "shot_001",
      prompt: "主角站在山门前",
      negativePrompt: "",
      model: "jimeng-5.0-lite",
      sourceRatio: "16:9",
      generationInputSha256: "e".repeat(64),
      status: "ready",
      attempts: 1,
      candidates: [
        {
          id: "candidate_001_01",
          ordinal: 1,
          sha256: "f".repeat(64),
          mediaType: "image/png",
          bytes: 1,
          width: 512,
          height: 288,
        },
      ],
      failedOrdinals: [],
      selection: {
        candidateId: "candidate_001_01",
        ordinal: 1,
        sha256: "f".repeat(64),
        mode: "default",
      },
      problem: null,
    },
    {
      shotId: "shot_002",
      prompt: "主角走进山门",
      negativePrompt: "",
      model: "jimeng-5.0-lite",
      sourceRatio: "16:9",
      generationInputSha256: "1".repeat(64),
      status: "not_started",
      attempts: 0,
      candidates: [],
      failedOrdinals: [],
      selection: null,
      problem: null,
    },
    {
      shotId: "shot_003",
      prompt: "主角望向远山",
      negativePrompt: "",
      model: "jimeng-5.0-lite",
      sourceRatio: "16:9",
      generationInputSha256: "2".repeat(64),
      status: "not_started",
      attempts: 0,
      candidates: [],
      failedOrdinals: [],
      selection: null,
      problem: null,
    },
  ],
  interaction: null,
} satisfies EpisodeCandidateImagesSnapshot;

const multipleFailedSnapshot = {
  ...failedSnapshot,
  totalShotCount: 2,
  shots: [
    failedSnapshot.shots[0]!,
    {
      ...failedSnapshot.shots[0]!,
      shotId: "shot_045",
      prompt: "山门",
      generationInputSha256: "c".repeat(64),
      attempts: 2,
      problem: { code: "images.provider_busy", retryable: true },
    },
  ],
} satisfies EpisodeCandidateImagesSnapshot;

function button(label: string): HTMLButtonElement {
  const control = Array.from(container.querySelectorAll("button")).find(
    (candidate) => candidate.textContent?.trim() === label,
  );
  expect(control, `missing button ${label}`).toBeDefined();
  return control!;
}
