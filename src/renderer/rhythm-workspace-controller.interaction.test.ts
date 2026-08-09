/** @vitest-environment happy-dom */

import { act, createElement, useCallback } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import type { EpisodeBgmWorkspaceSnapshot } from "../shared/desktop-api";
import {
  type RhythmDesktopBoundary,
  useRhythmWorkspace,
} from "./rhythm-workspace-controller";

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

test("an unrelated Project notification callback change keeps the loaded Beat Map visible", async () => {
  const getEpisodeBgm = vi
    .fn<RhythmDesktopBoundary["getEpisodeBgm"]>()
    .mockResolvedValueOnce({ ok: true, value: emptySnapshotFixture() })
    .mockImplementationOnce(() => new Promise(() => {}));
  const boundary = boundaryFixture(getEpisodeBgm);

  await act(async () =>
    root.render(
      createElement(RhythmWorkspaceHarness, {
        boundary,
        callbackVersion: 1,
        projectRevision: "a".repeat(64),
        timelineRevision: 7,
      }),
    ),
  );
  await vi.waitFor(() =>
    expect(controllerState().dataset.state).toBe("ready"),
  );

  await act(async () =>
    root.render(
      createElement(RhythmWorkspaceHarness, {
        boundary,
        callbackVersion: 2,
        projectRevision: "a".repeat(64),
        timelineRevision: 7,
      }),
    ),
  );

  expect(controllerState().dataset.state).toBe("ready");
});

test("a new Project and timeline authority loads and adopts the next Beat Map", async () => {
  const nextSnapshot = {
    ...emptySnapshotFixture(),
    projectRevision: "b".repeat(64),
    timelineRevision: 8,
  };
  const getEpisodeBgm = vi
    .fn<RhythmDesktopBoundary["getEpisodeBgm"]>()
    .mockResolvedValueOnce({ ok: true, value: emptySnapshotFixture() })
    .mockResolvedValueOnce({ ok: true, value: nextSnapshot });
  const boundary = boundaryFixture(getEpisodeBgm);

  await act(async () =>
    root.render(
      createElement(RhythmWorkspaceHarness, {
        boundary,
        callbackVersion: 1,
        projectRevision: "a".repeat(64),
        timelineRevision: 7,
      }),
    ),
  );
  await vi.waitFor(() =>
    expect(controllerState().dataset.projectRevision).toBe("a".repeat(64)),
  );

  await act(async () =>
    root.render(
      createElement(RhythmWorkspaceHarness, {
        boundary,
        callbackVersion: 1,
        projectRevision: "b".repeat(64),
        timelineRevision: 8,
      }),
    ),
  );

  await vi.waitFor(() => {
    expect(controllerState().dataset.state).toBe("ready");
    expect(controllerState().dataset.projectRevision).toBe("b".repeat(64));
    expect(controllerState().dataset.timelineRevision).toBe("8");
  });
});

function boundaryFixture(
  getEpisodeBgm: RhythmDesktopBoundary["getEpisodeBgm"],
): RhythmDesktopBoundary {
  return {
    getEpisodeBgm,
    chooseAndImportEpisodeBgm:
      vi.fn<RhythmDesktopBoundary["chooseAndImportEpisodeBgm"]>(),
    saveEpisodeBgmPlan:
      vi.fn<RhythmDesktopBoundary["saveEpisodeBgmPlan"]>(),
    generateEpisodeBgmRoughMix:
      vi.fn<RhythmDesktopBoundary["generateEpisodeBgmRoughMix"]>(),
    generateNarrationLedEpisodeBeatMap:
      vi.fn<RhythmDesktopBoundary["generateNarrationLedEpisodeBeatMap"]>(),
    getEpisodeBgmAudio:
      vi.fn<RhythmDesktopBoundary["getEpisodeBgmAudio"]>(),
    releaseEpisodeBgmAudio:
      vi.fn<RhythmDesktopBoundary["releaseEpisodeBgmAudio"]>(),
  };
}

function RhythmWorkspaceHarness({
  boundary,
  callbackVersion,
  projectRevision,
  timelineRevision,
}: {
  boundary: RhythmDesktopBoundary;
  callbackVersion: number;
  projectRevision: string;
  timelineRevision: number;
}) {
  const onProjectStateChanged = useCallback(async () => {
    void callbackVersion;
  }, [callbackVersion]);
  const controller = useRhythmWorkspace({
    episodeId: "episode_fixture",
    projectRevision,
    timelineRevision,
    boundary,
    onProjectStateChanged,
  });
  return createElement("div", {
    id: "rhythm-controller-state",
    "data-state": controller.loading
      ? "loading"
      : controller.snapshot === null
        ? "empty"
        : "ready",
    "data-project-revision": controller.snapshot?.projectRevision ?? "",
    "data-timeline-revision": String(
      controller.snapshot?.timelineRevision ?? "",
    ),
  });
}

function controllerState(): HTMLDivElement {
  return container.querySelector("#rhythm-controller-state")!;
}

function emptySnapshotFixture(): EpisodeBgmWorkspaceSnapshot {
  return {
    projectRevision: "a".repeat(64),
    timelineRevision: 7,
    episodeId: "episode_fixture",
    status: "empty",
    fps: 30,
    snapToleranceFrames: 9,
    ducking: {
      enabled: true,
      targetGainDb: -16,
      attackFrames: 6,
      releaseFrames: 12,
    },
    tracks: [],
    clips: [],
    roughMix: null,
    problem: null,
  };
}
