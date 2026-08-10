/** @vitest-environment happy-dom */

import { act, createElement, useCallback, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import type {
  EpisodeBgmMixPlan,
  EpisodeBgmWorkspaceSnapshot,
  StaticComicDesktopApi,
} from "../shared/desktop-api";
import {
  type RhythmDesktopBoundary,
  useRhythmWorkspace,
} from "./rhythm-workspace-controller";
import { rhythmWorkspaceSnapshotFixture } from "./rhythm-workspace.test-fixtures";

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

test("two consecutive saves use the latest returned Project revision and plan", async () => {
  const firstRevision = "a".repeat(64);
  const secondRevision = "b".repeat(64);
  const thirdRevision = "c".repeat(64);
  let authoritative = rhythmWorkspaceSnapshotFixture({
    projectRevision: firstRevision,
    firstClipGainDb: -4,
    trackCount: 1,
  });
  const saveEpisodeBgmPlan = vi.fn(
    async (request: Parameters<StaticComicDesktopApi["saveEpisodeBgmPlan"]>[0]) => {
      const revision =
        saveEpisodeBgmPlan.mock.calls.length === 1
          ? secondRevision
          : thirdRevision;
      authoritative = snapshotFromPlan(authoritative, request.plan, revision);
      return { ok: true as const, value: authoritative };
    },
  );
  const boundary = {
    ...boundaryFixture(
      vi.fn(async () => ({ ok: true as const, value: authoritative })),
    ),
    saveEpisodeBgmPlan,
  };

  await act(async () =>
    root.render(
      createElement(RepeatSaveHarness, {
        boundary,
        currentAuthority: () => authoritative,
      }),
    ),
  );
  await vi.waitFor(() =>
    expect(repeatSaveState().dataset.revision).toBe(firstRevision),
  );

  await act(async () => repeatSaveButton("first-adjustment").click());
  await act(async () => repeatSaveButton("save-plan").click());
  await vi.waitFor(() =>
    expect(repeatSaveState().dataset.revision).toBe(secondRevision),
  );

  await act(async () => repeatSaveButton("second-adjustment").click());
  await act(async () => repeatSaveButton("save-plan").click());
  await vi.waitFor(() => {
    expect(saveEpisodeBgmPlan).toHaveBeenCalledTimes(2);
    expect(repeatSaveState().dataset.revision).toBe(thirdRevision);
    expect(repeatSaveState().dataset.gainDb).toBe("-11");
    expect(repeatSaveState().dataset.planDirty).toBe("false");
  });

  expect(saveEpisodeBgmPlan).toHaveBeenNthCalledWith(
    1,
    expect.objectContaining({
      expectedProjectRevision: firstRevision,
      plan: expect.objectContaining({
        clips: [expect.objectContaining({ gainDb: -8 })],
      }),
    }),
  );
  expect(saveEpisodeBgmPlan).toHaveBeenNthCalledWith(
    2,
    expect.objectContaining({
      expectedProjectRevision: secondRevision,
      plan: expect.objectContaining({
        clips: [expect.objectContaining({ gainDb: -11 })],
      }),
    }),
  );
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

function RepeatSaveHarness({
  boundary,
  currentAuthority,
}: {
  boundary: RhythmDesktopBoundary;
  currentAuthority(): EpisodeBgmWorkspaceSnapshot;
}) {
  const [projectRevision, setProjectRevision] = useState("a".repeat(64));
  const notifyProjectStateChanged = useCallback(async () => {
    setProjectRevision(currentAuthority().projectRevision);
  }, [currentAuthority]);
  const controller = useRhythmWorkspace({
    episodeId: "episode_fixture",
    projectRevision,
    timelineRevision: 7,
    timelineDurationFrames: 9_000,
    boundary,
    onProjectStateChanged: notifyProjectStateChanged,
  });
  return createElement(
    "div",
    {
      id: "repeat-save-state",
      "data-revision": controller.snapshot?.projectRevision ?? "",
      "data-gain-db": String(controller.snapshot?.clips[0]?.gainDb ?? ""),
      "data-plan-dirty": String(controller.planDirty),
    },
    createElement(
      "button",
      {
        id: "first-adjustment",
        onClick: () => controller.changeClip("clip_first", { gainDb: -8 }),
      },
      "first adjustment",
    ),
    createElement(
      "button",
      {
        id: "second-adjustment",
        onClick: () => controller.changeClip("clip_first", { gainDb: -11 }),
      },
      "second adjustment",
    ),
    createElement(
      "button",
      { id: "save-plan", onClick: () => void controller.savePlan() },
      "save",
    ),
  );
}

function repeatSaveState(): HTMLDivElement {
  return container.querySelector("#repeat-save-state")!;
}

function repeatSaveButton(id: string): HTMLButtonElement {
  return container.querySelector(`#${id}`)!;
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

function snapshotFromPlan(
  previous: EpisodeBgmWorkspaceSnapshot,
  plan: EpisodeBgmMixPlan,
  projectRevision: string,
): EpisodeBgmWorkspaceSnapshot {
  return {
    ...previous,
    projectRevision,
    snapToleranceFrames: plan.snapToleranceFrames,
    ducking: { ...plan.ducking },
    clips: plan.clips.map((clip) => ({ ...clip })),
  };
}
