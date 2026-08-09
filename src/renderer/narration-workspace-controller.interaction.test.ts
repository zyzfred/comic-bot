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

test("the controller loads the MiniMax voice catalog for the active project", async () => {
  const getNarrationVoiceCatalog = vi.fn().mockResolvedValue({
    ok: true,
    value: {
      voices: [
        {
          id: "Chinese (Mandarin)_Reliable_Executive",
          name: "沉稳叙事",
          gender: "male",
          origin: "system",
        },
        {
          id: "clone_han_li",
          name: "韩立克隆声",
          gender: null,
          origin: "cloned",
        },
      ],
    },
  });
  const boundary = {
    getNarrationVoiceCatalog,
    getSourceNarration: vi.fn().mockResolvedValue({
      ok: true,
      value: staleSnapshot,
    }),
    onProductionEvent: vi.fn(() => () => {}),
  } as unknown as StaticComicDesktopApi;
  vi.stubGlobal("window", { staticComic: boundary });

  await act(async () =>
    root.render(createElement(NarrationWorkspaceControllerHarness)),
  );

  await vi.waitFor(() =>
    expect(controllerState().dataset.voices).toBe(
      "Chinese (Mandarin)_Reliable_Executive,clone_han_li",
    ),
  );
  expect(getNarrationVoiceCatalog).toHaveBeenCalledOnce();
});

test("a cloned voice gender assignment immediately refreshes the controller catalog", async () => {
  const initialVoice = {
    id: "clone_han_li",
    name: "韩立克隆声",
    gender: null,
    origin: "cloned",
  } as const;
  const assignNarrationVoiceGender = vi.fn().mockResolvedValue({
    ok: true,
    value: {
      voices: [{ ...initialVoice, gender: "female" }],
    },
  });
  const boundary = {
    getNarrationVoiceCatalog: vi.fn().mockResolvedValue({
      ok: true,
      value: { voices: [initialVoice] },
    }),
    assignNarrationVoiceGender,
    getSourceNarration: vi.fn().mockResolvedValue({
      ok: true,
      value: staleSnapshot,
    }),
    onProductionEvent: vi.fn(() => () => {}),
  } as unknown as StaticComicDesktopApi;
  vi.stubGlobal("window", { staticComic: boundary });

  await act(async () =>
    root.render(createElement(NarrationWorkspaceControllerHarness)),
  );
  await vi.waitFor(() =>
    expect(controllerState().dataset.genders).toBe("clone_han_li:unassigned"),
  );

  await act(async () => narrationButton("归为女声").click());
  await vi.waitFor(() =>
    expect(controllerState().dataset.genders).toBe("clone_han_li:female"),
  );
  expect(assignNarrationVoiceGender).toHaveBeenCalledWith({
    voiceId: "clone_han_li",
    gender: "female",
  });
});

test("switching voice auditions releases the previous local playback grant", async () => {
  const firstUrl =
    "static-comic-media://audio/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const secondUrl =
    "static-comic-media://audio/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
  const getNarrationVoicePreview = vi
    .fn()
    .mockResolvedValueOnce({
      ok: true,
      value: {
        voiceId: "voice_male",
        playbackUrl: firstUrl,
        mediaType: "audio/mpeg",
        byteLength: 7,
        durationMilliseconds: 2_400,
      },
    })
    .mockResolvedValueOnce({
      ok: true,
      value: {
        voiceId: "voice_female",
        playbackUrl: secondUrl,
        mediaType: "audio/mpeg",
        byteLength: 8,
        durationMilliseconds: 2_500,
      },
    });
  const releaseNarrationAudio = vi.fn().mockResolvedValue({
    ok: true,
    value: null,
  });
  const boundary = {
    getNarrationVoiceCatalog: vi.fn().mockResolvedValue({
      ok: true,
      value: { voices: [] },
    }),
    getNarrationVoicePreview,
    releaseNarrationAudio,
    getSourceNarration: vi.fn().mockResolvedValue({
      ok: true,
      value: staleSnapshot,
    }),
    onProductionEvent: vi.fn(() => () => {}),
  } as unknown as StaticComicDesktopApi;
  vi.stubGlobal("window", { staticComic: boundary });

  await act(async () =>
    root.render(createElement(NarrationWorkspaceControllerHarness)),
  );
  await act(async () => narrationButton("试听男声").click());
  await vi.waitFor(() =>
    expect(controllerState().dataset.voicePreviewUrl).toBe(firstUrl),
  );

  await act(async () => narrationButton("试听女声").click());
  await vi.waitFor(() =>
    expect(controllerState().dataset.voicePreviewUrl).toBe(secondUrl),
  );

  expect(getNarrationVoicePreview).toHaveBeenNthCalledWith(1, {
    voiceId: "voice_male",
  });
  expect(getNarrationVoicePreview).toHaveBeenNthCalledWith(2, {
    voiceId: "voice_female",
  });
  expect(releaseNarrationAudio).toHaveBeenCalledWith({
    playbackUrl: firstUrl,
  });
  expect(controllerState().dataset.voicePreviewVoice).toBe("voice_female");
});

test("the controller applies the chosen whole-draft speed and opens the replacement audio", async () => {
  const firstGenerationId = "narration_generation_before_retime";
  const secondGenerationId = "narration_generation_after_retime";
  const readySnapshot: SourceNarrationSnapshot = {
    ...staleSnapshot,
    status: "ready_to_lock",
    generationId: firstGenerationId,
    draftReview: {
      generationId: firstGenerationId,
      durationFrames: 9_000,
      speedRatio: 1,
      mediaType: "audio/mpeg",
      timingSegments: [
        {
          id: "narration_timing_1",
          text: "山河初醒。",
          startFrame: 0,
          endFrame: 8_970,
        },
      ],
    },
  };
  const retimedSnapshot: SourceNarrationSnapshot = {
    ...readySnapshot,
    generationId: secondGenerationId,
    draftReview: {
      ...readySnapshot.draftReview!,
      generationId: secondGenerationId,
      durationFrames: 7_500,
      speedRatio: 1.2,
    },
  };
  const retimeNarrationDraft = vi.fn().mockResolvedValue({
    ok: true,
    value: retimedSnapshot,
  });
  const getNarrationDraftAudio = vi.fn().mockImplementation(
    ({ generationId }: { generationId: string }) =>
      Promise.resolve({
        ok: true,
        value: {
          mediaType: "audio/mpeg",
          playbackUrl:
            generationId === firstGenerationId
              ? "static-comic-media://audio/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
              : "static-comic-media://audio/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
          byteLength: 7,
        },
      }),
  );
  const boundary = {
    getNarrationVoiceCatalog: vi.fn().mockResolvedValue({
      ok: true,
      value: { voices: [] },
    }),
    getSourceNarration: vi.fn().mockResolvedValue({
      ok: true,
      value: readySnapshot,
    }),
    getNarrationDraftAudio,
    releaseNarrationAudio: vi.fn().mockResolvedValue({ ok: true, value: null }),
    retimeNarrationDraft,
    onProductionEvent: vi.fn(() => () => {}),
  } as unknown as StaticComicDesktopApi;
  vi.stubGlobal("window", { staticComic: boundary });

  await act(async () =>
    root.render(createElement(NarrationWorkspaceControllerHarness)),
  );
  await vi.waitFor(() =>
    expect(controllerState().dataset.generation).toBe(firstGenerationId),
  );
  await act(async () => narrationButton("选择 1.2 倍").click());
  expect(controllerState().dataset.draftSpeed).toBe("1.2");
  await act(async () => narrationButton("应用整体语速").click());

  await vi.waitFor(() =>
    expect(controllerState().dataset.generation).toBe(secondGenerationId),
  );
  expect(retimeNarrationDraft).toHaveBeenCalledWith({
    sourceId: "source_fixture",
    expectedGenerationId: firstGenerationId,
    speedRatio: 1.2,
  });
  expect(getNarrationDraftAudio).toHaveBeenCalledWith({
    sourceId: "source_fixture",
    generationId: secondGenerationId,
  });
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
  const voiceOptions =
    (
      controller as typeof controller & {
        voiceOptions?: readonly { id: string }[];
      }
    ).voiceOptions ?? [];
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
    createElement(
      "button",
      {
        type: "button",
        onClick: () =>
          void (
            controller as typeof controller & {
              assignVoiceGender(
                voiceId: string,
                gender: "male" | "female",
              ): Promise<boolean>;
            }
          ).assignVoiceGender("clone_han_li", "female"),
      },
      "归为女声",
    ),
    createElement(
      "button",
      {
        type: "button",
        onClick: () =>
          void (
            controller as typeof controller & {
              previewVoice(voiceId: string): Promise<void>;
            }
          ).previewVoice("voice_male"),
      },
      "试听男声",
    ),
    createElement(
      "button",
      {
        type: "button",
        onClick: () =>
          void (
            controller as typeof controller & {
              previewVoice(voiceId: string): Promise<void>;
            }
          ).previewVoice("voice_female"),
      },
      "试听女声",
    ),
    createElement(
      "button",
      {
        type: "button",
        onClick: () =>
          (
            controller as typeof controller & {
              changeDraftSpeedRatio(speedRatio: number): void;
            }
          ).changeDraftSpeedRatio(1.2),
      },
      "选择 1.2 倍",
    ),
    createElement(
      "button",
      {
        type: "button",
        onClick: () =>
          void (
            controller as typeof controller & {
              retimeDraft(): Promise<void>;
            }
          ).retimeDraft(),
      },
      "应用整体语速",
    ),
    createElement("output", {
      "data-testid": "narration-controller-state",
      "data-status": controller.snapshot?.status ?? "not_ready",
      "data-problem": controller.problemCode ?? "",
      "data-voices": voiceOptions.map(({ id }) => id).join(","),
      "data-genders": (
        voiceOptions as readonly {
          id: string;
          gender?: "male" | "female" | null;
        }[]
      )
        .map(({ id, gender }) => `${id}:${gender ?? "unassigned"}`)
        .join(","),
      "data-voice-preview-url": (
        controller as typeof controller & { voicePreviewUrl?: string | null }
      ).voicePreviewUrl ?? "",
      "data-voice-preview-voice": (
        controller as typeof controller & {
          voicePreviewVoiceId?: string | null;
        }
      ).voicePreviewVoiceId ?? "",
      "data-draft-speed": String(
        (
          controller as typeof controller & { draftSpeedRatio?: number }
        ).draftSpeedRatio ?? 1,
      ),
      "data-generation": controller.snapshot?.generationId ?? "",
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
