import type { Dispatch, SetStateAction } from "react";
import { beforeEach, expect, test, vi } from "vitest";

import type { StaticComicDesktopApi } from "../shared/desktop-api";
import type { SourceNarrationSnapshot } from "../shared/narration-production-contract";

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

import { useNarrationWorkspace } from "./narration-workspace-controller";

const staleSnapshot: SourceNarrationSnapshot = {
  sourceId: "source_fixture",
  status: "stale",
  credentialResubmissionAllowed: false,
  draftReview: null,
  pronunciationDictionary: [],
  settings: {
    provider: "minimax",
    model: "speech-fixture",
    voice: { id: "Chinese (Mandarin)_Gentleman", gender: "male" },
    preferredCharactersPerMinute: 320,
    charactersPerMinute: 320,
    pausesSeconds: {
      intraSentence: 0.1,
      interSentence: 0.1,
      paragraph: 0.1,
    },
    audio: {
      format: "mp3",
      mediaType: "audio/mpeg",
      sampleRateHz: 32_000,
      bitrateBitsPerSecond: 128_000,
      channels: 1,
    },
  },
  estimatedDurationSeconds: 300,
  usedFallback: false,
  manualPaddingGap: null,
  master: null,
  problem: null,
  preview: { status: "idle" },
};

beforeEach(() => {
  hookHarness.stateCursor = 0;
  hookHarness.refCursor = 0;
  hookHarness.states.length = 0;
  hookHarness.refs.length = 0;
  vi.unstubAllGlobals();
});

test("生成命令被剧本分析前置条件拦截后，仍保留可见的问题提示", async () => {
  const getSourceNarration = vi.fn().mockResolvedValue({
    ok: true,
    value: staleSnapshot,
  });
  const generateNarration = vi.fn().mockResolvedValue({
    ok: false,
    problem: { code: "source.analysis_required", retryable: false },
  });
  const boundary = {
    getSourceNarration,
    generateNarration,
  } as unknown as StaticComicDesktopApi;
  vi.stubGlobal("window", { staticComic: boundary });

  let controller = renderController();
  await controller.reload();
  controller = renderController();

  await controller.generate(false);
  controller = renderController();

  expect(generateNarration).toHaveBeenCalledOnce();
  expect(getSourceNarration).toHaveBeenCalledTimes(2);
  expect(controller.problemCode).toBe("source.analysis_required");
});

function renderController() {
  hookHarness.stateCursor = 0;
  hookHarness.refCursor = 0;
  return useNarrationWorkspace({
    projectId: "project_fixture",
    projectRevision: "a".repeat(64),
    selectedSource: {
      id: "source_fixture",
      relativePath: "sources/source_fixture.txt",
      originalFilename: "第一集.txt",
      sha256: "b".repeat(64),
      importedAt: "2026-08-02T00:00:00.000Z",
      analysisStatus: "stale",
    },
    confirmLockedMasterInvalidation: () => true,
    consumeLockedMasterConfirmation: vi.fn(),
    onProjectStateChanged: vi.fn(),
  });
}
