import type { Dispatch, SetStateAction } from "react";
import { beforeEach, expect, test, vi } from "vitest";

import type { EpisodeCandidateImagesSnapshot } from "../../src/shared/candidate-image-api";
import type { StaticComicDesktopApi } from "../../src/shared/desktop-api";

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

import { useCandidateImagesWorkspace } from "../../src/renderer/candidate-images-workspace-controller";

const initialSnapshot = {
  projectRevision: "a".repeat(64),
  episodeId: "episode_first",
  promptManifestRevision: 3,
  candidateManifestRevision: null,
  status: "not_started",
  requestedCandidates: 4,
  totalShotCount: 0,
  completedShotCount: 0,
  shots: [],
  interaction: null,
} satisfies EpisodeCandidateImagesSnapshot;

beforeEach(() => {
  hookHarness.stateCursor = 0;
  hookHarness.refCursor = 0;
  hookHarness.states.length = 0;
  hookHarness.refs.length = 0;
  vi.unstubAllGlobals();
});

test("生图返回前切换 Episode 与 Project 修订时丢弃迟到结果", async () => {
  let resolveGeneration!: (value: {
    ok: true;
    value: EpisodeCandidateImagesSnapshot;
  }) => void;
  const generation = new Promise<{
    ok: true;
    value: EpisodeCandidateImagesSnapshot;
  }>((resolve) => {
    resolveGeneration = resolve;
  });
  const onProjectStateChanged = vi.fn();
  const boundary = {
    getEpisodeCandidateImages: vi
      .fn()
      .mockResolvedValue({ ok: true, value: initialSnapshot }),
    generateEpisodeCandidateImages: vi.fn().mockReturnValue(generation),
  } as unknown as StaticComicDesktopApi;
  vi.stubGlobal("window", { staticComic: boundary });

  let controller = renderController({
    projectRevision: initialSnapshot.projectRevision,
    episodeId: initialSnapshot.episodeId,
    onProjectStateChanged,
  });
  await controller.reload();
  controller = renderController({
    projectRevision: initialSnapshot.projectRevision,
    episodeId: initialSnapshot.episodeId,
    onProjectStateChanged,
  });
  const pending = controller.generate();

  controller = renderController({
    projectRevision: "b".repeat(64),
    episodeId: "episode_second",
    onProjectStateChanged,
  });
  resolveGeneration({
    ok: true,
    value: { ...initialSnapshot, projectRevision: "c".repeat(64) },
  });
  await pending;
  controller = renderController({
    projectRevision: "b".repeat(64),
    episodeId: "episode_second",
    onProjectStateChanged,
  });

  expect(controller.snapshot).toBeNull();
  expect(onProjectStateChanged).not.toHaveBeenCalled();
});

function renderController({
  projectRevision,
  episodeId,
  onProjectStateChanged,
}: {
  projectRevision: string;
  episodeId: string | null;
  onProjectStateChanged(): void | Promise<void>;
}) {
  hookHarness.stateCursor = 0;
  hookHarness.refCursor = 0;
  return useCandidateImagesWorkspace({
    projectRevision,
    selectedEpisodeId: episodeId,
    onProjectStateChanged,
  });
}
