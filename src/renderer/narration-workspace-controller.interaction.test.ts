/** @vitest-environment happy-dom */

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import type { StaticComicDesktopApi } from "../shared/desktop-api";
import type { SourceNarrationSnapshot } from "../shared/narration-production-contract";
import { useNarrationWorkspace } from "./narration-workspace-controller";

let container: HTMLDivElement;
let root: Root;
const reactActEnvironment = globalThis as typeof globalThis & {
  IS_REACT_ACT_ENVIRONMENT: boolean;
};

const staleSnapshot: SourceNarrationSnapshot = {
  sourceId: "source_fixture",
  status: "stale",
  preTaskResubmissionAllowed: false,
  preTaskConfigurationCorrectionAllowed: false,
  existingDownloadRetryAllowed: false,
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
  reactActEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  reactActEnvironment.IS_REACT_ACT_ENVIRONMENT = false;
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
    onProductionEvent: vi.fn(() => () => {}),
  } as unknown as StaticComicDesktopApi;
  vi.stubGlobal("window", { staticComic: boundary });

  await act(async () =>
    root.render(createElement(NarrationWorkspaceControllerHarness)),
  );
  await vi.waitFor(() =>
    expect(controllerState().dataset.status).toBe("stale"),
  );

  await act(async () => narrationButton("生成旁白").click());
  await vi.waitFor(() =>
    expect(controllerState().dataset.problem).toBe("source.analysis_required"),
  );

  expect(generateNarration).toHaveBeenCalledOnce();
  expect(getSourceNarration).toHaveBeenCalledTimes(2);
});

test.each([
  {
    label: "生成试听",
    problemCode: "narration.preview_failed",
    command: "previewNarration",
  },
  {
    label: "生成旁白",
    problemCode: "narration.generate_failed",
    command: "generateNarration",
  },
] as const)("%s 抛出异常后仍保留安全问题提示", async ({
  label,
  problemCode,
  command,
}) => {
  const getSourceNarration = vi.fn().mockResolvedValue({
    ok: true,
    value: staleSnapshot,
  });
  const rejectedCommand = vi.fn().mockRejectedValue(new Error());
  const boundary = {
    getSourceNarration,
    onProductionEvent: vi.fn(() => () => {}),
    [command]: rejectedCommand,
  } as unknown as StaticComicDesktopApi;
  vi.stubGlobal("window", { staticComic: boundary });

  await act(async () =>
    root.render(createElement(NarrationWorkspaceControllerHarness)),
  );
  await vi.waitFor(() =>
    expect(controllerState().dataset.status).toBe("stale"),
  );

  await act(async () => narrationButton(label).click());
  await vi.waitFor(() =>
    expect(controllerState().dataset.problem).toBe(problemCode),
  );

  expect(rejectedCommand).toHaveBeenCalledOnce();
  expect(getSourceNarration).toHaveBeenCalledTimes(2);
});

function NarrationWorkspaceControllerHarness() {
  const controller = useNarrationWorkspace({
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
    consumeLockedMasterConfirmation: () => {},
    onProjectStateChanged: async () => null,
  });
  return createElement(
    "div",
    null,
    createElement(
      "button",
      {
        type: "button",
        onClick: () => void controller.preview(),
      },
      "生成试听",
    ),
    createElement(
      "button",
      {
        type: "button",
        onClick: () => void controller.generate(false),
      },
      "生成旁白",
    ),
    createElement("output", {
      "data-testid": "narration-controller-state",
      "data-status": controller.snapshot?.status ?? "not_ready",
      "data-problem": controller.problemCode ?? "",
    }),
  );
}

function narrationButton(label: string): HTMLButtonElement {
  const button = Array.from(container.querySelectorAll("button")).find(
    (candidate) => candidate.textContent?.trim() === label,
  );
  expect(button, `missing ${label} control`).toBeDefined();
  return button!;
}

function controllerState(): HTMLOutputElement {
  const state = container.querySelector<HTMLOutputElement>(
    '[data-testid="narration-controller-state"]',
  );
  expect(state).not.toBeNull();
  return state!;
}
