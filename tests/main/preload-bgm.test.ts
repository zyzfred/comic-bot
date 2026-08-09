import { expect, test, vi } from "vitest";

import type { StaticComicDesktopApi } from "../../src/shared/desktop-api";
import { desktopChannels } from "../../src/shared/desktop-api";

const electronBoundary = vi.hoisted(() => ({
  exposeInMainWorld: vi.fn(),
  invoke: vi.fn(),
  on: vi.fn(),
  off: vi.fn(),
}));

vi.mock("electron", () => ({
  contextBridge: { exposeInMainWorld: electronBoundary.exposeInMainWorld },
  ipcRenderer: {
    invoke: electronBoundary.invoke,
    on: electronBoundary.on,
    off: electronBoundary.off,
  },
}));

await import("../../src/preload");

test("the preload exposes the Episode BGM workspace and opaque playback through narrow channels", async () => {
  const api = electronBoundary.exposeInMainWorld.mock.calls[0]?.[1] as
    | StaticComicDesktopApi
    | undefined;
  expect(api).toBeDefined();
  const episode = { episodeId: "episode_fixture_001" };
  const revision = {
    ...episode,
    expectedProjectRevision: "a".repeat(64),
    expectedTimelineRevision: 2,
  };
  const plan = {
    ...revision,
    plan: {
      snapToleranceFrames: 9,
      ducking: {
        enabled: true as const,
        targetGainDb: -18,
        attackFrames: 3,
        releaseFrames: 12,
      },
      clips: [],
    },
  };
  const roughMix = { ...revision, snapToleranceFrames: 9 };
  const narrationOnly = { ...revision };
  const trackAudio = {
    ...revision,
    target: { kind: "track" as const, trackId: "bgm_track_01" },
  };
  const roughMixAudio = {
    ...revision,
    target: { kind: "rough_mix" as const },
  };
  const release = {
    playbackUrl: "static-comic-media://audio/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  };

  await api!.getEpisodeBgm(episode);
  await api!.ensureEpisodeDefaultBgm(revision);
  await api!.chooseAndImportEpisodeBgm(revision);
  await api!.saveEpisodeBgmPlan(plan);
  await api!.generateEpisodeBgmRoughMix(roughMix);
  await api!.generateNarrationLedEpisodeBeatMap(narrationOnly);
  await api!.getEpisodeBgmAudio(trackAudio);
  await api!.getEpisodeBgmAudio(roughMixAudio);
  await api!.releaseEpisodeBgmAudio(release);

  expect(electronBoundary.invoke.mock.calls).toEqual([
    [desktopChannels.episodeBgm, episode],
    [desktopChannels.episodeBgmDefaultEnsure, revision],
    [desktopChannels.chooseAndImportEpisodeBgm, revision],
    [desktopChannels.episodeBgmPlanSave, plan],
    [desktopChannels.episodeBgmRoughMixGenerate, roughMix],
    [desktopChannels.episodeBgmNarrationLedGenerate, narrationOnly],
    [desktopChannels.episodeBgmAudio, trackAudio],
    [desktopChannels.episodeBgmAudio, roughMixAudio],
    [desktopChannels.episodeBgmAudioRelease, release],
  ]);
});
