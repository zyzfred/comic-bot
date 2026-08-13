import {
  createElement,
  isValidElement,
  type ReactElement,
  type ReactNode,
} from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";

import type { EpisodeBgmWorkspaceSnapshot } from "../shared/desktop-api";
import {
  RhythmInspector,
  RhythmWorkspace,
  type RhythmWorkspaceProps,
  rhythmProblemPresentation,
  rhythmTimelineBeats,
  rhythmTimelineSections,
  rhythmTimelineWaveform,
  sampleRhythmItems,
} from "./rhythm-workspace";

function reactText(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map(reactText).join("");
  }
  return isValidElement<{ children?: ReactNode }>(node)
    ? reactText(node.props.children)
    : "";
}

function findButton(
  node: ReactNode,
  label: string,
): ReactElement<{
  children?: ReactNode;
  disabled?: boolean;
  onClick?: () => void;
}> | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findButton(child, label);
      if (found !== null) {
        return found;
      }
    }
    return null;
  }
  if (!isValidElement<{ children?: ReactNode; onClick?: () => void }>(node)) {
    return null;
  }
  if (node.type === "button" && reactText(node.props.children) === label) {
    return node;
  }
  return findButton(node.props.children, label);
}

test("未保存调整时所有导入与重新导入入口均不可用", () => {
  const workspace = RhythmWorkspace({
    snapshot: { ...snapshot, status: "empty", tracks: [], clips: [] },
    episodeOptions: [{ id: "episode_fixture_001", label: "第 01 集" }],
    selectedEpisodeId: "episode_fixture_001",
    narrationSegments: [],
    selectedClipId: null,
    auditioningTrackId: null,
    auditioningRoughMix: false,
    auditionUrl: null,
    loading: false,
    importing: false,
    saving: false,
    generating: false,
    planDirty: true,
    problemCode: "bgm.analysis_failed",
    onImport: vi.fn(),
    onSelectEpisode: vi.fn(),
    onReload: vi.fn(),
    onSelectClip: vi.fn(),
    onMoveClip: vi.fn(),
    onRemoveClip: vi.fn(),
    onChangeClip: vi.fn(),
    onChangeDucking: vi.fn(),
    onChangeSnapTolerance: vi.fn(),
    onAudition: vi.fn(),
    onAuditionRoughMix: vi.fn(),
    onStopAudition: vi.fn(),
    onSavePlan: vi.fn(),
    onGenerate: vi.fn(),
  });

  expect(findButtons(workspace, "导入音乐…")).toHaveLength(2);
  expect(
    findButtons(workspace, "导入音乐…").every(
      ({ props }) => props.disabled === true,
    ),
  ).toBe(true);
  expect(findButton(workspace, "重新导入配乐")?.props.disabled).toBe(true);
});

function findButtons(
  node: ReactNode,
  label: string,
): Array<ReactElement<{ children?: ReactNode; disabled?: boolean }>> {
  if (Array.isArray(node)) {
    return node.flatMap((child) => findButtons(child, label));
  }
  if (!isValidElement<{ children?: ReactNode; disabled?: boolean }>(node)) {
    return [];
  }
  const current =
    node.type === "button" && reactText(node.props.children) === label
      ? [node]
      : [];
  return [...current, ...findButtons(node.props.children, label)];
}

function findButtonsContaining(
  node: ReactNode,
  label: string,
): Array<ReactElement<{ children?: ReactNode; disabled?: boolean }>> {
  if (Array.isArray(node)) {
    return node.flatMap((child) => findButtonsContaining(child, label));
  }
  if (!isValidElement<{ children?: ReactNode; disabled?: boolean }>(node)) {
    return [];
  }
  const current =
    node.type === "button" && reactText(node.props.children).includes(label)
      ? [node]
      : [];
  return [
    ...current,
    ...findButtonsContaining(node.props.children, label),
  ];
}

function findElements(
  node: ReactNode,
  type: string,
): Array<ReactElement<{ children?: ReactNode; disabled?: boolean }>> {
  if (Array.isArray(node)) {
    return node.flatMap((child) => findElements(child, type));
  }
  if (!isValidElement<{ children?: ReactNode; disabled?: boolean }>(node)) {
    return [];
  }
  const current = node.type === type ? [node] : [];
  return [...current, ...findElements(node.props.children, type)];
}

function findSelect(
  node: ReactNode,
  label: string,
): ReactElement<{
  "aria-label"?: string;
  children?: ReactNode;
  disabled?: boolean;
}> | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findSelect(child, label);
      if (found !== null) {
        return found;
      }
    }
    return null;
  }
  if (
    !isValidElement<{
      "aria-label"?: string;
      children?: ReactNode;
      disabled?: boolean;
    }>(node)
  ) {
    return null;
  }
  if (node.type === "select" && node.props["aria-label"] === label) {
    return node;
  }
  return findSelect(node.props.children, label);
}

const snapshot: EpisodeBgmWorkspaceSnapshot = {
  projectRevision: "a".repeat(64),
  timelineRevision: 3,
  episodeId: "episode_fixture_001",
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
      waveform: [0.11, 0.91, 0.23, 0.77],
      beats: [
        { frame: 0, strength: 1, kind: "downbeat" },
        { frame: 19, strength: 0.7, kind: "beat" },
        { frame: 38, strength: 0.75, kind: "beat" },
      ],
      sections: [
        { startFrame: 0, endFrame: 4_500, energy: 0.35, label: "intro" },
        { startFrame: 4_500, endFrame: 9_000, energy: 0.82, label: "lift" },
      ],
    },
  ],
  clips: [
    {
      id: "clip_rain",
      trackId: "bgm_track_01",
      timelineStartFrame: 0,
      timelineEndFrame: 9_000,
      sourceStartFrame: 0,
      sourceEndFrame: 9_000,
      gainDb: -4,
      loop: true,
      fadeInFrames: 15,
      fadeOutFrames: 30,
    },
  ],
  roughMix: null,
  problem: null,
};

test("同一分集后台刷新保留工作区，切换分集仍显示加载态", () => {
  const props: RhythmWorkspaceProps = {
    snapshot,
    episodeOptions: [
      { id: "episode_fixture_001", label: "第 01 集" },
      { id: "episode_fixture_002", label: "第 02 集" },
    ],
    selectedEpisodeId: "episode_fixture_001",
    narrationSegments: [],
    selectedClipId: "clip_rain",
    auditioningTrackId: null,
    auditioningRoughMix: false,
    auditionUrl: null,
    loading: true,
    importing: false,
    saving: false,
    generating: false,
    planDirty: false,
    problemCode: null,
    onImport: vi.fn(),
    onSelectEpisode: vi.fn(),
    onReload: vi.fn(),
    onSelectClip: vi.fn(),
    onMoveClip: vi.fn(),
    onRemoveClip: vi.fn(),
    onChangeClip: vi.fn(),
    onChangeDucking: vi.fn(),
    onChangeSnapTolerance: vi.fn(),
    onAudition: vi.fn(),
    onAuditionRoughMix: vi.fn(),
    onStopAudition: vi.fn(),
    onSavePlan: vi.fn(),
    onGenerate: vi.fn(),
  };

  const refreshingMarkup = renderToStaticMarkup(
    createElement(RhythmWorkspace, props),
  );
  expect(refreshingMarkup).toContain("rhythm-workspace-grid");
  expect(refreshingMarkup).not.toContain('class="rhythm-loading"');
  expect(findButton(RhythmWorkspace(props), "保存调整")?.props.disabled).toBe(
    true,
  );

  const switchingMarkup = renderToStaticMarkup(
    createElement(RhythmWorkspace, {
      ...props,
      selectedEpisodeId: "episode_fixture_002",
      loading: false,
    }),
  );
  expect(switchingMarkup).toContain('class="rhythm-loading"');
  expect(switchingMarkup).not.toContain("rhythm-workspace-grid");
});

test("未保存调整时分集选择仍可进入确认流程", () => {
  const workspace = RhythmWorkspace({
    snapshot,
    episodeOptions: [
      { id: "episode_fixture_001", label: "第 01 集" },
      { id: "episode_fixture_002", label: "第 02 集" },
    ],
    selectedEpisodeId: "episode_fixture_001",
    narrationSegments: [],
    selectedClipId: "clip_rain",
    auditioningTrackId: null,
    auditioningRoughMix: false,
    auditionUrl: null,
    loading: false,
    importing: false,
    saving: false,
    generating: false,
    planDirty: true,
    problemCode: null,
    onImport: vi.fn(),
    onSelectEpisode: vi.fn(),
    onReload: vi.fn(),
    onSelectClip: vi.fn(),
    onMoveClip: vi.fn(),
    onRemoveClip: vi.fn(),
    onChangeClip: vi.fn(),
    onChangeDucking: vi.fn(),
    onChangeSnapTolerance: vi.fn(),
    onAudition: vi.fn(),
    onAuditionRoughMix: vi.fn(),
    onStopAudition: vi.fn(),
    onSavePlan: vi.fn(),
    onGenerate: vi.fn(),
  });

  expect(findSelect(workspace, "当前分集")?.props.disabled).not.toBe(true);
});

test("导入期间检查器禁用编辑，避免静默忽略用户调整", () => {
  const markup = renderToStaticMarkup(
    createElement(RhythmWorkspace, {
      snapshot,
      episodeOptions: [{ id: "episode_fixture_001", label: "第 01 集" }],
      selectedEpisodeId: "episode_fixture_001",
      narrationSegments: [],
      timelineDurationFrames: 9_000,
      selectedClipId: "clip_rain",
      auditioningTrackId: null,
      auditioningRoughMix: false,
      auditionUrl: null,
      loading: false,
      importing: true,
      saving: false,
      generating: false,
      planDirty: false,
      problemCode: null,
      onImport: vi.fn(),
      onSelectEpisode: vi.fn(),
      onReload: vi.fn(),
      onSelectClip: vi.fn(),
      onMoveClip: vi.fn(),
      onRemoveClip: vi.fn(),
      onChangeClip: vi.fn(),
      onChangeDucking: vi.fn(),
      onChangeSnapTolerance: vi.fn(),
      onAudition: vi.fn(),
      onAuditionRoughMix: vi.fn(),
      onStopAudition: vi.fn(),
      onSavePlan: vi.fn(),
      onAnalyzeNarration: vi.fn(),
      onGenerate: vi.fn(),
    }),
  );

  const inspectorMarkup =
    /<aside class="rhythm-inline-inspector">([\s\S]+)<\/aside>/u.exec(
      markup,
    )?.[1] ?? "";
  expect(inspectorMarkup).not.toBe("");
  const fieldsets = inspectorMarkup.match(/<fieldset(?: disabled="")?>/gu) ?? [];
  expect(fieldsets.length).toBeGreaterThan(0);
  expect(fieldsets.every((fieldset) => fieldset.includes(" disabled"))).toBe(
    true,
  );
});

test("库内没有片段的音乐可直接加入轨道", () => {
  const onAddTrack = vi.fn();
  const workspace = RhythmWorkspace({
    snapshot: { ...snapshot, clips: [] },
    episodeOptions: [{ id: "episode_fixture_001", label: "第 01 集" }],
    selectedEpisodeId: "episode_fixture_001",
    narrationSegments: [],
    selectedClipId: null,
    auditioningTrackId: null,
    auditioningRoughMix: false,
    auditionUrl: null,
    loading: false,
    importing: false,
    saving: false,
    generating: false,
    planDirty: false,
    problemCode: null,
    onImport: vi.fn(),
    onSelectEpisode: vi.fn(),
    onReload: vi.fn(),
    onSelectClip: vi.fn(),
    onAddTrack,
    onMoveClip: vi.fn(),
    onRemoveClip: vi.fn(),
    onChangeClip: vi.fn(),
    onChangeDucking: vi.fn(),
    onChangeSnapTolerance: vi.fn(),
    onAudition: vi.fn(),
    onAuditionRoughMix: vi.fn(),
    onStopAudition: vi.fn(),
    onSavePlan: vi.fn(),
    onGenerate: vi.fn(),
  });

  const addButton = findButton(workspace, "加入轨道");
  expect(addButton).not.toBeNull();
  addButton?.props.onClick?.();
  expect(onAddTrack).toHaveBeenCalledWith("bgm_track_01");
});

test("分集审阅读取失败显示真实问题与重新载入动作", () => {
  const onReload = vi.fn();
  const workspace = RhythmWorkspace({
    snapshot: null,
    episodeOptions: [{ id: "episode_fixture_001", label: "第 01 集" }],
    selectedEpisodeId: "episode_fixture_001",
    narrationSegments: [],
    selectedClipId: null,
    auditioningTrackId: null,
    auditioningRoughMix: false,
    auditionUrl: null,
    loading: false,
    importing: false,
    saving: false,
    generating: false,
    planDirty: false,
    problemCode: null,
    episodeProblemCode: "episode_timeline.review_failed",
    onImport: vi.fn(),
    onSelectEpisode: vi.fn(),
    onReload,
    onSelectClip: vi.fn(),
    onMoveClip: vi.fn(),
    onRemoveClip: vi.fn(),
    onChangeClip: vi.fn(),
    onChangeDucking: vi.fn(),
    onChangeSnapTolerance: vi.fn(),
    onAudition: vi.fn(),
    onAuditionRoughMix: vi.fn(),
    onStopAudition: vi.fn(),
    onSavePlan: vi.fn(),
    onGenerate: vi.fn(),
  });

  expect(reactText(workspace)).toContain("无法读取分集");
  expect(reactText(workspace)).toContain("已有内容不会更改。请重新载入。");
  expect(reactText(workspace)).not.toContain("请先生成分集时间线");
  const reloadButton = findButton(workspace, "重新载入");
  expect(reloadButton).not.toBeNull();
  reloadButton?.props.onClick?.();
  expect(onReload).toHaveBeenCalledOnce();
});

test("超大拍点集只投影有界且覆盖首尾的可视标记", () => {
  const beats = Array.from({ length: 10_000 }, (_, frame) => frame);
  const sampled = sampleRhythmItems(beats, 5);

  expect(sampled).toEqual([0, 2_500, 5_000, 7_499, 9_999]);
  expect(sampleRhythmItems(beats, 512)).toHaveLength(512);
  expect(beats).toHaveLength(10_000);
});

test("可视拍点按裁剪源区间映射到时间线并在循环时重复", () => {
  const track = {
    ...snapshot.tracks[0]!,
    durationFrames: 120,
    beats: [
      { frame: 0, strength: 1, kind: "downbeat" as const },
      { frame: 30, strength: 0.6, kind: "beat" as const },
      { frame: 60, strength: 0.7, kind: "beat" as const },
      { frame: 90, strength: 1, kind: "downbeat" as const },
    ],
  };
  const clip = {
    ...snapshot.clips[0]!,
    sourceStartFrame: 30,
    sourceEndFrame: 90,
    timelineStartFrame: 100,
    timelineEndFrame: 220,
    loop: true,
  };

  expect(rhythmTimelineBeats(track, clip).map(({ frame }) => frame)).toEqual([
    100, 130, 160, 190,
  ]);
  expect(
    rhythmTimelineSections(track, clip).map(({ startFrame, endFrame }) => [
      startFrame,
      endFrame,
    ]),
  ).toEqual([
    [100, 160],
    [160, 220],
  ]);
  expect(track.beats.map(({ frame }) => frame)).toEqual([0, 30, 60, 90]);
});

test("波形按 RMS 采样窗裁剪与循环，不借用能量段数值", () => {
  const track = {
    ...snapshot.tracks[0]!,
    durationFrames: 100,
    waveform: [0.1, 0.9, 0.2, 0.8],
    sections: [
      { startFrame: 0, endFrame: 100, energy: 0.55, label: "平稳" },
    ],
  };
  const clip = {
    ...snapshot.clips[0]!,
    sourceStartFrame: 25,
    sourceEndFrame: 75,
    timelineStartFrame: 100,
    timelineEndFrame: 200,
    loop: true,
  };

  expect(rhythmTimelineWaveform(track, clip)).toEqual([
    { startFrame: 100, endFrame: 125, amplitude: 0.9 },
    { startFrame: 125, endFrame: 150, amplitude: 0.2 },
    { startFrame: 150, endFrame: 175, amplitude: 0.9 },
    { startFrame: 175, endFrame: 200, amplitude: 0.2 },
  ]);
  expect(track.sections[0]!.energy).toBe(0.55);
});

test("缺少音频工具的公开映射提供安装、重启和重新导入动作", () => {
  expect(rhythmProblemPresentation("bgm.tools_missing")).toEqual({
    title: "rhythm.problem.toolsMissing.title",
    body: "rhythm.problem.toolsMissing.body",
    detail: "rhythm.problem.toolsMissing.install",
    action: { kind: "reimport", label: "action.reimportBgm" },
  });
});

test("内置默认音乐缺失时仍允许用户改为导入本地音乐", () => {
  expect(rhythmProblemPresentation("bgm.default_missing")).toEqual({
    title: "rhythm.problem.defaultMissing.title",
    body: "rhythm.problem.defaultMissing.body",
    action: { kind: "reimport", label: "action.reimportBgm" },
  });
});

test("外部权威冲突保留调整并提供显式重新载入动作", () => {
  expect(rhythmProblemPresentation("bgm.plan_conflict")).toEqual({
    title: "rhythm.problem.planConflict.title",
    body: "rhythm.problem.planConflict.body",
    action: { kind: "reload", label: "action.reload" },
  });
});

test("外部权威冲突时所有依赖旧权威的控件均不可用", () => {
  const workspace = RhythmWorkspace({
    snapshot: {
      ...snapshot,
      roughMix: {
        mediaType: "audio/wav",
        durationFrames: 9_000,
        sampleRateHz: 48_000,
        channels: 2,
        integratedLoudnessLufs: -15,
      },
      tracks: [
        ...snapshot.tracks,
        {
          ...snapshot.tracks[0]!,
          trackId: "bgm_track_02",
          originalFilename: "松风.wav",
        },
      ],
    },
    episodeOptions: [{ id: "episode_fixture_001", label: "第 01 集" }],
    selectedEpisodeId: "episode_fixture_001",
    narrationSegments: [],
    selectedClipId: "clip_rain",
    auditioningTrackId: null,
    auditioningRoughMix: false,
    auditionUrl: null,
    loading: false,
    importing: false,
    saving: false,
    generating: false,
    planDirty: true,
    problemCode: "bgm.plan_conflict",
    onImport: vi.fn(),
    onSelectEpisode: vi.fn(),
    onReload: vi.fn(),
    onSelectClip: vi.fn(),
    onAddTrack: vi.fn(),
    onMoveClip: vi.fn(),
    onRemoveClip: vi.fn(),
    onChangeClip: vi.fn(),
    onChangeDucking: vi.fn(),
    onChangeSnapTolerance: vi.fn(),
    onAudition: vi.fn(),
    onAuditionRoughMix: vi.fn(),
    onStopAudition: vi.fn(),
    onSavePlan: vi.fn(),
    onGenerate: vi.fn(),
  });
  const inspector = RhythmInspector({
    snapshot,
    selectedClipId: "clip_rain",
    timelineDurationFrames: 9_000,
    disabled: false,
    problemCode: "bgm.plan_conflict",
    onChangeClip: vi.fn(),
    onChangeDucking: vi.fn(),
    onChangeSnapTolerance: vi.fn(),
  });

  expect({
    savePlan: findButton(workspace, "保存调整")?.props.disabled,
    generate: findButton(workspace, "生成粗剪")?.props.disabled,
    addTrack: findButton(workspace, "加入轨道")?.props.disabled,
    removeClip: findButton(workspace, "移除")?.props.disabled,
    trackAudition: findButtonsContaining(workspace, "试听").map(
      ({ props }) => props.disabled,
    ),
    roughMixAudition: findButtonsContaining(workspace, "试听粗剪")[0]?.props
      .disabled,
    inspector: findElements(inspector, "fieldset").every(
      ({ props }) => props.disabled === true,
    ),
  }).toEqual({
    savePlan: true,
    generate: true,
    addTrack: true,
    removeClip: true,
    trackAudition: [true, true, true],
    roughMixAudition: true,
    inspector: true,
  });
  expect(findButton(workspace, "重新载入")?.props.disabled).not.toBe(true);
});

test.each([
  "bgm.analysis_interrupted",
  "bgm.analysis_failed",
  "bgm.analysis_invalid",
  "bgm.analysis_save_failed",
  "bgm.audio_invalid",
  "bgm.audio_not_found",
  "bgm.beat_map_invalid",
  "bgm.import_failed",
  "bgm.input_changed",
  "bgm.input_unavailable",
  "bgm.storage_invalid",
  "bgm.track_unavailable",
  "bgm.selection_required",
])("%s 重新导入配乐，不触发其他恢复动作", (problemCode) => {
  const onImport = vi.fn();
  const onReload = vi.fn();
  const onGenerate = vi.fn();
  const onReopenProject = vi.fn();
  const props: RhythmWorkspaceProps = {
    snapshot,
    episodeOptions: [{ id: "episode_fixture_001", label: "第 01 集" }],
    selectedEpisodeId: "episode_fixture_001",
    narrationSegments: [],
    selectedClipId: "clip_rain",
    auditioningTrackId: null,
    auditioningRoughMix: false,
    auditionUrl: null,
    loading: false,
    importing: false,
    saving: false,
    generating: false,
    planDirty: false,
    problemCode,
    onImport,
    onSelectEpisode: vi.fn(),
    onReload,
    onReopenProject,
    onSelectClip: vi.fn(),
    onMoveClip: vi.fn(),
    onRemoveClip: vi.fn(),
    onChangeClip: vi.fn(),
    onChangeDucking: vi.fn(),
    onChangeSnapTolerance: vi.fn(),
    onAudition: vi.fn(),
    onAuditionRoughMix: vi.fn(),
    onStopAudition: vi.fn(),
    onSavePlan: vi.fn(),
    onGenerate,
  };

  const action = findButton(RhythmWorkspace(props), "重新导入配乐");

  expect(action).not.toBeNull();
  action?.props.onClick?.();
  expect(onImport).toHaveBeenCalledOnce();
  expect(onReload).not.toHaveBeenCalled();
  expect(onGenerate).not.toHaveBeenCalled();
  expect(onReopenProject).not.toHaveBeenCalled();
});

test("粗剪阶段输入无效时保留音乐并重新生成，不误报分析失败", () => {
  expect(rhythmProblemPresentation("bgm.input_invalid", true)).toEqual({
    title: "rhythm.problem.roughMixFailed.title",
    body: "rhythm.problem.roughMixFailed.body",
    action: { kind: "generate", label: "action.regenerateRoughCut" },
  });
  expect(rhythmProblemPresentation("bgm.input_invalid", false)).toEqual({
    title: "rhythm.problem.analysisFailed.title",
    body: "rhythm.problem.analysisFailed.body",
    action: { kind: "reimport", label: "action.reimportBgm" },
  });
});

test.each([
  "bgm.rough_mix_interrupted",
  "bgm.rough_mix_failed",
  "bgm.mix_failed",
  "bgm.mix_invalid",
  "bgm.mix_save_failed",
  "bgm.output_invalid",
])("%s 有可用片段时重新生成粗剪", (problemCode) => {
  const onImport = vi.fn();
  const onReload = vi.fn();
  const onGenerate = vi.fn();
  const onReopenProject = vi.fn();
  const props: RhythmWorkspaceProps = {
    snapshot,
    episodeOptions: [{ id: "episode_fixture_001", label: "第 01 集" }],
    selectedEpisodeId: "episode_fixture_001",
    narrationSegments: [],
    selectedClipId: "clip_rain",
    auditioningTrackId: null,
    auditioningRoughMix: false,
    auditionUrl: null,
    loading: false,
    importing: false,
    saving: false,
    generating: false,
    planDirty: false,
    problemCode,
    onImport,
    onSelectEpisode: vi.fn(),
    onReload,
    onReopenProject,
    onSelectClip: vi.fn(),
    onMoveClip: vi.fn(),
    onRemoveClip: vi.fn(),
    onChangeClip: vi.fn(),
    onChangeDucking: vi.fn(),
    onChangeSnapTolerance: vi.fn(),
    onAudition: vi.fn(),
    onAuditionRoughMix: vi.fn(),
    onStopAudition: vi.fn(),
    onSavePlan: vi.fn(),
    onGenerate,
  };

  const action = findButton(RhythmWorkspace(props), "重新生成粗剪");

  expect(action).not.toBeNull();
  action?.props.onClick?.();
  expect(onGenerate).toHaveBeenCalledOnce();
  expect(onImport).not.toHaveBeenCalled();
  expect(onReload).not.toHaveBeenCalled();
  expect(onReopenProject).not.toHaveBeenCalled();
});

test("粗剪故障没有可用片段时不提供生成重试", () => {
  const onImport = vi.fn();
  const onReload = vi.fn();
  const onGenerate = vi.fn();
  const onReopenProject = vi.fn();
  const props: RhythmWorkspaceProps = {
    snapshot: { ...snapshot, clips: [] },
    episodeOptions: [{ id: "episode_fixture_001", label: "第 01 集" }],
    selectedEpisodeId: "episode_fixture_001",
    narrationSegments: [],
    selectedClipId: null,
    auditioningTrackId: null,
    auditioningRoughMix: false,
    auditionUrl: null,
    loading: false,
    importing: false,
    saving: false,
    generating: false,
    planDirty: false,
    problemCode: "bgm.mix_failed",
    onImport,
    onSelectEpisode: vi.fn(),
    onReload,
    onReopenProject,
    onSelectClip: vi.fn(),
    onMoveClip: vi.fn(),
    onRemoveClip: vi.fn(),
    onChangeClip: vi.fn(),
    onChangeDucking: vi.fn(),
    onChangeSnapTolerance: vi.fn(),
    onAudition: vi.fn(),
    onAuditionRoughMix: vi.fn(),
    onStopAudition: vi.fn(),
    onSavePlan: vi.fn(),
    onGenerate,
  };

  expect(findButton(RhythmWorkspace(props), "重新生成粗剪")).toBeNull();
  expect(onGenerate).not.toHaveBeenCalled();
  expect(onImport).not.toHaveBeenCalled();
  expect(onReload).not.toHaveBeenCalled();
  expect(onReopenProject).not.toHaveBeenCalled();
});

test("配乐存储需要恢复时重新打开当前项目", () => {
  const onImport = vi.fn();
  const onReload = vi.fn();
  const onGenerate = vi.fn();
  const onReopenProject = vi.fn();
  const props: RhythmWorkspaceProps & { onReopenProject: () => void } = {
    snapshot,
    episodeOptions: [{ id: "episode_fixture_001", label: "第 01 集" }],
    selectedEpisodeId: "episode_fixture_001",
    narrationSegments: [],
    selectedClipId: "clip_rain",
    auditioningTrackId: null,
    auditioningRoughMix: false,
    auditionUrl: null,
    loading: false,
    importing: false,
    saving: false,
    generating: false,
    planDirty: false,
    problemCode: "project.recovery_required",
    onImport,
    onSelectEpisode: vi.fn(),
    onReload,
    onReopenProject,
    onSelectClip: vi.fn(),
    onMoveClip: vi.fn(),
    onRemoveClip: vi.fn(),
    onChangeClip: vi.fn(),
    onChangeDucking: vi.fn(),
    onChangeSnapTolerance: vi.fn(),
    onAudition: vi.fn(),
    onAuditionRoughMix: vi.fn(),
    onStopAudition: vi.fn(),
    onSavePlan: vi.fn(),
    onGenerate,
  };

  const action = findButton(RhythmWorkspace(props), "重新打开项目…");

  expect(action).not.toBeNull();
  action?.props.onClick?.();
  expect(onReopenProject).toHaveBeenCalledOnce();
  expect(onImport).not.toHaveBeenCalled();
  expect(onReload).not.toHaveBeenCalled();
  expect(onGenerate).not.toHaveBeenCalled();
});

test("未分类故障不提供无效的重新载入", () => {
  const markup = renderToStaticMarkup(
    createElement(RhythmWorkspace, {
      snapshot,
      episodeOptions: [{ id: "episode_fixture_001", label: "第 01 集" }],
      selectedEpisodeId: "episode_fixture_001",
      narrationSegments: [],
      selectedClipId: "clip_rain",
      auditioningTrackId: null,
      auditioningRoughMix: false,
      auditionUrl: null,
      loading: false,
      importing: false,
      saving: false,
      generating: false,
      planDirty: false,
      problemCode: "bgm.unclassified_failure",
      onImport: vi.fn(),
      onSelectEpisode: vi.fn(),
      onReload: vi.fn(),
      onSelectClip: vi.fn(),
      onMoveClip: vi.fn(),
      onRemoveClip: vi.fn(),
      onChangeClip: vi.fn(),
      onChangeDucking: vi.fn(),
      onChangeSnapTolerance: vi.fn(),
      onAudition: vi.fn(),
      onAuditionRoughMix: vi.fn(),
      onStopAudition: vi.fn(),
      onSavePlan: vi.fn(),
      onGenerate: vi.fn(),
    }),
  );

  expect(markup).toContain("暂时无法处理配乐");
  expect(markup).not.toContain("重新载入");
  expect(markup).not.toContain("bgm.unclassified_failure");
});

test.each([
  "bgm.workspace_failed",
  "bgm.workspace_unavailable",
  "project.revision_stale",
  "episode.timeline_revision_stale",
])("%s 仅重新载入当前节拍工作区", (problemCode) => {
  const onImport = vi.fn();
  const onReload = vi.fn();
  const onGenerate = vi.fn();
  const onReopenProject = vi.fn();
  const props: RhythmWorkspaceProps = {
    snapshot,
    episodeOptions: [{ id: "episode_fixture_001", label: "第 01 集" }],
    selectedEpisodeId: "episode_fixture_001",
    narrationSegments: [],
    selectedClipId: "clip_rain",
    auditioningTrackId: null,
    auditioningRoughMix: false,
    auditionUrl: null,
    loading: false,
    importing: false,
    saving: false,
    generating: false,
    planDirty: false,
    problemCode,
    onImport,
    onSelectEpisode: vi.fn(),
    onReload,
    onReopenProject,
    onSelectClip: vi.fn(),
    onMoveClip: vi.fn(),
    onRemoveClip: vi.fn(),
    onChangeClip: vi.fn(),
    onChangeDucking: vi.fn(),
    onChangeSnapTolerance: vi.fn(),
    onAudition: vi.fn(),
    onAuditionRoughMix: vi.fn(),
    onStopAudition: vi.fn(),
    onSavePlan: vi.fn(),
    onGenerate,
  };

  const action = findButton(RhythmWorkspace(props), "重新载入");

  expect(action).not.toBeNull();
  action?.props.onClick?.();
  expect(onReload).toHaveBeenCalledOnce();
  expect(onImport).not.toHaveBeenCalled();
  expect(onGenerate).not.toHaveBeenCalled();
  expect(onReopenProject).not.toHaveBeenCalled();
});

test("已选音乐展示可试听轨道、节拍叠层与完整粗剪控制", () => {
  const markup = renderToStaticMarkup(
    createElement(RhythmWorkspace, {
      snapshot,
      episodeOptions: [
        { id: "episode_fixture_001", label: "第 01 集" },
        { id: "episode_fixture_002", label: "第 02 集" },
      ],
      selectedEpisodeId: "episode_fixture_001",
      narrationSegments: [
        {
          id: "narration_1",
          spokenText: "寒风掠过山口。",
          startFrame: 0,
          endFrame: 90,
        },
      ],
      selectedClipId: "clip_rain",
      auditioningTrackId: null,
      loading: false,
      importing: false,
      saving: false,
      generating: false,
      planDirty: false,
      problemCode: null,
      auditionUrl: null,
      auditioningRoughMix: false,
      onImport: vi.fn(),
      onSelectEpisode: vi.fn(),
      onReload: vi.fn(),
      onSelectClip: vi.fn(),
      onMoveClip: vi.fn(),
      onRemoveClip: vi.fn(),
      onChangeClip: vi.fn(),
      onChangeDucking: vi.fn(),
      onChangeSnapTolerance: vi.fn(),
      onAudition: vi.fn(),
      onGenerate: vi.fn(),
      onSavePlan: vi.fn(),
      onAuditionRoughMix: vi.fn(),
      onStopAudition: vi.fn(),
    }),
  );

  expect(markup).toContain('aria-label="节拍工作区"');
  expect(markup).toContain('aria-label="当前分集"');
  expect(markup).toContain("第 02 集");
  expect(markup).toContain("山雨.wav");
  expect(markup).toContain("96 BPM");
  expect(markup).toContain("试听");
  expect(markup).toContain('data-layer="beats"');
  expect(markup).toContain('data-layer="sections"');
  expect(markup).toContain('data-layer="narration"');
  expect(markup).toContain('data-amplitude="0.11"');
  expect(markup).toContain('data-amplitude="0.91"');
  expect(markup).toContain('data-energy="0.35"');
  expect(markup).not.toContain('data-amplitude="0.35"');
  expect(markup).toContain("寒风掠过山口。");
  expect(markup).toContain("循环");
  expect(markup).toContain("淡入");
  expect(markup).toContain("淡出");
  expect(markup).toContain("音量");
  expect(markup).toContain("旁白压低");
  expect(markup).toContain("吸附容差");
  expect(markup).toContain('max="90"');
  expect(markup).toContain("移除");
  expect(markup).toContain("生成粗剪");
});

test("多条在用音乐以独立时间线轨道同时呈现且节拍不串轨", () => {
  const multiTrackSnapshot: EpisodeBgmWorkspaceSnapshot = {
    ...snapshot,
    tracks: [
      {
        ...snapshot.tracks[0]!,
        trackId: "bgm_track_rain",
        originalFilename: "山雨.wav",
        durationFrames: 300,
        beats: [{ frame: 30, strength: 1, kind: "downbeat" }],
      },
      {
        ...snapshot.tracks[0]!,
        trackId: "bgm_track_chase",
        originalFilename: "追逐.wav",
        durationFrames: 300,
        bpm: 132,
        beats: [{ frame: 60, strength: 0.8, kind: "beat" }],
      },
    ],
    clips: [
      {
        ...snapshot.clips[0]!,
        id: "clip_rain",
        trackId: "bgm_track_rain",
        timelineStartFrame: 0,
        timelineEndFrame: 180,
        sourceStartFrame: 0,
        sourceEndFrame: 180,
        loop: false,
        fadeInFrames: 15,
        fadeOutFrames: 30,
      },
      {
        ...snapshot.clips[0]!,
        id: "clip_chase",
        trackId: "bgm_track_chase",
        timelineStartFrame: 90,
        timelineEndFrame: 300,
        sourceStartFrame: 0,
        sourceEndFrame: 210,
        loop: false,
        fadeInFrames: 30,
        fadeOutFrames: 15,
      },
    ],
  };
  const markup = renderToStaticMarkup(
    createElement(RhythmWorkspace, {
      snapshot: multiTrackSnapshot,
      episodeOptions: [{ id: "episode_fixture_001", label: "第 01 集" }],
      selectedEpisodeId: "episode_fixture_001",
      narrationSegments: [],
      selectedClipId: "clip_rain",
      auditioningTrackId: null,
      auditioningRoughMix: false,
      auditionUrl: null,
      loading: false,
      importing: false,
      saving: false,
      generating: false,
      planDirty: false,
      problemCode: null,
      onImport: vi.fn(),
      onSelectEpisode: vi.fn(),
      onReload: vi.fn(),
      onSelectClip: vi.fn(),
      onMoveClip: vi.fn(),
      onRemoveClip: vi.fn(),
      onChangeClip: vi.fn(),
      onChangeDucking: vi.fn(),
      onChangeSnapTolerance: vi.fn(),
      onAudition: vi.fn(),
      onAuditionRoughMix: vi.fn(),
      onStopAudition: vi.fn(),
      onSavePlan: vi.fn(),
      onGenerate: vi.fn(),
    }),
  );

  expect(markup.match(/data-track-lane=/g)).toHaveLength(2);
  expect(markup).toMatch(
    /data-track-lane="clip_rain"[\s\S]*?山雨\.wav[\s\S]*?data-beat-frame="30"[\s\S]*?data-track-lane="clip_chase"/,
  );
  expect(markup).toMatch(
    /data-track-lane="clip_chase"[\s\S]*?追逐\.wav[\s\S]*?data-beat-frame="150"/,
  );
  expect(markup).toContain('data-timeline-start-frame="90"');
  expect(markup).toContain('data-timeline-end-frame="300"');
  expect(markup).toContain('data-fade-in-frames="30"');
  expect(markup).toContain('data-fade-out-frames="15"');
});

test("能量区段展示分析标签、强度等级与可访问百分比", () => {
  const energySnapshot: EpisodeBgmWorkspaceSnapshot = {
    ...snapshot,
    tracks: [{
      ...snapshot.tracks[0]!,
      sections: [
        { startFrame: 0, endFrame: 2_250, energy: 0.5, label: "旧标签" },
        {
          startFrame: 2_250,
          endFrame: 4_500,
          energy: 0.55,
          label: "旧标签",
        },
        {
          startFrame: 4_500,
          endFrame: 6_750,
          energy: 0.75,
          label: "旧标签",
        },
        { startFrame: 6_750, endFrame: 9_000, energy: 0.8, label: "旧标签" },
      ],
    }],
  };
  const markup = renderToStaticMarkup(
    createElement(RhythmWorkspace, {
      snapshot: energySnapshot,
      episodeOptions: [{ id: "episode_fixture_001", label: "第 01 集" }],
      selectedEpisodeId: "episode_fixture_001",
      narrationSegments: [],
      selectedClipId: "clip_rain",
      auditioningTrackId: null,
      auditioningRoughMix: false,
      auditionUrl: null,
      loading: false,
      importing: false,
      saving: false,
      generating: false,
      planDirty: false,
      problemCode: null,
      onImport: vi.fn(),
      onSelectEpisode: vi.fn(),
      onReload: vi.fn(),
      onSelectClip: vi.fn(),
      onMoveClip: vi.fn(),
      onRemoveClip: vi.fn(),
      onChangeClip: vi.fn(),
      onChangeDucking: vi.fn(),
      onChangeSnapTolerance: vi.fn(),
      onAudition: vi.fn(),
      onAuditionRoughMix: vi.fn(),
      onStopAudition: vi.fn(),
      onSavePlan: vi.fn(),
      onGenerate: vi.fn(),
    }),
  );

  expect(markup).toMatch(
    /data-energy="0.5" data-energy-level="low" aria-label="低能量，强度 50%"/,
  );
  expect(markup).toMatch(
    /data-energy="0.55" data-energy-level="medium" aria-label="中等能量，强度 55%"/,
  );
  expect(markup).toMatch(
    /data-energy="0.75" data-energy-level="medium" aria-label="中等能量，强度 75%"/,
  );
  expect(markup).toMatch(
    /data-energy="0.8" data-energy-level="high" aria-label="高能量，强度 80%"/,
  );
  expect(markup).toContain("低能量 · 50%");
  expect(markup).toContain("中等能量 · 55%");
  expect(markup).toContain("中等能量 · 75%");
  expect(markup).toContain("高能量 · 80%");
});

test("未保存调整可显式保存，已生成粗剪可通过不透明地址试听", () => {
  const markup = renderToStaticMarkup(
    createElement(RhythmWorkspace, {
      snapshot: {
        ...snapshot,
        status: "ready",
        roughMix: {
          mediaType: "audio/wav",
          durationFrames: 9_000,
          sampleRateHz: 48_000,
          channels: 2,
          integratedLoudnessLufs: -15,
        },
      },
      episodeOptions: [{ id: "episode_fixture_001", label: "第 01 集" }],
      selectedEpisodeId: "episode_fixture_001",
      narrationSegments: [],
      selectedClipId: "clip_rain",
      auditioningTrackId: null,
      auditioningRoughMix: true,
      auditionUrl:
        "static-comic-media://audio/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      loading: false,
      importing: false,
      saving: false,
      generating: false,
      planDirty: true,
      problemCode: null,
      onImport: vi.fn(),
      onSelectEpisode: vi.fn(),
      onReload: vi.fn(),
      onSelectClip: vi.fn(),
      onMoveClip: vi.fn(),
      onRemoveClip: vi.fn(),
      onChangeClip: vi.fn(),
      onChangeDucking: vi.fn(),
      onChangeSnapTolerance: vi.fn(),
      onAudition: vi.fn(),
      onAuditionRoughMix: vi.fn(),
      onStopAudition: vi.fn(),
      onSavePlan: vi.fn(),
      onGenerate: vi.fn(),
    }),
  );

  expect(markup).toContain("保存调整");
  expect(markup).toContain("粗剪试听");
  expect(markup).toContain('aria-label="音乐试听"');
  expect(markup).toContain(
    'src="static-comic-media://audio/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"',
  );
});

test("空音乐库只说明可执行的下一步", () => {
  const markup = renderToStaticMarkup(
    createElement(RhythmWorkspace, {
      snapshot: { ...snapshot, status: "empty", tracks: [], clips: [] },
      episodeOptions: [{ id: "episode_fixture_001", label: "第 01 集" }],
      selectedEpisodeId: "episode_fixture_001",
      narrationSegments: [],
      selectedClipId: null,
      auditioningTrackId: null,
      auditioningRoughMix: false,
      auditionUrl: null,
      loading: false,
      importing: false,
      saving: false,
      generating: false,
      planDirty: false,
      problemCode: null,
      onImport: vi.fn(),
      onSelectEpisode: vi.fn(),
      onReload: vi.fn(),
      onSelectClip: vi.fn(),
      onMoveClip: vi.fn(),
      onRemoveClip: vi.fn(),
      onChangeClip: vi.fn(),
      onChangeDucking: vi.fn(),
      onChangeSnapTolerance: vi.fn(),
      onAudition: vi.fn(),
      onAuditionRoughMix: vi.fn(),
      onStopAudition: vi.fn(),
      onSavePlan: vi.fn(),
      onGenerate: vi.fn(),
    }),
  );

  expect(markup).toContain("还没有音乐");
  expect(markup).toContain("导入音乐…");
  expect(markup).toContain("仅分析旁白节拍");
  expect(markup).toContain("MP3、WAV 或 FLAC");
  expect(markup).not.toContain("bgm.");
});

test("旁白节拍就绪后不再显示无效的生成粗剪操作", () => {
  const markup = renderToStaticMarkup(
    createElement(RhythmWorkspace, {
      snapshot: {
        ...snapshot,
        status: "ready",
        tracks: [],
        clips: [],
        roughMix: null,
      },
      episodeOptions: [{ id: "episode_fixture_001", label: "第 01 集" }],
      selectedEpisodeId: "episode_fixture_001",
      narrationSegments: [],
      selectedClipId: null,
      auditioningTrackId: null,
      auditioningRoughMix: false,
      auditionUrl: null,
      loading: false,
      importing: false,
      saving: false,
      generating: false,
      planDirty: false,
      problemCode: null,
      onImport: vi.fn(),
      onSelectEpisode: vi.fn(),
      onReload: vi.fn(),
      onSelectClip: vi.fn(),
      onMoveClip: vi.fn(),
      onRemoveClip: vi.fn(),
      onChangeClip: vi.fn(),
      onChangeDucking: vi.fn(),
      onChangeSnapTolerance: vi.fn(),
      onAudition: vi.fn(),
      onAuditionRoughMix: vi.fn(),
      onStopAudition: vi.fn(),
      onSavePlan: vi.fn(),
      onGenerate: vi.fn(),
    }),
  );

  expect(markup).toContain("旁白节拍已就绪");
  expect(markup).toContain("将直接使用锁定旁白进入分镜");
  expect(markup).not.toContain(">生成粗剪<");
});

test("分集时间线未就绪时禁用所有导入入口，就绪后恢复", () => {
  const props: RhythmWorkspaceProps = {
    snapshot: null,
    episodeOptions: [],
    selectedEpisodeId: null,
    narrationSegments: [],
    selectedClipId: null,
    auditioningTrackId: null,
    auditioningRoughMix: false,
    auditionUrl: null,
    loading: false,
    importing: false,
    saving: false,
    generating: false,
    planDirty: false,
    problemCode: null,
    onImport: vi.fn(),
    onSelectEpisode: vi.fn(),
    onReload: vi.fn(),
    onSelectClip: vi.fn(),
    onMoveClip: vi.fn(),
    onRemoveClip: vi.fn(),
    onChangeClip: vi.fn(),
    onChangeDucking: vi.fn(),
    onChangeSnapTolerance: vi.fn(),
    onAudition: vi.fn(),
    onAuditionRoughMix: vi.fn(),
    onStopAudition: vi.fn(),
    onSavePlan: vi.fn(),
    onGenerate: vi.fn(),
  };
  const unavailable = RhythmWorkspace(props);

  expect(reactText(unavailable)).toContain("请先生成分集时间线");
  expect(findButtons(unavailable, "导入音乐…")).toHaveLength(2);
  expect(
    findButtons(unavailable, "导入音乐…").every(
      ({ props: buttonProps }) => buttonProps.disabled === true,
    ),
  ).toBe(true);

  const ready = RhythmWorkspace({
    ...props,
    snapshot: { ...snapshot, status: "empty", tracks: [], clips: [] },
    episodeOptions: [{ id: "episode_fixture_001", label: "第 01 集" }],
    selectedEpisodeId: "episode_fixture_001",
  });
  expect(findButtons(ready, "导入音乐…")).toHaveLength(2);
  expect(
    findButtons(ready, "导入音乐…").every(
      ({ props: buttonProps }) => buttonProps.disabled !== true,
    ),
  ).toBe(true);
});

test("缺少音频工具时说明重启后重新导入并调用真实导入路径", () => {
  const onImport = vi.fn();
  const onReload = vi.fn();
  const onGenerate = vi.fn();
  const onReopenProject = vi.fn();
  const props: RhythmWorkspaceProps = {
    snapshot: { ...snapshot, status: "empty", tracks: [], clips: [] },
    episodeOptions: [{ id: "episode_fixture_001", label: "第 01 集" }],
    selectedEpisodeId: "episode_fixture_001",
    narrationSegments: [],
    selectedClipId: null,
    auditioningTrackId: null,
    auditioningRoughMix: false,
    auditionUrl: null,
    loading: false,
    importing: false,
    saving: false,
    generating: false,
    planDirty: false,
    problemCode: "bgm.tools_missing",
    onImport,
    onSelectEpisode: vi.fn(),
    onReload,
    onReopenProject,
    onSelectClip: vi.fn(),
    onMoveClip: vi.fn(),
    onRemoveClip: vi.fn(),
    onChangeClip: vi.fn(),
    onChangeDucking: vi.fn(),
    onChangeSnapTolerance: vi.fn(),
    onAudition: vi.fn(),
    onAuditionRoughMix: vi.fn(),
    onStopAudition: vi.fn(),
    onSavePlan: vi.fn(),
    onGenerate,
  };
  const markup = renderToStaticMarkup(
    createElement(RhythmWorkspace, props),
  );

  expect(markup).toContain("尚未找到音频工具");
  expect(markup).toContain("ffmpeg 与 ffprobe");
  expect(markup).toContain("brew install ffmpeg");
  expect(markup).toContain("重启应用后重新导入配乐");
  expect(markup).toContain("重新导入配乐");
  expect(markup).not.toContain("重新检测");
  expect(markup).not.toContain("打开设置");
  expect(markup).not.toContain("bgm.tools_missing");

  const reimportButton = findButton(RhythmWorkspace(props), "重新导入配乐");
  expect(reimportButton).not.toBeNull();
  reimportButton?.props.onClick?.();
  expect(onImport).toHaveBeenCalledOnce();
  expect(onReload).not.toHaveBeenCalled();
  expect(onGenerate).not.toHaveBeenCalled();
  expect(onReopenProject).not.toHaveBeenCalled();
});

test("本机资源不足时建议缩小工程而非无效重试", () => {
  const markup = renderToStaticMarkup(
    createElement(RhythmWorkspace, {
      snapshot,
      episodeOptions: [{ id: "episode_fixture_001", label: "第 01 集" }],
      selectedEpisodeId: "episode_fixture_001",
      narrationSegments: [],
      selectedClipId: null,
      auditioningTrackId: null,
      auditioningRoughMix: false,
      auditionUrl: null,
      loading: false,
      importing: false,
      saving: false,
      generating: false,
      planDirty: false,
      problemCode: "bgm.resource_limit",
      onImport: vi.fn(),
      onSelectEpisode: vi.fn(),
      onReload: vi.fn(),
      onSelectClip: vi.fn(),
      onMoveClip: vi.fn(),
      onRemoveClip: vi.fn(),
      onChangeClip: vi.fn(),
      onChangeDucking: vi.fn(),
      onChangeSnapTolerance: vi.fn(),
      onAudition: vi.fn(),
      onAuditionRoughMix: vi.fn(),
      onStopAudition: vi.fn(),
      onSavePlan: vi.fn(),
      onGenerate: vi.fn(),
    }),
  );

  expect(markup).toContain("配乐超出本机处理范围");
  expect(markup).toContain("减少本集使用的配乐轨道或缩短本集后再生成");
  expect(markup).not.toContain("重新载入");
  expect(markup).not.toContain("再试一次");
  expect(markup).not.toContain("bgm.resource_limit");
});
