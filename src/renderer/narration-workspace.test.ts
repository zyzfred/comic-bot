import {
  createElement,
  isValidElement,
  type ReactElement,
  type ReactNode,
} from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";

import {
  activeNarrationSegmentIdFor,
  filterNarrationVoices,
  NarrationWorkspace,
  runWithNarrationMasterGuard,
  runWithUncertainNarrationSubmissionGuard,
  type NarrationWorkspaceProps,
  type NarrationWorkspaceSettings,
} from "./narration-workspace";
import { NarrationSubmissionUncertainDialog } from "./app";
import type { SourceNarrationSnapshot } from "../shared/narration-production-contract";

const settings: NarrationWorkspaceSettings = {
  voiceId: "Chinese (Mandarin)_Gentleman",
  voiceGender: "male",
  preferredCharactersPerMinute: 320,
  pausesSeconds: {
    intraSentence: 0.1,
    interSentence: 0.1,
    paragraph: 0.1,
  },
  pronunciationDictionary: [],
};

const providerSettings: SourceNarrationSnapshot["settings"] = {
  provider: "minimax",
  model: "speech-fixture",
  voice: { id: settings.voiceId, gender: settings.voiceGender },
  preferredCharactersPerMinute: 320,
  charactersPerMinute: 320,
  pausesSeconds: settings.pausesSeconds,
  audio: {
    format: "mp3",
    mediaType: "audio/mpeg",
    sampleRateHz: 32_000,
    bitrateBitsPerSecond: 128_000,
    channels: 1,
  },
};

test("voice search normalizes names and IDs while gender and clone filters compose", () => {
  const voices = [
    { id: "mandarin_male", name: "沉稳叙事", gender: "male", origin: "system" },
    { id: "mandarin_female", name: "温暖讲述", gender: "female", origin: "system" },
    { id: "clone_robot", name: "机械克隆", gender: "male", origin: "cloned" },
  ] as const;

  expect(filterNarrationVoices(voices, "male", "叙事").map(({ id }) => id))
    .toEqual(["mandarin_male"]);
  expect(filterNarrationVoices(voices, "female", "MANDARIN").map(({ id }) => id))
    .toEqual(["mandarin_female"]);
  expect(filterNarrationVoices(voices, "cloned", "ｒｏｂｏｔ").map(({ id }) => id))
    .toEqual(["clone_robot"]);
});

function snapshot(
  overrides: Partial<SourceNarrationSnapshot> = {},
): SourceNarrationSnapshot {
  return {
    sourceId: "source_fixture",
    status: "ready",
    preTaskResubmissionAllowed: false,
    preTaskConfigurationCorrectionAllowed: false,
    existingDownloadRetryAllowed: false,
    draftReview: null,
    pronunciationDictionary: [],
    settings: providerSettings,
    estimatedDurationSeconds: 334,
    usedFallback: false,
    manualPaddingGap: null,
    master: null,
    problem: null,
    preview: { status: "idle" },
    ...overrides,
  };
}

test("an edited pronunciation dictionary can be saved explicitly and will auto-save before synthesis", () => {
  const markup = renderWorkspace({
    settings: {
      ...settings,
      pronunciationDictionary: [
        { term: "韩立", pronunciation: "han2 li4" },
      ],
    },
    pronunciationDictionaryDirty: true,
    onSavePronunciationDictionary: vi.fn(),
  });

  expect(markup).toContain(
    "词典保存在项目中，试听和生成前会自动保存。",
  );
  expect(markup).toContain(">保存词典<");
  expect(markup).toMatch(
    /class="button button-secondary narration-pronunciation-save" type="button">/u,
  );
});

function renderWorkspace(
  overrides: Partial<NarrationWorkspaceProps> = {},
): string {
  return renderToStaticMarkup(
    createElement(NarrationWorkspace, workspaceProps(overrides)),
  );
}

function workspaceProps(
  overrides: Partial<NarrationWorkspaceProps> = {},
): NarrationWorkspaceProps {
  const noop = vi.fn();
  return {
    snapshot: snapshot(),
    settings,
    scriptAnalysisCurrent: true,
    onChangeSettings: noop,
    onPreview: noop,
    onGenerate: noop,
    onCancel: noop,
    onRetry: noop,
    onLock: noop,
    onConfirmLockedMasterInvalidation: () => true,
    onConfirmUncertainSubmission: () => true,
    ...overrides,
  };
}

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

test("the narration workspace exposes the default voice, target rate, pauses, preview and generation", () => {
  const markup = renderWorkspace({
    sourceOptions: [
      { id: "source_fixture", label: "第一集.txt" },
      { id: "source_second", label: "第二集.txt" },
    ],
    selectedSourceId: "source_fixture",
    onSelectSource: vi.fn(),
  });

  expect(markup).toContain('role="region"');
  expect(markup).toContain('aria-label="旁白工作区"');
  expect(markup).toContain('aria-label="源剧本"');
  expect(markup).toContain("第一集.txt");
  expect(markup).toContain("第二集.txt");
  expect(markup).toContain("男声（默认）");
  expect(markup).toContain("女声");
  expect(markup).toMatch(
    /data-selected="true"[\s\S]*aria-pressed="true"[\s\S]*男声（默认）/u,
  );
  expect(markup).toContain('value="320"');
  expect(markup.match(/value="0\.1"/gu)).toHaveLength(3);
  expect(markup).toContain("预计 5 分 34 秒");
  expect(markup).toContain(">生成试听<");
  expect(markup).toContain(">生成旁白<");
});

test("MiniMax voices are grouped by gender and origin with distinct voice fingerprints", () => {
  const markup = renderWorkspace({
    voiceOptions: [
      {
        id: "Chinese (Mandarin)_Reliable_Executive",
        name: "沉稳叙事",
        gender: "male",
        origin: "system",
      },
      {
        id: "Chinese (Mandarin)_Warm_Bestie",
        name: "温暖挚友",
        gender: "female",
        origin: "system",
      },
      {
        id: "cloned_voice_2026",
        name: "韩立克隆声",
        gender: null,
        origin: "cloned",
      },
    ],
  });

  expect(markup).toContain("全部");
  expect(markup).toContain("男声");
  expect(markup).toContain("女声");
  expect(markup).toContain("已克隆");
  expect(markup).toContain("待归类");
  expect(markup).toContain("系统音色");
  expect(markup).toContain("克隆音色");
  expect(markup).toContain("沉稳叙事");
  expect(markup).toContain("温暖挚友");
  expect(markup).toContain("韩立克隆声");
  expect(markup).toContain('type="search"');
  expect(markup).toContain('aria-label="搜索声音"');
  expect(markup).toContain('placeholder="搜索名称或 Voice ID"');

  const fingerprints = Array.from(
    markup.matchAll(/data-voice-fingerprint="([^"]+)"/gu),
    (match) => match[1],
  );
  expect(fingerprints).toHaveLength(3);
  expect(new Set(fingerprints).size).toBe(3);
});

test("voice catalog loading failures remain visible and retryable", () => {
  const markup = renderWorkspace({
    voiceCatalogLoading: false,
    voiceCatalogProblemCode: "narration.voice_catalog_failed",
    onReloadVoiceCatalog: vi.fn(),
  });

  expect(markup).toContain("声音列表未能载入");
  expect(markup).toContain(">重新载入<");
});

test("every listed voice can be auditioned and the active card owns the single player", () => {
  const playbackUrl =
    "static-comic-media://audio/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const markup = renderWorkspace({
    voiceOptions: [
      {
        id: "voice_male",
        name: "沉稳叙事",
        gender: "male",
        origin: "system",
      },
      {
        id: "clone_unassigned",
        name: "未归类克隆声",
        gender: null,
        origin: "cloned",
      },
    ],
    voicePreviewUrl: playbackUrl,
    voicePreviewVoiceId: "voice_male",
    voicePreviewLoadingId: null,
    voicePreviewProblemCode: null,
    onPreviewVoice: vi.fn(),
  } as Partial<NarrationWorkspaceProps>);

  expect(markup).toContain('aria-label="试听音色：沉稳叙事"');
  expect(markup).toContain('aria-label="试听音色：未归类克隆声"');
  expect(markup).toContain('aria-label="正在试听：沉稳叙事"');
  expect(markup).toContain(`src="${playbackUrl}"`);
  expect(markup).toContain("autoPlay=\"\"");
  expect(markup.match(/<audio/gu)).toHaveLength(1);
});

test("a lock-ready complete narration exposes one pitch-preserving whole-track speed control", () => {
  const generationId = "narration_generation_speed_control";
  const markup = renderWorkspace({
    snapshot: snapshot({
      status: "ready_to_lock",
      generationId,
      draftReview: {
        generationId,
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
    }),
    draftAudioUrl:
      "static-comic-media://audio/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    draftSpeedRatio: 1.15,
    retimingDraft: false,
    onChangeDraftSpeedRatio: vi.fn(),
    onRetimeDraft: vi.fn(),
  } as Partial<NarrationWorkspaceProps>);

  expect(markup).toContain('aria-label="完整旁白语速"');
  expect(markup).toContain('type="range"');
  expect(markup).toContain('min="0.75"');
  expect(markup).toContain('max="1.25"');
  expect(markup).toContain('step="0.05"');
  expect(markup).toContain('value="1.15"');
  expect(markup).toContain("115%");
  expect(markup).toContain("保持音高");
  expect(markup).toContain("应用整体语速");
});

test("missing local retime tools explain the recovery without regenerating narration", () => {
  const generationId = "narration_generation_speed_problem";
  const markup = renderWorkspace({
    snapshot: snapshot({
      status: "ready_to_lock",
      generationId,
      draftReview: {
        generationId,
        durationFrames: 9_000,
        mediaType: "audio/mpeg",
        timingSegments: [],
      },
    }),
    problemCode: "narration.retime_tools_missing",
  });

  expect(markup).toContain("无法调整整体语速");
  expect(markup).toContain("安装 FFmpeg");
  expect(markup).toContain(">重新载入<");
});

test.each(["not_ready", "stale"] as const)(
  "%s 剧本分析会明确阻止旁白生成并引导回到剧本",
  (status) => {
    const openScript = vi.fn();
    const staleWorkspace = NarrationWorkspace(
      workspaceProps({
        snapshot: snapshot({ status }),
        scriptAnalysisCurrent: false,
        onOpenScript: openScript,
      }),
    );
    const markup = renderToStaticMarkup(staleWorkspace);

    expect(markup).toContain("请先完成剧本分析");
    expect(markup).toContain("旁白依赖当前剧本分析。更新后即可生成。");
    expect(markup).toMatch(
      /<button class="button button-secondary" type="button" disabled="">生成试听<\/button>/u,
    );
    expect(markup).toMatch(
      /<button class="button button-primary" type="button" disabled="">生成旁白<\/button>/u,
    );

    const action = findButton(staleWorkspace, "前往剧本");
    expect(action).not.toBeNull();
    action!.props.onClick?.();
    expect(openScript).toHaveBeenCalledOnce();
  },
);

test("旁白状态过期但当前剧本分析有效时，仍可重新生成旁白", () => {
  const markup = renderWorkspace({
    snapshot: snapshot({ status: "stale" }),
    scriptAnalysisCurrent: true,
  });

  expect(markup).not.toContain("旁白依赖当前剧本分析。更新后即可生成。");
  expect(markup).not.toContain(">前往剧本<");
  expect(markup).toMatch(
    /<button class="button button-primary" type="button">生成旁白<\/button>/u,
  );
});

test.each([
  {
    label: "我已更新服务设置，重新生成",
    snapshot: snapshot({
      status: "failed",
      preTaskResubmissionAllowed: true,
      problem: { code: "narration.credentials_rejected", retryable: false },
    }),
  },
  {
    label: "我已确认，重新生成",
    snapshot: snapshot({
      status: "failed",
      generationId: "narration_generation_uncertain_script_fixture",
      problem: { code: "narration.submission_uncertain", retryable: false },
    }),
  },
] as const)("剧本分析未当前时禁用 $label 重提交", ({ label, snapshot }) => {
  const markup = renderWorkspace({
    snapshot,
    scriptAnalysisCurrent: false,
  });

  expect(markup).toContain("请先完成剧本分析");
  expect(markup).toContain(
    "旁白依赖当前剧本分析。更新后即可生成。",
  );
  expect(markup).toMatch(
    new RegExp(
      `<button class="button button-primary" type="button" disabled="">${label}<\\/button>`,
      "u",
    ),
  );
});

test("formal audio replaces the estimate with duration derived from its 30 fps authority", () => {
  const draftMarkup = renderWorkspace({
    snapshot: snapshot({
      status: "ready_to_lock",
      estimatedDurationSeconds: 334,
      draftReview: {
        generationId: "narration_generation_actual_duration",
        durationFrames: 381,
        mediaType: "audio/mpeg",
        timingSegments: [],
      },
    }),
  });
  expect(draftMarkup).toContain("实际 0 分 12.7 秒");
  expect(draftMarkup).not.toContain("预计 5 分 34 秒");

  const lockedMarkup = renderWorkspace({
    snapshot: snapshot({
      status: "locked",
      estimatedDurationSeconds: 334,
      master: {
        schemaVersion: 1,
        id: "narration_master_actual_duration",
        projectId: "project_fixture",
        sourceId: "source_fixture",
        spokenTextSha256: "a".repeat(64),
        lockedAt: "2026-07-28T00:00:00.000Z",
        fps: 30,
        durationFrames: 300,
        provider: "minimax",
        model: "speech-fixture",
        voice: { id: settings.voiceId, gender: settings.voiceGender },
        charactersPerMinute: 320,
        pausesSeconds: settings.pausesSeconds,
        audio: {
          path: "narration/source_fixture/master.mp3",
          sha256: "b".repeat(64),
          mediaType: "audio/mpeg",
          format: "mp3",
          sampleRateHz: 32_000,
          channels: 1,
        },
        timestamps: {
          path: "narration/source_fixture/timestamps.json",
          sha256: "c".repeat(64),
          format: "normalized_frames_v1",
          segments: [],
        },
      },
    }),
  });
  expect(lockedMarkup).toContain("实际 0 分 10 秒");
  expect(lockedMarkup).not.toContain("预计 5 分 34 秒");
});

test("the fallback rate and Manual Padding Gap remain visible without blocking production", () => {
  const markup = renderWorkspace({
    snapshot: snapshot({
      status: "ready_to_lock",
      settings: { ...providerSettings, charactersPerMinute: 300 },
      usedFallback: true,
      manualPaddingGap: {
        durationFrames: 381,
        durationSeconds: 12.7,
        blocksProduction: false,
      },
    }),
  });

  expect(markup).toContain("已降至每分钟 300 字");
  expect(markup).toContain("本次生成：每分钟 300 字");
  expect(markup).toContain('aria-label="人工补时缺口"');
  expect(markup).toContain('data-blocks-production="false"');
  expect(markup).toContain("仍需人工补足 12.7 秒");
  expect(markup).toContain("可以继续后续制作，并在剪辑时补足。");
  expect(markup).toContain(">锁定旁白<");
});

test("a ready draft whose local rate changed needs regeneration instead of offering lock", () => {
  const markup = renderWorkspace({
    snapshot: snapshot({ status: "ready_to_lock" }),
    settings: { ...settings, preferredCharactersPerMinute: 360 },
  });

  expect(markup).toContain("设置已更改，需要重新生成");
  expect(markup).toContain(">生成旁白<");
  expect(markup).not.toContain(">锁定旁白<");
});

test("restoring the voice and pauses that produced a ready draft restores lock", () => {
  const readyDraft = snapshot({ status: "ready_to_lock" });
  const changedMarkup = renderWorkspace({
    snapshot: readyDraft,
    settings: {
      ...settings,
      voiceId: "Chinese (Mandarin)_Mature_Woman",
      voiceGender: "female",
      pausesSeconds: { ...settings.pausesSeconds, paragraph: 0.8 },
    },
  });

  expect(changedMarkup).toContain("设置已更改，需要重新生成");
  expect(changedMarkup).not.toContain(">锁定旁白<");

  const restoredMarkup = renderWorkspace({
    snapshot: readyDraft,
    settings,
  });
  expect(restoredMarkup).not.toContain("设置已更改，需要重新生成");
  expect(restoredMarkup).toContain(">锁定旁白<");
});

test("adding or removing a pronunciation entry makes a ready draft stale until the generated dictionary is restored", () => {
  const generatedDictionary = [
    { term: "韩立", pronunciation: "han2 li4" },
  ];
  const readyDraft = snapshot({
    status: "ready_to_lock",
    settings: {
      ...providerSettings,
      pronunciationDictionary: generatedDictionary,
    },
  });

  const addedMarkup = renderWorkspace({
    snapshot: readyDraft,
    settings: {
      ...settings,
      pronunciationDictionary: [
        ...generatedDictionary,
        { term: "掌天瓶", pronunciation: "zhang3 tian1 ping2" },
      ],
    },
  });
  expect(addedMarkup).toContain("发音词典");
  expect(addedMarkup).toContain('value="韩立"');
  expect(addedMarkup).toContain('value="han2 li4"');
  expect(addedMarkup).toContain('maxLength="100"');
  expect(addedMarkup).toContain('maxLength="200"');
  expect(addedMarkup).toContain(">添加词条<");
  expect(addedMarkup).toContain(">删除<");
  expect(addedMarkup).toContain("设置已更改，需要重新生成");
  expect(addedMarkup).not.toContain(">锁定旁白<");

  const removedMarkup = renderWorkspace({
    snapshot: readyDraft,
    settings: { ...settings, pronunciationDictionary: [] },
  });
  expect(removedMarkup).toContain("设置已更改，需要重新生成");
  expect(removedMarkup).not.toContain(">锁定旁白<");

  const restoredMarkup = renderWorkspace({
    snapshot: readyDraft,
    settings: { ...settings, pronunciationDictionary: generatedDictionary },
  });
  expect(restoredMarkup).not.toContain("设置已更改，需要重新生成");
  expect(restoredMarkup).toContain(">锁定旁白<");
});

test("the pronunciation dictionary stops adding entries at the 200-entry boundary", () => {
  const pronunciationDictionary = Array.from({ length: 200 }, (_, index) => ({
    term: `词语${index}`,
    pronunciation: `du2 yin1 ${index}`,
  }));
  const markup = renderWorkspace({
    settings: { ...settings, pronunciationDictionary },
  });

  expect(markup).toContain("200 条");
  expect(markup).toContain("已达到 200 条上限。");
  expect(markup).toMatch(
    /<button class="button button-secondary narration-pronunciation-add" type="button" disabled="">添加词条<\/button>/u,
  );
});

test("a locked master renders readable sentence timing as an accessible list", () => {
  const markup = renderWorkspace({
    snapshot: snapshot({
      status: "locked",
      master: {
        schemaVersion: 1,
        id: "narration_master_fixture",
        projectId: "project_fixture",
        sourceId: "source_fixture",
        spokenTextSha256: "a".repeat(64),
        lockedAt: "2026-07-28T00:00:00.000Z",
        fps: 30,
        durationFrames: 300,
        provider: "minimax",
        model: "speech-fixture",
        voice: { id: settings.voiceId, gender: settings.voiceGender },
        charactersPerMinute: 320,
        pausesSeconds: settings.pausesSeconds,
        audio: {
          path: "narration/source_fixture/master.mp3",
          sha256: "b".repeat(64),
          mediaType: "audio/mpeg",
          format: "mp3",
          sampleRateHz: 32_000,
          channels: 1,
        },
        timestamps: {
          path: "narration/source_fixture/timestamps.json",
          sha256: "c".repeat(64),
          format: "normalized_frames_v1",
          segments: [
            {
              id: "narration_timing_first",
              text: "天地初开。",
              startFrame: 0,
              endFrame: 90,
            },
            {
              id: "narration_timing_second",
              text: "少年醒来。",
              startFrame: 120,
              endFrame: 300,
            },
          ],
        },
      },
    }),
  });

  expect(markup).toContain('aria-label="句段时间"');
  expect(markup).toContain("天地初开。");
  expect(markup).toContain("0:00.0 至 0:03.0");
  expect(markup).toContain("少年醒来。");
  expect(markup).toContain("0:04.0 至 0:10.0");
});

test("a generated formal draft prioritizes readable sentence timing over a waveform", () => {
  const markup = renderWorkspace({
    snapshot: snapshot({
      status: "ready_to_lock",
      draftReview: {
        generationId: "narration_generation_review_fixture",
        durationFrames: 300,
        mediaType: "audio/mpeg",
        timingSegments: [
          {
            id: "narration_timing_review_first",
            text: "先听完整旁白。",
            startFrame: 0,
            endFrame: 120,
          },
          {
            id: "narration_timing_review_second",
            text: "确认后再锁定。",
            startFrame: 150,
            endFrame: 300,
          },
        ],
      },
    }),
    draftAudioUrl:
      "static-comic-media://audio/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  });

  expect(markup).toContain('aria-label="正式旁白审听"');
  expect(markup).toContain(
    'src="static-comic-media://audio/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"',
  );
  expect(markup).not.toContain("narration-waveform");
  expect(markup).not.toContain("正式旁白波形");
  expect(markup).toContain('aria-label="句段时间"');
  expect(markup).toContain("先听完整旁白。");
  expect(markup).toContain("0:00.0 至 0:04.0");
  expect(markup).toContain("确认后再锁定。");
  expect(markup).toContain(">锁定旁白<");
  expect(markup).not.toContain("锁定旁白后显示句段时间");
});

test("playback only highlights the sentence under the playhead", () => {
  const segments = [
    { id: "first", startFrame: 0, endFrame: 90 },
    { id: "second", startFrame: 90, endFrame: 180 },
  ];

  expect(activeNarrationSegmentIdFor(segments, 30, 0, true)).toBe("first");
  expect(activeNarrationSegmentIdFor(segments, 30, 3, true)).toBe("second");
  expect(activeNarrationSegmentIdFor(segments, 30, 3, false)).toBeNull();
  expect(activeNarrationSegmentIdFor(segments, 30, 8, true)).toBeNull();
});

test("a running generation exposes calm progress and one cancellation action", () => {
  const markup = renderWorkspace({
    snapshot: snapshot({ status: "processing" }),
  });

  expect(markup).toContain('aria-busy="true"');
  expect(markup).toContain("正在生成旁白…");
  expect(markup).toContain(">取消<");
  expect(markup).not.toContain(">锁定旁白<");
  expect(markup).not.toContain(">生成旁白<");
});

test("preview progress, playback and failure each have an accessible status", () => {
  const runningMarkup = renderWorkspace({
    snapshot: snapshot({ preview: { status: "generating" } }),
  });
  expect(runningMarkup).toContain('role="progressbar"');
  expect(runningMarkup).toContain('aria-label="旁白试听进度"');
  expect(runningMarkup).toContain("正在生成试听…");
  expect(runningMarkup).toContain(">取消<");
  expect(runningMarkup).not.toContain(">生成旁白<");

  const readyMarkup = renderWorkspace({
    snapshot: snapshot({
      preview: {
        status: "ready",
        mediaType: "audio/mpeg",
        durationMilliseconds: 9_000,
      },
    }),
    previewUrl: "blob:narration-preview-fixture",
  });
  expect(readyMarkup).toContain("试听已生成");
  expect(readyMarkup).toContain('aria-label="旁白试听"');
  expect(readyMarkup).toContain('src="blob:narration-preview-fixture"');

  const failedMarkup = renderWorkspace({
    snapshot: snapshot({
      preview: {
        status: "failed",
        problem: { code: "preview.private_failure", retryable: true },
      },
    }),
  });
  expect(failedMarkup).toContain("试听未生成");
  expect(failedMarkup).toContain(
    "请检查声音设置或网络连接，然后再试一次。",
  );
  expect(failedMarkup).not.toContain("preview.private_failure");

  const timedOutMarkup = renderWorkspace({
    snapshot: snapshot({
      preview: {
        status: "failed",
        problem: { code: "narration.preview_timed_out", retryable: true },
      },
    }),
  });
  expect(timedOutMarkup).toContain("试听生成超时");
  expect(timedOutMarkup).toContain(
    "MiniMax 未在预期时间内返回。请再试一次。",
  );
  expect(timedOutMarkup).toContain(">再试一次<");
  expect(timedOutMarkup).not.toContain("narration.preview_timed_out");
});

test("a failed generation offers retry copy without exposing its raw problem code", () => {
  const markup = renderWorkspace({
    snapshot: snapshot({
      status: "failed",
      problem: { code: "provider.private_failure", retryable: true },
    }),
  });

  expect(markup).toContain('role="alert"');
  expect(markup).toContain("旁白生成未完成");
  expect(markup).toContain(">再试一次<");
  expect(markup).not.toContain("provider.private_failure");
});

test.each([
  "narration.checkpoint_invalid",
  "narration.artifact_invalid",
])("a non-retryable failure never falls through to paid generation: %s", (code) => {
  const markup = renderWorkspace({
    snapshot: snapshot({
      status: "failed",
      problem: { code, retryable: false },
    }),
  });

  expect(markup).not.toContain(">再试一次<");
  expect(markup).not.toContain(">生成旁白<");
  expect(markup).not.toContain(">我已确认，重新生成<");
});

test("a credential rejection requires an explicit confirmation and a safe state before formal narration can be resubmitted", () => {
  const safeMarkup = renderWorkspace({
    snapshot: snapshot({
      status: "failed",
      problem: { code: "narration.credentials_rejected", retryable: false },
      preTaskResubmissionAllowed: true,
    }),
  });

  expect(safeMarkup).toContain(">我已更新服务设置，重新生成<");
  expect(safeMarkup).not.toContain(">再试一次<");
  expect(safeMarkup).not.toContain(">生成旁白<");
  expect(safeMarkup).not.toContain(">我已确认，重新生成<");

  const unsafeMarkup = renderWorkspace({
    snapshot: snapshot({
      status: "failed",
      problem: { code: "narration.credentials_rejected", retryable: false },
      preTaskResubmissionAllowed: false,
    }),
  });

  expect(unsafeMarkup).not.toContain(">我已更新服务设置，重新生成<");
  expect(unsafeMarkup).not.toContain(">再试一次<");
  expect(unsafeMarkup).not.toContain(">生成旁白<");
});

test("a pre-task provider rejection explains the configuration issue and permits an explicit corrected submission", () => {
  const blockedMarkup = renderWorkspace({
    snapshot: snapshot({
      status: "failed",
      problem: { code: "narration.provider_rejected", retryable: false },
    }),
  });

  expect(blockedMarkup).toContain("语音服务未接受当前旁白配置");
  expect(blockedMarkup).toContain(
    "请确认旁白模型、声音和服务区域与当前账号可用资源一致后，再重新生成。",
  );
  expect(blockedMarkup).not.toContain("请检查网络连接");
  expect(blockedMarkup).not.toContain(">我已更新服务设置，重新生成<");

  const correctedMarkup = renderWorkspace({
    snapshot: snapshot({
      status: "failed",
      preTaskResubmissionAllowed: true,
      problem: { code: "narration.provider_rejected", retryable: false },
    }),
  });

  expect(correctedMarkup).toContain(">我已更新服务设置，重新生成<");
});

test("a domain-proven pre-task configuration correction permits resubmission only after the local narration settings change", () => {
  const configurationCorrectionSnapshot = {
    ...snapshot({
      status: "failed",
      problem: { code: "narration.provider_rejected", retryable: false },
    }),
    preTaskConfigurationCorrectionAllowed: true,
  } as SourceNarrationSnapshot & {
    preTaskConfigurationCorrectionAllowed: true;
  };

  const unchangedMarkup = renderWorkspace({
    snapshot: configurationCorrectionSnapshot,
  });
  expect(unchangedMarkup).not.toContain(">我已更新服务设置，重新生成<");

  const correctedMarkup = renderWorkspace({
    snapshot: configurationCorrectionSnapshot,
    settings: {
      ...settings,
      voiceId: "Chinese (Mandarin)_Mature_Woman",
      voiceGender: "female",
    },
  });
  expect(correctedMarkup).toContain(">我已更新服务设置，重新生成<");
});

test("a local service-setting failure permits one explicit pre-task resubmission after settings change", () => {
  const markup = renderWorkspace({
    snapshot: snapshot({
      status: "failed",
      preTaskResubmissionAllowed: true,
      problem: {
        code: "narration.configuration_unavailable",
        retryable: false,
      },
    }),
  });

  expect(markup).toContain("无法读取旁白服务设置");
  expect(markup).toContain(">打开设置<");
  expect(markup).toContain(">我已更新服务设置，重新生成<");
  expect(markup).not.toContain(">再试一次<");
});

test("a safe credential resubmission invokes the formal retry action", async () => {
  const retry = vi.fn();
  const safeWorkspace = NarrationWorkspace(
    workspaceProps({
      snapshot: snapshot({
        status: "failed",
        preTaskResubmissionAllowed: true,
        problem: {
          code: "narration.credentials_rejected",
          retryable: false,
        },
      }),
      onRetry: retry,
    }),
  );
  const action = findButton(safeWorkspace, "我已更新服务设置，重新生成");
  expect(action).not.toBeNull();
  action!.props.onClick?.();
  await vi.waitFor(() =>
    expect(retry).toHaveBeenCalledWith({
      confirmLockedMasterInvalidation: false,
    }),
  );

  const unsafeWorkspace = NarrationWorkspace(
    workspaceProps({
      snapshot: snapshot({
        status: "failed",
        preTaskResubmissionAllowed: false,
        problem: {
          code: "narration.credentials_rejected",
          retryable: false,
        },
      }),
    }),
  );
  expect(
    findButton(unsafeWorkspace, "我已更新服务设置，重新生成"),
  ).toBeNull();
});

test("an uncertain paid submission hides blind retry and requires a dedicated confirmation", () => {
  const markup = renderWorkspace({
    snapshot: snapshot({
      status: "failed",
      generationId: "narration_generation_uncertain_fixture",
      problem: {
        code: "narration.submission_uncertain",
        retryable: false,
      },
    }),
  });

  expect(markup).toContain("等待确认语音任务");
  expect(markup).toContain(
    "上次请求可能已被语音服务接收。重新提交可能产生重复任务和费用。请先确认语音任务状态。",
  );
  expect(markup).toContain(">我已确认，重新生成<");
  expect(markup).not.toContain(">再试一次<");
  expect(markup).not.toContain(">生成旁白<");
});

test("an uncertain submission without a generation identity exposes no paid generation action", () => {
  const markup = renderWorkspace({
    snapshot: snapshot({
      status: "failed",
      problem: {
        code: "narration.submission_uncertain",
        retryable: false,
      },
    }),
  });

  expect(markup).toContain("等待确认语音任务");
  expect(markup).toContain("语音任务状态待确认");
  expect(markup).not.toContain(">我已确认，重新生成<");
  expect(markup).not.toContain(">再试一次<");
  expect(markup).not.toContain(">生成旁白<");
});

test("a transient workspace problem cannot hide an uncertain paid submission", () => {
  const markup = renderWorkspace({
    snapshot: snapshot({
      status: "failed",
      generationId: "narration_generation_uncertain_transient_problem",
      problem: {
        code: "narration.submission_uncertain",
        retryable: false,
      },
    }),
    problemCode: "narration.reload_failed",
  });

  expect(markup).toContain("语音任务状态待确认");
  expect(markup).toContain(">我已确认，重新生成<");
  expect(markup).not.toContain(">再试一次<");
  expect(markup).not.toContain(">生成旁白<");
  expect(markup).not.toContain(">重新载入<");
});

test("uncertain submission confirmation is bound to one generation and is never reused", async () => {
  const confirm = vi
    .fn<(generationId: string) => Promise<boolean>>()
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce(false);
  const action = vi.fn<(generationId: string) => Promise<void>>();
  const generationId = "narration_generation_uncertain_confirmation";

  await expect(
    runWithUncertainNarrationSubmissionGuard(generationId, confirm, action),
  ).resolves.toBe(true);
  await expect(
    runWithUncertainNarrationSubmissionGuard(generationId, confirm, action),
  ).resolves.toBe(false);

  expect(confirm).toHaveBeenCalledTimes(2);
  expect(confirm).toHaveBeenNthCalledWith(1, generationId);
  expect(confirm).toHaveBeenNthCalledWith(2, generationId);
  expect(action).toHaveBeenCalledOnce();
  expect(action).toHaveBeenCalledWith(generationId);
});

test("the uncertain submission dialog defaults to keeping the previous task", () => {
  const markup = renderToStaticMarkup(
    createElement(NarrationSubmissionUncertainDialog, {
      generationId: "narration_generation_uncertain_dialog",
      onDecision: vi.fn(),
    }),
  );

  expect(markup).toContain("可能重复生成旁白");
  expect(markup).toContain(
    "如果语音服务已接收上一次任务，再次生成可能产生重复任务和费用。仅在确认没有可用任务后继续。",
  );
  expect(markup).toMatch(/<button[^>]*autofocus=""[^>]*>暂不生成<\/button>/u);
  expect(markup).toContain(">仍要重新生成<");
  expect(markup).not.toContain("narration_generation_uncertain_dialog");
});

test("remote credential, local settings, and output problems use distinct Chinese recovery copy", () => {
  const credentialMarkup = renderWorkspace({
    snapshot: snapshot({
      status: "failed",
      problem: { code: "narration.credentials_rejected", retryable: false },
    }),
    onOpenSettings: vi.fn(),
  });
  expect(credentialMarkup).toContain("无法使用语音服务");
  expect(credentialMarkup).toContain(
    "语音服务未接受当前 API 密钥或服务区域。请在设置中确认 API 密钥来源与服务区域一致，然后再试一次。"
  );
  expect(credentialMarkup).toContain(">打开设置<");
  expect(credentialMarkup).not.toContain(">再试一次<");
  expect(credentialMarkup).not.toContain("narration.credentials_rejected");

  const configurationMarkup = renderWorkspace({
    snapshot: snapshot({
      status: "failed",
      problem: {
        code: "narration.configuration_unavailable",
        retryable: false,
      },
    }),
    onOpenSettings: vi.fn(),
  });
  expect(configurationMarkup).toContain("无法读取旁白服务设置");
  expect(configurationMarkup).toContain(
    "服务区域未加载。请重新载入设置后再试一次。",
  );
  expect(configurationMarkup).toContain(">打开设置<");
  expect(configurationMarkup).not.toContain(
    "narration.configuration_unavailable",
  );

  const unavailableCredentialMarkup = renderWorkspace({
    snapshot: snapshot({
      status: "failed",
      problem: {
        code: "narration.credentials_unavailable",
        retryable: false,
      },
    }),
    onOpenSettings: vi.fn(),
  });
  expect(unavailableCredentialMarkup).toContain("无法使用语音服务密钥");
  expect(unavailableCredentialMarkup).toContain(
    "未找到或无法读取 API 密钥。请打开设置并保存有效的 API 密钥后再试一次。",
  );
  expect(unavailableCredentialMarkup).toContain(">打开设置<");
  expect(unavailableCredentialMarkup).not.toContain(
    "narration.credentials_unavailable",
  );

  const outputMarkup = renderWorkspace({
    snapshot: snapshot({
      status: "failed",
      problem: { code: "narration.artifact_invalid", retryable: false },
    }),
  });
  expect(outputMarkup).toContain("旁白文件无法使用");
  expect(outputMarkup).toContain("语音服务返回的文件暂时无法读取。");
  expect(outputMarkup).not.toContain(">再试一次<");
  expect(outputMarkup).not.toContain(">重新下载已生成的旁白<");
  expect(outputMarkup).not.toContain("narration.artifact_invalid");
});

test("a recorded provider output exposes a download-only recovery action", () => {
  const markup = renderWorkspace({
    snapshot: snapshot({
      status: "failed",
      existingDownloadRetryAllowed: true,
      problem: { code: "narration.artifact_invalid", retryable: false },
    }),
    settings: {
      ...settings,
      preferredCharactersPerMinute: 360,
    },
  });

  expect(markup).toContain(">重新下载已生成的旁白<");
  expect(markup).not.toContain(">再试一次<");
});

test("a recoverable lock problem reloads the snapshot instead of exposing an internal code", () => {
  const markup = renderWorkspace({
    snapshot: snapshot({ status: "ready_to_lock" }),
    problemCode: "narration.lock_failed",
  });

  expect(markup).toContain("无法锁定旁白");
  expect(markup).toContain("生成结果仍保留。请重新载入后再试一次。");
  expect(markup).toContain(">重新载入<");
  expect(markup).not.toContain("narration.lock_failed");
});

test("a settings invalidation failure says the locked authority was preserved", () => {
  const markup = renderWorkspace({
    snapshot: snapshot({
      status: "locked",
      master: {
        schemaVersion: 1,
        id: "narration_master_fixture",
        projectId: "project_fixture",
        sourceId: "source_fixture",
        spokenTextSha256: "a".repeat(64),
        lockedAt: "2026-07-28T00:00:00.000Z",
        fps: 30,
        durationFrames: 300,
        provider: "minimax",
        model: "speech-fixture",
        voice: { id: settings.voiceId, gender: settings.voiceGender },
        charactersPerMinute: 320,
        pausesSeconds: settings.pausesSeconds,
        audio: {
          path: "narration/source_fixture/master.mp3",
          sha256: "b".repeat(64),
          mediaType: "audio/mpeg",
          format: "mp3",
          sampleRateHz: 32_000,
          channels: 1,
        },
        timestamps: {
          path: "narration/source_fixture/timestamps.json",
          sha256: "c".repeat(64),
          format: "normalized_frames_v1",
          segments: [],
        },
      },
    }),
    problemCode: "narration.invalidation_failed",
  });

  expect(markup).toContain("无法修改旁白设置");
  expect(markup).toContain("当前旁白母版仍保留。请重新载入后再试一次。");
  expect(markup).toContain("重新载入");
  expect(markup).not.toContain("narration.invalidation_failed");
});

test("an unsynced Project revision blocks narration commands while keeping reload available", () => {
  const markup = renderWorkspace({
    snapshot: snapshot({ status: "stale", master: null }),
    problemCode: "narration.project_reload_required",
    recoveryOnly: true,
  });

  expect(markup).toContain("项目状态需要重新载入");
  expect(markup).toContain(
    "旁白设置已更新，但项目版本尚未同步。重新载入后可继续操作。",
  );
  expect(markup).toMatch(
    /class="narration-voice-choice"[^>]*aria-pressed="true" disabled=""/u,
  );
  expect(markup).toMatch(
    /<button class="button button-secondary" type="button" disabled="">生成试听<\/button>/u,
  );
  expect(markup).toMatch(
    /<button class="button button-primary" type="button" disabled="">生成旁白<\/button>/u,
  );
  expect(markup).toContain(
    '<button class="button button-secondary problem-action" type="button">重新载入</button>',
  );
});

test("a query failure remains visible even before a narration snapshot is available", () => {
  const markup = renderWorkspace({
    snapshot: null,
    problemCode: "source.narration_failed",
  });

  expect(markup).toContain('role="alert"');
  expect(markup).toContain("无法读取旁白状态");
  expect(markup).toContain("已有内容不会更改。请重新载入。");
  expect(markup).toContain(">重新载入<");
  expect(markup).not.toContain("source.narration_failed");
});

test("locked-master changes run only after the parent confirmation callback approves invalidation", async () => {
  const action = vi.fn();
  const rejectInvalidation = vi.fn().mockResolvedValue(false);

  await expect(
    runWithNarrationMasterGuard(
      true,
      "generate",
      rejectInvalidation,
      action,
    ),
  ).resolves.toBe(false);
  expect(rejectInvalidation).toHaveBeenCalledWith("generate");
  expect(action).not.toHaveBeenCalled();

  const confirmInvalidation = vi.fn().mockResolvedValue(true);
  await expect(
    runWithNarrationMasterGuard(
      true,
      "settings",
      confirmInvalidation,
      action,
    ),
  ).resolves.toBe(true);
  expect(confirmInvalidation).toHaveBeenCalledWith("settings");
  expect(action).toHaveBeenLastCalledWith({
    confirmLockedMasterInvalidation: true,
  });

  await runWithNarrationMasterGuard(
    false,
    "retry",
    confirmInvalidation,
    action,
  );
  expect(confirmInvalidation).toHaveBeenCalledTimes(1);
  expect(action).toHaveBeenLastCalledWith({
    confirmLockedMasterInvalidation: false,
  });
});
