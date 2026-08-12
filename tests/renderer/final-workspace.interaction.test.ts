/** @vitest-environment happy-dom */

import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import {
  FinalWorkspace,
  type FinalWorkspaceProps,
} from "../../src/renderer/final-workspace";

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
  vi.restoreAllMocks();
});

test("已完成成片可在项目中播放并从受信桌面边界在 Finder 中定位", async () => {
  const onReload = vi.fn();
  const onRevealFinal = vi.fn();
  const play = vi
    .spyOn(HTMLMediaElement.prototype, "play")
    .mockResolvedValue(undefined);

  await act(async () =>
    root.render(
      createElement(FinalWorkspace, {
        ...finalWorkspaceProps(),
        onReload,
        onRevealFinal,
      }),
    ),
  );

  await act(async () => button("预览成片").click());
  await act(async () => button("在 Finder 中显示").click());

  expect(play).toHaveBeenCalledOnce();
  expect(onReload).not.toHaveBeenCalled();
  expect(onRevealFinal).toHaveBeenCalledOnce();
});

test("首次预览时如果尚无视频授权，重新载入后继续播放", async () => {
  const onReload = vi.fn();
  const play = vi
    .spyOn(HTMLMediaElement.prototype, "play")
    .mockResolvedValue(undefined);

  function ReloadHarness() {
    const [videoUrl, setVideoUrl] = useState<string | null>(null);
    return createElement(FinalWorkspace, {
      ...finalWorkspaceProps(),
      videoUrl,
      onReload: () => {
        onReload();
        setVideoUrl(
          "static-comic-media://video/78787878787878787878787878787878",
        );
      },
    });
  }
  await act(async () => root.render(createElement(ReloadHarness)));

  await act(async () => button("预览成片").click());

  expect(onReload).toHaveBeenCalledOnce();
  expect(play).toHaveBeenCalledOnce();
});

test("播放器拒绝播放时显示可恢复的中文原因", async () => {
  vi.spyOn(HTMLMediaElement.prototype, "play").mockRejectedValue(
    new DOMException("playback rejected", "NotAllowedError"),
  );
  const onReload = vi.fn();
  await act(async () =>
    root.render(
      createElement(FinalWorkspace, {
        ...finalWorkspaceProps(),
        onReload,
      }),
    ),
  );

  await act(async () => button("预览成片").click());

  expect(container.textContent).toContain("无法开始播放");
  await act(async () => button("重新载入").click());
  expect(onReload).toHaveBeenCalledOnce();
});

function finalWorkspaceProps(): FinalWorkspaceProps {
  return {
    snapshot: {
      episodeId: "episode_fixture",
      status: "final",
      activeTarget: null,
      retryTarget: null,
      runId: null,
      completedShotCount: 8,
      totalShotCount: 8,
      timeline: {
        durationFrames: 9_000,
        fps: 30,
        width: 2_560,
        height: 1_440,
        shotCount: 8,
        subtitleCount: 32,
      },
      preview: null,
      final: {
        kind: "final",
        frameCount: 9_000,
        width: 2_560,
        height: 1_440,
      },
      manualPaddingSeconds: null,
      problem: null,
    },
    loading: false,
    operation: null,
    problemCode: null,
    videoUrl:
      "static-comic-media://video/56565656565656565656565656565656",
    videoKind: "final",
    safeAreaEnabled: true,
    delivery: {
      projectRevision: "a".repeat(64),
      timelineRevision: 7,
      episodeId: "episode_fixture",
      status: "ready",
      bundleId: null,
      bundleName: null,
      fileCount: 0,
      totalBytes: 0,
      verification: null,
      warning: null,
      problem: null,
    },
    deliveryLoading: false,
    deliveryProblemCode: null,
    deliveryProblemRetryable: null,
    onGeneratePreview: vi.fn(),
    onRenderFinal: vi.fn(),
    onCancel: vi.fn(),
    onRetry: vi.fn(),
    onReload: vi.fn(),
    onRevealFinal: vi.fn(),
    onExportDelivery: vi.fn(),
    onReloadDelivery: vi.fn(),
    onToggleSafeArea: vi.fn(),
    onOpenProjectLibrary: vi.fn(),
  };
}

function button(label: string): HTMLButtonElement {
  const result = [...container.querySelectorAll<HTMLButtonElement>("button")]
    .find((candidate) => candidate.textContent?.trim() === label);
  if (result === undefined) throw new Error(`missing button: ${label}`);
  return result;
}
