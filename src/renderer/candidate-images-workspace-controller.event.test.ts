/** @vitest-environment happy-dom */

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import type { EpisodeCandidateImagesSnapshot } from "../shared/candidate-image-api";
import type {
  DesktopProductionEvent,
  StaticComicDesktopApi,
} from "../shared/desktop-api";
import { useCandidateImagesWorkspace } from "./candidate-images-workspace-controller";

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
  vi.unstubAllGlobals();
});

test("a completed shot appears and defaults to its first candidate while the batch request is still pending", async () => {
  let productionListener: ((event: DesktopProductionEvent) => void) | null =
    null;
  const initial = candidateSnapshot(false);
  const completed = candidateSnapshot(true);
  const getEpisodeCandidateImages = vi
    .fn()
    .mockResolvedValueOnce({ ok: true, value: initial })
    .mockResolvedValue({ ok: true, value: completed });
  const generation = new Promise<never>(() => {});
  const boundary = {
    getEpisodeCandidateImages,
    generateEpisodeCandidateImages: vi.fn().mockReturnValue(generation),
    onProductionEvent: vi.fn((listener) => {
      productionListener = listener;
      return () => {};
    }),
  } as unknown as StaticComicDesktopApi;
  vi.stubGlobal("window", { staticComic: boundary });

  await act(async () => root.render(createElement(CandidateWorkspaceHarness)));
  await vi.waitFor(() =>
    expect(controllerState().dataset.candidateCount).toBe("0"),
  );

  await act(async () => {
    generateButton().click();
  });
  await vi.waitFor(() =>
    expect(boundary.generateEpisodeCandidateImages).toHaveBeenCalledOnce(),
  );
  expect(controllerState().dataset.operation).toBe("generate");

  await act(async () => {
    productionListener?.({
      cursor: 1,
      type: "images.shot.completed",
      projectId: "project_fixture",
      sourceId: "source_fixture",
      episodeId: initial.episodeId,
      occurredAt: "2026-08-04T00:00:00.000Z",
    });
  });

  await vi.waitFor(() =>
    expect(controllerState().dataset.candidateCount).toBe("1"),
  );
  expect(controllerState().dataset.selection).toBe(
    "candidate_first_01:default",
  );
  expect(controllerState().dataset.operation).toBe("generate");
  expect(getEpisodeCandidateImages).toHaveBeenCalledTimes(2);
});

test("bursts of shot events coalesce to one active and one trailing snapshot reload", async () => {
  let productionListener: ((event: DesktopProductionEvent) => void) | null =
    null;
  let resolveActive!: (value: {
    ok: true;
    value: EpisodeCandidateImagesSnapshot;
  }) => void;
  let resolveTrailing!: (value: {
    ok: true;
    value: EpisodeCandidateImagesSnapshot;
  }) => void;
  const active = new Promise<{
    ok: true;
    value: EpisodeCandidateImagesSnapshot;
  }>((resolve) => {
    resolveActive = resolve;
  });
  const trailing = new Promise<{
    ok: true;
    value: EpisodeCandidateImagesSnapshot;
  }>((resolve) => {
    resolveTrailing = resolve;
  });
  const initial = candidateSnapshot(false);
  const completed = candidateSnapshot(true);
  const getEpisodeCandidateImages = vi
    .fn()
    .mockResolvedValueOnce({ ok: true, value: initial })
    .mockReturnValueOnce(active)
    .mockReturnValueOnce(trailing);
  const boundary = {
    getEpisodeCandidateImages,
    onProductionEvent: vi.fn((listener) => {
      productionListener = listener;
      return () => {};
    }),
  } as unknown as StaticComicDesktopApi;
  vi.stubGlobal("window", { staticComic: boundary });
  await act(async () => root.render(createElement(CandidateWorkspaceHarness)));
  await vi.waitFor(() =>
    expect(getEpisodeCandidateImages).toHaveBeenCalledOnce(),
  );

  const event = {
    cursor: 1,
    type: "images.shot.completed",
    projectId: "project_fixture",
    episodeId: initial.episodeId,
    occurredAt: "2026-08-04T00:00:00.000Z",
  } satisfies DesktopProductionEvent;
  await act(async () => {
    productionListener?.(event);
    productionListener?.({ ...event, cursor: 2 });
    productionListener?.({ ...event, cursor: 3 });
  });
  expect(getEpisodeCandidateImages).toHaveBeenCalledTimes(2);

  await act(async () => resolveActive({ ok: true, value: completed }));
  await vi.waitFor(() =>
    expect(getEpisodeCandidateImages).toHaveBeenCalledTimes(3),
  );
  await act(async () => resolveTrailing({ ok: true, value: completed }));
  await Promise.resolve();
  expect(getEpisodeCandidateImages).toHaveBeenCalledTimes(3);
});

test("stop remains concurrent with generation and ignores duplicate requests", async () => {
  let resolveStop!: (value: {
    ok: true;
    value: EpisodeCandidateImagesSnapshot;
  }) => void;
  const stopResult = new Promise<{
    ok: true;
    value: EpisodeCandidateImagesSnapshot;
  }>((resolve) => {
    resolveStop = resolve;
  });
  const boundary = {
    getEpisodeCandidateImages: vi.fn().mockResolvedValue({
      ok: true,
      value: candidateSnapshot(false),
    }),
    generateEpisodeCandidateImages: vi
      .fn()
      .mockReturnValue(new Promise<never>(() => {})),
    stopEpisodeCandidateImages: vi.fn().mockReturnValue(stopResult),
    onProductionEvent: vi.fn(() => () => {}),
  } as unknown as StaticComicDesktopApi;
  vi.stubGlobal("window", { staticComic: boundary });

  await act(async () => root.render(createElement(CandidateWorkspaceHarness)));
  await vi.waitFor(() =>
    expect(controllerState().dataset.candidateCount).toBe("0"),
  );
  await act(async () => generateButton().click());
  await vi.waitFor(() =>
    expect(boundary.generateEpisodeCandidateImages).toHaveBeenCalledOnce(),
  );

  await act(async () => {
    stopButton().click();
    stopButton().click();
  });
  await vi.waitFor(() =>
    expect(controllerState().dataset.stopping).toBe("true"),
  );
  expect(boundary.stopEpisodeCandidateImages).toHaveBeenCalledOnce();
  expect(boundary.stopEpisodeCandidateImages).toHaveBeenCalledWith({
    episodeId: "episode_first",
  });

  await act(async () =>
    resolveStop({ ok: true, value: candidateSnapshot(true) }),
  );
  await vi.waitFor(() =>
    expect(controllerState().dataset.stopping).toBe("false"),
  );
  expect(controllerState().dataset.candidateCount).toBe("1");
});

test("a late stop response cannot overwrite a newer operation after leaving and returning to the Episode", async () => {
  let resolveStop!: (value: {
    ok: true;
    value: EpisodeCandidateImagesSnapshot;
  }) => void;
  const stopResult = new Promise<{
    ok: true;
    value: EpisodeCandidateImagesSnapshot;
  }>((resolve) => {
    resolveStop = resolve;
  });
  const boundary = {
    getEpisodeCandidateImages: vi.fn(
      async ({ episodeId }: { episodeId: string }) => ({
        ok: true as const,
        value: {
          ...candidateSnapshot(false),
          episodeId,
        },
      }),
    ),
    generateEpisodeCandidateImages: vi
      .fn()
      .mockReturnValue(new Promise<never>(() => {})),
    stopEpisodeCandidateImages: vi.fn().mockReturnValue(stopResult),
    onProductionEvent: vi.fn(() => () => {}),
  } as unknown as StaticComicDesktopApi;
  vi.stubGlobal("window", { staticComic: boundary });

  await act(async () => root.render(createElement(CandidateWorkspaceHarness)));
  await vi.waitFor(() =>
    expect(controllerState().dataset.episodeId).toBe("episode_first"),
  );
  await act(async () => generateButton().click());
  await act(async () => stopButton().click());
  await vi.waitFor(() =>
    expect(controllerState().dataset.stopping).toBe("true"),
  );

  await act(async () =>
    root.render(
      createElement(CandidateWorkspaceHarness, {
        projectRevision: "b".repeat(64),
        selectedEpisodeId: "episode_second",
      }),
    ),
  );
  await vi.waitFor(() =>
    expect(controllerState().dataset.episodeId).toBe("episode_second"),
  );
  await act(async () =>
    root.render(
      createElement(CandidateWorkspaceHarness, {
        projectRevision: "c".repeat(64),
        selectedEpisodeId: "episode_first",
      }),
    ),
  );
  await vi.waitFor(() =>
    expect(controllerState().dataset.episodeId).toBe("episode_first"),
  );
  expect(controllerState().dataset.operation).toBe("none");
  await act(async () => generateButton().click());
  await vi.waitFor(() =>
    expect(controllerState().dataset.operation).toBe("generate"),
  );

  await act(async () =>
    resolveStop({ ok: true, value: candidateSnapshot(true) }),
  );
  await Promise.resolve();
  expect(controllerState().dataset.episodeId).toBe("episode_first");
  expect(controllerState().dataset.candidateCount).toBe("0");
  expect(controllerState().dataset.operation).toBe("generate");
});

function CandidateWorkspaceHarness({
  projectRevision = "a".repeat(64),
  selectedEpisodeId = "episode_first",
}: {
  projectRevision?: string;
  selectedEpisodeId?: string;
}) {
  const controller = useCandidateImagesWorkspace({
    projectRevision,
    selectedEpisodeId,
    onProjectStateChanged: async () => {},
  });
  const shot = controller.snapshot?.shots[0];
  return createElement(
    "div",
    null,
    createElement("button", {
      id: "generate-candidates",
      onClick: () => void controller.generate(),
    }),
    createElement("button", {
      id: "stop-candidates",
      onClick: () => void controller.stopGeneration(),
    }),
    createElement("div", {
      id: "candidate-controller-state",
      "data-candidate-count": String(shot?.candidates.length ?? 0),
      "data-selection": shot?.selection
        ? `${shot.selection.candidateId}:${shot.selection.mode}`
        : "none",
      "data-operation": controller.operation?.kind ?? "none",
      "data-stopping": String(controller.stopping),
      "data-episode-id": controller.snapshot?.episodeId ?? "none",
    }),
  );
}

function controllerState(): HTMLDivElement {
  return container.querySelector("#candidate-controller-state")!;
}

function generateButton(): HTMLButtonElement {
  return container.querySelector("#generate-candidates")!;
}

function stopButton(): HTMLButtonElement {
  return container.querySelector("#stop-candidates")!;
}

function candidateSnapshot(completed: boolean): EpisodeCandidateImagesSnapshot {
  const sha256 = "b".repeat(64);
  return {
    projectRevision: completed ? "c".repeat(64) : "a".repeat(64),
    projectImageModel: "jimeng-4.6",
    episodeId: "episode_first",
    promptManifestRevision: 3,
    candidateManifestRevision: completed ? 1 : null,
    selectionManifestRevision: completed ? 1 : null,
    status: completed ? "partial" : "not_started",
    requestedCandidates: 4,
    totalShotCount: 1,
    completedShotCount: completed ? 1 : 0,
    shots: [
      {
        shotId: "shot_first",
        prompt: "云海山门",
        negativePrompt: "模糊",
        model: "jimeng-4.6",
        sourceRatio: "9:16",
        generationInputSha256: "d".repeat(64),
        status: completed ? "partial" : "not_started",
        attempts: completed ? 1 : 0,
        candidates: completed
          ? [
              {
                id: "candidate_first_01",
                ordinal: 1,
                sha256,
                mediaType: "image/webp",
                bytes: 34,
                width: 1,
                height: 1,
              },
            ]
          : [],
        failedOrdinals: completed ? [2, 3, 4] : [],
        selection: completed
          ? {
              candidateId: "candidate_first_01",
              ordinal: 1,
              sha256,
              mode: "default",
            }
          : null,
        problem: null,
      },
    ],
    interaction: null,
  };
}
