import { beforeEach, expect, test, vi } from "vitest";

const strictEffectsHarness = vi.hoisted(() => ({
  effects: [] as Array<() => void | (() => void)>,
}));

vi.mock("react", () => ({
  useCallback: <Value,>(value: Value) => value,
  useEffect: (effect: () => void | (() => void)) => {
    strictEffectsHarness.effects.push(effect);
  },
  useMemo: <Value,>(factory: () => Value) => factory(),
  useRef: <Value,>(value: Value) => ({ current: value }),
  useSyncExternalStore: <Value,>(
    _subscribe: (listener: () => void) => () => void,
    getSnapshot: () => Value,
  ) => getSnapshot(),
}));

import { useFinalWorkspace } from "./final-workspace-controller";
import type { EpisodeRenderSnapshot } from "../shared/render-api";
import type { StaticComicDesktopApi } from "../shared/desktop-api";

const previewSnapshot = {
  projectRevision: "a".repeat(64),
  timelineRevision: 7,
  episodeId: "episode_fixture",
  runId: null,
  status: "ready",
  activeTarget: null,
  retryTarget: null,
  completedShotCount: 8,
  totalShotCount: 8,
  finalTimeline: {
    revision: 3,
    durationFrames: 9_000,
    fps: 30,
    width: 1_440,
    height: 2_560,
    subtitleCount: 32,
    shotCount: 8,
  },
  preview: {
    kind: "preview",
    sha256: "b".repeat(64),
    bytes: 1_024,
    frameCount: 9_000,
    fps: 30,
    width: 1_440,
    height: 2_560,
  },
  final: null,
  warning: null,
  problem: null,
} satisfies EpisodeRenderSnapshot;

beforeEach(() => {
  strictEffectsHarness.effects.length = 0;
});

test("StrictMode effect 重放后仍能重新加载成片视频", async () => {
  const replayMediaUrl =
    "static-comic-media://video/88888888888888888888888888888888";
  const desktop = {
    getEpisodeRender: vi.fn().mockResolvedValue({
      ok: true,
      value: previewSnapshot,
    }),
    startEpisodeRender: vi.fn(),
    cancelEpisodeRender: vi.fn(),
    getEpisodeRenderVideo: vi.fn().mockResolvedValue({
      ok: true,
      value: {
        mediaUrl: replayMediaUrl,
        mediaType: "video/mp4",
        byteLength: 1_024,
      },
    }),
    releaseEpisodeRenderVideo: vi.fn().mockResolvedValue({
      ok: true,
      value: null,
    }),
    onProductionEvent: vi.fn(() => vi.fn()),
  } as unknown as StaticComicDesktopApi;

  useFinalWorkspace({
    episodeId: "episode_fixture",
    projectRevision: "a".repeat(64),
    candidateManifestRevision: 3,
    selectionManifestRevision: 2,
    boundary: desktop,
  });

  const firstCleanups = runEffectSetups();
  runEffectCleanups(firstCleanups);
  const replayCleanups = runEffectSetups();
  await vi.waitFor(() => {
    expect(desktop.getEpisodeRender).toHaveBeenCalledTimes(2);
    expect(desktop.getEpisodeRenderVideo).toHaveBeenCalledOnce();
  });
  runEffectCleanups(replayCleanups);
  await vi.waitFor(() => {
    expect(desktop.releaseEpisodeRenderVideo).toHaveBeenCalledWith({
      mediaUrl: replayMediaUrl,
    });
  });
});

function runEffectSetups(): Array<void | (() => void)> {
  return strictEffectsHarness.effects.map((effect) => effect());
}

function runEffectCleanups(cleanups: Array<void | (() => void)>): void {
  for (const cleanup of cleanups) {
    cleanup?.();
  }
}
