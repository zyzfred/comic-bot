import { expect, test, vi } from "vitest";

import type { EpisodeBgmWorkspaceSnapshot } from "../shared/desktop-api";
import {
  RhythmAudioGrantLoader,
  addRhythmTrackClip,
  changeRhythmClip,
  changeRhythmDucking,
  changeRhythmSnapTolerance,
  executeRhythmImport,
  executeRhythmGeneration,
  ensureDefaultRhythmTrack,
  generateNarrationLedRhythmBeatMap,
  generateRhythmRoughMix,
  importRhythmTrack,
  isRhythmOperationContextCurrent,
  moveRhythmClip,
  reconcileRhythmAuthorityUpdate,
  removeRhythmClip,
  rhythmImportAuthority,
  rhythmProblemAfterImport,
  rhythmPlanFromSnapshot,
  rhythmPresentationSnapshot,
  saveRhythmPlan,
} from "./rhythm-workspace-controller";

const projectRevision = "a".repeat(64);

test("空白节拍工作区仅请求一次内置默认音乐", async () => {
  const ensureEpisodeDefaultBgm = vi.fn().mockResolvedValue({
    ok: true,
    value: { status: "selected" },
  });
  const empty = {
    ...snapshotFixture(),
    status: "empty" as const,
    tracks: [],
    clips: [],
  };

  await ensureDefaultRhythmTrack({ ensureEpisodeDefaultBgm }, empty);
  await ensureDefaultRhythmTrack(
    { ensureEpisodeDefaultBgm },
    snapshotFixture(),
  );

  expect(ensureEpisodeDefaultBgm).toHaveBeenCalledTimes(1);
  expect(ensureEpisodeDefaultBgm).toHaveBeenCalledWith({
    episodeId: "episode_fixture",
    expectedProjectRevision: projectRevision,
    expectedTimelineRevision: 7,
  });
});

test("节拍快照读取失败时保留分集时间线的重新导入权威", () => {
  expect(
    rhythmImportAuthority(null, {
      episodeId: "episode_fixture",
      projectRevision,
      timelineRevision: 7,
    }),
  ).toEqual({
    episodeId: "episode_fixture",
    projectRevision,
    timelineRevision: 7,
  });
  expect(
    rhythmImportAuthority(null, {
      episodeId: null,
      projectRevision,
      timelineRevision: null,
    }),
  ).toBeNull();
});

test("无音乐时仅提交旁白节拍分析，不提交音乐计划或粗剪请求", async () => {
  const generateNarrationLedEpisodeBeatMap = vi.fn().mockResolvedValue({
    ok: true,
    value: { status: "ready" },
  });

  await generateNarrationLedRhythmBeatMap(
    { generateNarrationLedEpisodeBeatMap },
    {
      episodeId: "episode_fixture",
      projectRevision,
      timelineRevision: 7,
    },
  );

  expect(generateNarrationLedEpisodeBeatMap).toHaveBeenCalledWith({
    episodeId: "episode_fixture",
    expectedProjectRevision: projectRevision,
    expectedTimelineRevision: 7,
  });
});

function snapshotFixture(): EpisodeBgmWorkspaceSnapshot {
  return {
    projectRevision,
    timelineRevision: 7,
    episodeId: "episode_fixture",
    status: "selected",
    fps: 30,
    snapToleranceFrames: 9,
    ducking: {
      enabled: true,
      targetGainDb: -16,
      attackFrames: 6,
      releaseFrames: 12,
    },
    tracks: [
      {
        trackId: "bgm_track_01",
        originalFilename: "山雨.wav",
        mediaType: "audio/wav",
        durationFrames: 9_000,
        sampleRateHz: 48_000,
        channels: 2,
        bpm: 96,
        integratedLoudnessLufs: -18,
        waveform: [0.1, 0.4, 0.8, 0.3],
        beats: [{ frame: 0, strength: 1, kind: "downbeat" }],
        sections: [
          { startFrame: 0, endFrame: 9_000, energy: 0.5, label: "full" },
        ],
      },
      {
        trackId: "bgm_track_02",
        originalFilename: "远山.wav",
        mediaType: "audio/wav",
        durationFrames: 6_000,
        sampleRateHz: 48_000,
        channels: 2,
        bpm: 112,
        integratedLoudnessLufs: -20,
        waveform: [0.2, 0.6, 0.9, 0.4],
        beats: [{ frame: 0, strength: 1, kind: "downbeat" }],
        sections: [
          { startFrame: 0, endFrame: 6_000, energy: 0.7, label: "full" },
        ],
      },
    ],
    clips: [
      {
        id: "clip_first",
        trackId: "bgm_track_01",
        timelineStartFrame: 0,
        timelineEndFrame: 4_500,
        sourceStartFrame: 0,
        sourceEndFrame: 4_500,
        gainDb: -4,
        loop: false,
      },
      {
        id: "clip_second",
        trackId: "bgm_track_02",
        timelineStartFrame: 4_500,
        timelineEndFrame: 9_000,
        sourceStartFrame: 0,
        sourceEndFrame: 4_500,
        gainDb: -6,
        loop: false,
      },
    ],
    roughMix: null,
    problem: null,
  };
}

test("轨道编辑作为一份有界计划原子保存", async () => {
  const snapshot = snapshotFixture();
  let plan = rhythmPlanFromSnapshot(snapshot);
  plan = moveRhythmClip(plan, "clip_second", "earlier");
  plan = changeRhythmClip(snapshot, plan, "clip_second", {
    sourceStartFrame: 300,
    sourceEndFrame: 3_900,
    timelineStartFrame: 0,
    timelineEndFrame: 4_500,
    gainDb: -3.5,
    loop: true,
    fadeInFrames: 15,
    fadeOutFrames: 30,
  });
  plan = changeRhythmDucking(plan, {
    targetGainDb: -20,
    attackFrames: 9,
    releaseFrames: 18,
  });
  plan = changeRhythmSnapTolerance(plan, 900);
  plan = removeRhythmClip(plan, "clip_first");

  const savedSnapshot = { ...snapshot, projectRevision: "d".repeat(64) };
  const saveEpisodeBgmPlan = vi.fn().mockResolvedValue({
    ok: true,
    value: savedSnapshot,
  });

  await expect(
    saveRhythmPlan({ saveEpisodeBgmPlan }, snapshot, plan),
  ).resolves.toEqual({ ok: true, value: savedSnapshot });
  expect(saveEpisodeBgmPlan).toHaveBeenCalledWith({
    episodeId: "episode_fixture",
    expectedProjectRevision: projectRevision,
    expectedTimelineRevision: 7,
    plan: {
      snapToleranceFrames: 90,
      ducking: {
        enabled: true,
        targetGainDb: -20,
        attackFrames: 9,
        releaseFrames: 18,
      },
      clips: [
        {
          id: "clip_second",
          trackId: "bgm_track_02",
          timelineStartFrame: 0,
          timelineEndFrame: 4_500,
          sourceStartFrame: 300,
          sourceEndFrame: 3_900,
          gainDb: -3.5,
          loop: true,
          fadeInFrames: 15,
          fadeOutFrames: 30,
        },
      ],
    },
  });
});

test("试听绑定当前工作区修订并释放被替换与卸载的每个授权", async () => {
  const getAudio = vi
    .fn()
    .mockResolvedValueOnce({
      ok: true,
      value: {
        mediaType: "audio/wav",
        playbackUrl:
          "static-comic-media://audio/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        byteLength: 64,
      },
    })
    .mockResolvedValueOnce({
      ok: true,
      value: {
        mediaType: "audio/wav",
        playbackUrl:
          "static-comic-media://audio/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        byteLength: 64,
      },
    });
  const releaseAudio = vi.fn().mockResolvedValue({ ok: true, value: null });
  const presented: Array<string | null> = [];
  const loader = new RhythmAudioGrantLoader({
    getAudio,
    releaseAudio,
    presentUrl: (url) => presented.push(url),
    resetAudition: vi.fn(),
    reportProblem: vi.fn(),
  });

  await loader.load(
    snapshotFixture(),
    { kind: "track", trackId: "bgm_track_01" },
    () => true,
  );
  await loader.load(
    snapshotFixture(),
    { kind: "track", trackId: "bgm_track_02" },
    () => true,
  );

  expect(getAudio).toHaveBeenNthCalledWith(1, {
    episodeId: "episode_fixture",
    expectedProjectRevision: projectRevision,
    expectedTimelineRevision: 7,
    target: { kind: "track", trackId: "bgm_track_01" },
  });
  expect(presented.at(-1)).toBe(
    "static-comic-media://audio/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  );
  expect(releaseAudio).toHaveBeenCalledWith({
    playbackUrl: "static-comic-media://audio/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  });
  loader.dispose();
  expect(releaseAudio).toHaveBeenLastCalledWith({
    playbackUrl: "static-comic-media://audio/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  });
  expect(JSON.stringify(presented)).not.toContain(".staticcomic");
});

test("工作区修订变化后晚到的试听授权立即释放", async () => {
  let resolveAudio!: (value: {
    ok: true;
    value: {
      mediaType: "audio/wav";
      playbackUrl: string;
      byteLength: number;
    };
  }) => void;
  const getAudio = vi.fn().mockReturnValue(
    new Promise((resolve) => {
      resolveAudio = resolve;
    }),
  );
  const releaseAudio = vi.fn().mockResolvedValue({ ok: true, value: null });
  const presented: Array<string | null> = [];
  const loader = new RhythmAudioGrantLoader({
    getAudio,
    releaseAudio,
    presentUrl: (url) => presented.push(url),
    resetAudition: vi.fn(),
    reportProblem: vi.fn(),
  });
  const started = snapshotFixture();
  const startedContext = {
    episodeId: started.episodeId,
    projectRevision: started.projectRevision,
    timelineRevision: started.timelineRevision,
    requestId: 1,
  };
  let currentContext = startedContext;

  const pending = loader.load(
    started,
    { kind: "track", trackId: "bgm_track_01" },
    () => isRhythmOperationContextCurrent(startedContext, currentContext),
  );
  currentContext = { ...startedContext, projectRevision: "f".repeat(64) };
  resolveAudio({
    ok: true,
    value: {
      mediaType: "audio/wav",
      playbackUrl:
        "static-comic-media://audio/cccccccccccccccccccccccccccccccc",
      byteLength: 64,
    },
  });
  await pending;

  expect(presented).toEqual([]);
  expect(releaseAudio).toHaveBeenCalledWith({
    playbackUrl: "static-comic-media://audio/cccccccccccccccccccccccccccccccc",
  });
});

test("试听授权失败原子复位并允许下一次点击直接重试", async () => {
  const getAudio = vi
    .fn()
    .mockResolvedValueOnce({
      ok: false,
      problem: { code: "bgm.audio_unavailable" },
    })
    .mockResolvedValueOnce({
      ok: true,
      value: {
        mediaType: "audio/wav",
        playbackUrl:
          "static-comic-media://audio/dddddddddddddddddddddddddddddddd",
        byteLength: 64,
      },
    });
  let targetKey: string | null = null;
  let auditioningTrackId: string | null = null;
  let auditioningRoughMix = false;
  let auditionUrl: string | null = null;
  const loader = new RhythmAudioGrantLoader({
    getAudio,
    releaseAudio: vi.fn().mockResolvedValue({ ok: true, value: null }),
    presentUrl: (url) => {
      auditionUrl = url;
    },
    resetAudition: () => {
      targetKey = null;
      auditioningTrackId = null;
      auditioningRoughMix = false;
      auditionUrl = null;
    },
    reportProblem: vi.fn(),
  });
  const attempt = async () => {
    if (targetKey === "track:bgm_track_01") {
      targetKey = null;
      auditioningTrackId = null;
      return;
    }
    targetKey = "track:bgm_track_01";
    auditioningTrackId = "bgm_track_01";
    await loader.load(
      snapshotFixture(),
      { kind: "track", trackId: "bgm_track_01" },
      () => targetKey === "track:bgm_track_01",
    );
  };

  await attempt();
  expect({ targetKey, auditioningTrackId, auditioningRoughMix, auditionUrl }).toEqual({
    targetKey: null,
    auditioningTrackId: null,
    auditioningRoughMix: false,
    auditionUrl: null,
  });

  await attempt();
  expect(getAudio).toHaveBeenCalledTimes(2);
  expect(auditionUrl).toBe(
    "static-comic-media://audio/dddddddddddddddddddddddddddddddd",
  );
});

test("导入与粗剪命令锁定当前项目和时间线修订", async () => {
  const snapshot = snapshotFixture();
  const chooseAndImportEpisodeBgm = vi.fn().mockResolvedValue({
    ok: true,
    value: snapshot,
  });
  const generated = {
    ...snapshot,
    projectRevision: "e".repeat(64),
    status: "ready" as const,
  };
  const generateEpisodeBgmRoughMix = vi.fn().mockResolvedValue({
    ok: true,
    value: generated,
  });

  await expect(
    importRhythmTrack({ chooseAndImportEpisodeBgm }, snapshot),
  ).resolves.toEqual({ ok: true, value: snapshot });
  await expect(
    generateRhythmRoughMix({ generateEpisodeBgmRoughMix }, snapshot),
  ).resolves.toEqual({ ok: true, value: generated });
  expect(chooseAndImportEpisodeBgm).toHaveBeenCalledWith({
    episodeId: "episode_fixture",
    expectedProjectRevision: projectRevision,
    expectedTimelineRevision: 7,
  });
  expect(generateEpisodeBgmRoughMix).toHaveBeenCalledWith({
    episodeId: "episode_fixture",
    expectedProjectRevision: projectRevision,
    expectedTimelineRevision: 7,
    snapToleranceFrames: 9,
  });
});

test("未保存计划落盘后即使粗剪失败也广播新的项目修订", async () => {
  const authority = snapshotFixture();
  const saved = {
    ...authority,
    projectRevision: "d".repeat(64),
    snapToleranceFrames: 12,
  };
  const saveEpisodeBgmPlan = vi.fn().mockResolvedValue({
    ok: true,
    value: saved,
  });
  const generateEpisodeBgmRoughMix = vi.fn().mockResolvedValue({
    ok: false,
    problem: { code: "bgm.rough_mix_failed", retryable: true },
  });
  const commit = vi.fn();
  const notifyProjectStateChanged = vi.fn().mockResolvedValue(undefined);

  await expect(executeRhythmGeneration(
    { saveEpisodeBgmPlan, generateEpisodeBgmRoughMix },
    authority,
    changeRhythmSnapTolerance(rhythmPlanFromSnapshot(authority), 12),
    true,
    {
      isCurrent: () => true,
      commit,
      notifyProjectStateChanged,
    },
  )).resolves.toEqual({
    ok: false,
    problem: { code: "bgm.rough_mix_failed", retryable: true },
  });
  expect(commit).toHaveBeenCalledOnce();
  expect(commit).toHaveBeenCalledWith(saved);
  expect(notifyProjectStateChanged).toHaveBeenCalledTimes(2);
  expect(generateEpisodeBgmRoughMix).toHaveBeenCalledWith({
    episodeId: authority.episodeId,
    expectedProjectRevision: saved.projectRevision,
    expectedTimelineRevision: saved.timelineRevision,
    snapToleranceFrames: saved.snapToleranceFrames,
  });
});

test("干净计划的粗剪失败也刷新全局生产阶段状态", async () => {
  const authority = snapshotFixture();
  const notifyProjectStateChanged = vi.fn().mockResolvedValue(undefined);
  const commit = vi.fn();

  await expect(executeRhythmGeneration(
    {
      saveEpisodeBgmPlan: vi.fn(),
      generateEpisodeBgmRoughMix: vi.fn().mockResolvedValue({
        ok: false,
        problem: { code: "bgm.mix_failed", retryable: true },
      }),
    },
    authority,
    rhythmPlanFromSnapshot(authority),
    false,
    {
      isCurrent: () => true,
      commit,
      notifyProjectStateChanged,
    },
  )).resolves.toMatchObject({
    ok: false,
    problem: { code: "bgm.mix_failed" },
  });
  expect(commit).not.toHaveBeenCalled();
  expect(notifyProjectStateChanged).toHaveBeenCalledOnce();
});

test("未保存调整时导入边界不打开选择器", async () => {
  const chooseAndImportEpisodeBgm = vi.fn();

  await expect(
    importRhythmTrack(
      { chooseAndImportEpisodeBgm },
      snapshotFixture(),
      true,
    ),
  ).resolves.toBeNull();
  expect(chooseAndImportEpisodeBgm).not.toHaveBeenCalled();
});

test("配乐分析失败后刷新全局生产阶段状态", async () => {
  const authority = snapshotFixture();
  const commit = vi.fn();
  const notifyProjectStateChanged = vi.fn().mockResolvedValue(undefined);

  await expect(executeRhythmImport(
    {
      chooseAndImportEpisodeBgm: vi.fn().mockResolvedValue({
        ok: false,
        problem: { code: "bgm.analysis_failed", retryable: true },
      }),
    },
    authority,
    false,
    {
      isCurrent: () => true,
      commit,
      notifyProjectStateChanged,
    },
  )).resolves.toMatchObject({
    ok: false,
    problem: { code: "bgm.analysis_failed" },
  });
  expect(commit).not.toHaveBeenCalled();
  expect(notifyProjectStateChanged).toHaveBeenCalledOnce();
});

test("取消重新导入后保留原有可恢复问题", () => {
  expect(
    rhythmProblemAfterImport("bgm.tools_missing", {
      ok: true,
      value: null,
    }),
  ).toBe("bgm.tools_missing");
});

test("库内音乐可重新加入为稳定且有界的默认轨道", () => {
  const snapshot = snapshotFixture();
  const emptyPlan = { ...rhythmPlanFromSnapshot(snapshot), clips: [] };

  const first = addRhythmTrackClip(
    snapshot,
    emptyPlan,
    "bgm_track_02",
    9_000,
  );
  expect(first.clips).toEqual([
    {
      id: "bgm_clip_track_02",
      trackId: "bgm_track_02",
      timelineStartFrame: 0,
      timelineEndFrame: 9_000,
      sourceStartFrame: 0,
      sourceEndFrame: 6_000,
      gainDb: -12,
      loop: true,
      fadeInFrames: 30,
      fadeOutFrames: 30,
    },
  ]);
  expect(
    addRhythmTrackClip(snapshot, first, "bgm_track_02", 9_000),
  ).toEqual(first);
});

test("迟到的节拍操作不能替换另一集或新修订的界面", () => {
  const started = {
    episodeId: "episode_first",
    projectRevision: "a".repeat(64),
    timelineRevision: 2,
    requestId: 4,
  };

  expect(isRhythmOperationContextCurrent(started, started)).toBe(true);
  expect(
    isRhythmOperationContextCurrent(started, {
      ...started,
      episodeId: "episode_second",
    }),
  ).toBe(false);
  expect(
    isRhythmOperationContextCurrent(started, {
      ...started,
      projectRevision: "b".repeat(64),
    }),
  ).toBe(false);
  expect(
    isRhythmOperationContextCurrent(started, {
      ...started,
      timelineRevision: 3,
    }),
  ).toBe(false);
  expect(
    isRhythmOperationContextCurrent(started, {
      ...started,
      requestId: 5,
    }),
  ).toBe(false);
});

test("未保存调整立即呈现且不继续声称旧粗剪有效", () => {
  const snapshot = {
    ...snapshotFixture(),
    roughMix: {
      mediaType: "audio/wav" as const,
      durationFrames: 9_000,
      sampleRateHz: 48_000,
      channels: 2,
      integratedLoudnessLufs: -15,
    },
  };
  const plan = changeRhythmClip(
    snapshot,
    rhythmPlanFromSnapshot(snapshot),
    "clip_first",
    { gainDb: -8 },
  );

  const presentation = rhythmPresentationSnapshot(snapshot, plan);
  expect(presentation.roughMix).toBeNull();
  expect(presentation.clips[0]).toMatchObject({
    id: "clip_first",
    gainDb: -8,
  });
  expect(presentation.clips).toHaveLength(2);
  expect(snapshot.roughMix).not.toBeNull();
  expect(snapshot.clips[0]?.gainDb).toBe(-4);
});

test("无关工作区推进项目修订时保留并重基未保存配乐计划", () => {
  const authority = snapshotFixture();
  const localPlan = changeRhythmClip(
    authority,
    rhythmPlanFromSnapshot(authority),
    "clip_first",
    { gainDb: -9 },
  );
  const refreshed = {
    ...authority,
    projectRevision: "f".repeat(64),
  };

  expect(reconcileRhythmAuthorityUpdate(
    authority,
    localPlan,
    refreshed,
  )).toEqual({
    authority: refreshed,
    plan: localPlan,
    problemCode: null,
  });
});

test("外部配乐 lineage 改变时保留本地计划并显式报告冲突", () => {
  const authority = snapshotFixture();
  const localPlan = changeRhythmClip(
    authority,
    rhythmPlanFromSnapshot(authority),
    "clip_first",
    { gainDb: -9 },
  );
  const refreshed = {
    ...authority,
    projectRevision: "f".repeat(64),
    clips: authority.clips.map((clip) =>
      clip.id === "clip_first" ? { ...clip, gainDb: -11 } : clip,
    ),
  };

  expect(reconcileRhythmAuthorityUpdate(
    authority,
    localPlan,
    refreshed,
  )).toEqual({
    authority,
    plan: localPlan,
    problemCode: "bgm.plan_conflict",
  });
});

test("未循环轨道的时间线时长不超过裁剪后的源时长", () => {
  const snapshot = snapshotFixture();
  const plan = changeRhythmClip(
    snapshot,
    rhythmPlanFromSnapshot(snapshot),
    "clip_first",
    {
      sourceStartFrame: 300,
      sourceEndFrame: 900,
      timelineStartFrame: 120,
      timelineEndFrame: 1_200,
      loop: false,
    },
  );

  expect(plan.clips[0]).toMatchObject({
    sourceStartFrame: 300,
    sourceEndFrame: 900,
    timelineStartFrame: 120,
    timelineEndFrame: 720,
    loop: false,
  });
});

test("循环轨道的结束帧不超过分集时长", () => {
  const snapshot = snapshotFixture();
  const plan = changeRhythmClip(
    snapshot,
    rhythmPlanFromSnapshot(snapshot),
    "clip_first",
    {
      timelineStartFrame: 8_990,
      timelineEndFrame: 99_999,
      loop: true,
    },
    9_000,
  );

  expect(plan.clips[0]).toMatchObject({
    timelineStartFrame: 8_990,
    timelineEndFrame: 9_000,
    loop: true,
  });
});
