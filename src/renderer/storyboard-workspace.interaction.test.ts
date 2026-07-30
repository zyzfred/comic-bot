import {
  createElement,
  Fragment,
  useState,
  type Dispatch,
  type ReactElement,
  type ReactNode,
  type SetStateAction,
} from "react";
import { beforeEach, expect, test, vi } from "vitest";

import type { CharacterDesignCatalogDocument } from "../shared/character-design-contract";
import type { EpisodeStoryboardSnapshot } from "../shared/storyboard-api";

const hookHarness = vi.hoisted(() => ({
  activeComponent: null as string | null,
  cursor: 0,
  states: new Map<string, unknown[]>(),
}));

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useState: <T,>(initialState: T | (() => T)) => {
      const component = hookHarness.activeComponent;
      if (component === null) {
        throw new Error();
      }
      let values = hookHarness.states.get(component);
      if (values === undefined) {
        values = [];
        hookHarness.states.set(component, values);
      }
      const index = hookHarness.cursor;
      hookHarness.cursor += 1;
      if (!(index in values)) {
        values[index] =
          typeof initialState === "function"
            ? (initialState as () => T)()
            : initialState;
      }
      const setState: Dispatch<SetStateAction<T>> = (next) => {
        const current = values![index] as T;
        values![index] =
          typeof next === "function"
            ? (next as (value: T) => T)(current)
            : next;
      };
      return [values[index] as T, setState] as const;
    },
  };
});

import {
  StoryboardShotInspector,
  StoryboardWorkspace,
} from "./storyboard-workspace";

const snapshot: EpisodeStoryboardSnapshot = {
  projectRevision: "a".repeat(64),
  episodeId: "episode_fixture",
  timelineRevision: 7,
  storyboardRevision: 3,
  promptManifestRevision: 2,
  status: "ready",
  approvalStatus: "approved",
  fps: 30,
  durationFrames: 210,
  primaryAspectRatio: "9:16",
  allowedSourceRatios: ["9:16", "3:4"],
  projectImageModel: "jimeng-4.6",
  problem: null,
  shots: [
    {
      id: "shot_first",
      startFrame: 0,
      endFrame: 90,
      narrationSegmentIds: ["narration_segment_first"],
      narrationExcerpt: "寒风掠过山口。",
      narrativeBeat: "少年踏入山道",
      visualDescription: "远景中的少年走向山口",
      scene: "山口",
      characters: ["少年"],
      action: "前行",
      expression: "警觉",
      composition: "远景",
      lighting: "冷色晨光",
      props: [],
      characterStateIds: ["character_state_young"],
      textIdentityIds: ["identity_mountain_pass"],
      sourceRatio: "3:4",
      imageModel: "jimeng-4.6",
      motion: motion("slow_push_in"),
      promptId: "prompt_first",
      prompt: "少年走向寒冷山口",
      negativePrompt: "现代建筑",
      promptStatus: "ready",
      userEdited: false,
      problem: null,
    },
    {
      id: "shot_second",
      startFrame: 90,
      endFrame: 210,
      narrationSegmentIds: ["narration_segment_second"],
      narrationExcerpt: "崖壁忽然出现在眼前。",
      narrativeBeat: "险境显露",
      visualDescription: "低机位仰视陡峭崖壁",
      scene: "碎骨崖",
      characters: ["少年"],
      action: "抬头",
      expression: "震惊",
      composition: "低机位",
      lighting: "暮色",
      props: ["岩壁"],
      characterStateIds: ["character_state_young"],
      textIdentityIds: ["identity_broken_bone_cliff"],
      sourceRatio: "9:16",
      imageModelOverride: "jimeng-4.5",
      imageModel: "jimeng-4.5",
      motion: motion("pan_vertical"),
      promptId: "prompt_second",
      prompt: "低机位仰视碎骨崖",
      negativePrompt: "现代服饰",
      promptStatus: "ready",
      userEdited: true,
      problem: null,
    },
  ],
};

const timingSnapshot = {
  ...snapshot,
  durationFrames: 300,
  shots: [
    snapshot.shots[0]!,
    { ...snapshot.shots[1]!, id: "shot_middle" },
    {
      ...snapshot.shots[1]!,
      id: "shot_last",
      startFrame: 210,
      endFrame: 300,
      narrationSegmentIds: ["narration_segment_last"],
      promptId: "prompt_last",
    },
  ],
} satisfies EpisodeStoryboardSnapshot;

const characterCatalog = {
  schemaVersion: 1,
  projectId: "project_fixture",
  sourceId: "source_fixture",
  sourceSha256: "b".repeat(64),
  analysisSha256: "c".repeat(64),
  agentRunId: "agent_run_fixture",
  revision: 2,
  protagonists: [
    {
      id: "protagonist_young_traveler",
      name: "少年",
      aliases: [],
      states: [
        {
          id: "character_state_young",
          label: "山行装",
          triggerDescription: "进入山道后",
          characterDesignId: "character_design_young",
        },
        {
          id: "character_state_wounded",
          label: "负伤",
          triggerDescription: "跌落后",
          characterDesignId: "character_design_wounded",
        },
      ],
    },
  ],
  characterDesigns: [
    {
      id: "character_design_young",
      stateId: "character_state_young",
      identityPrompt: "少年身穿深色山行装",
      localReferences: [],
      approvalStatus: "approved",
      userEdited: false,
    },
    {
      id: "character_design_wounded",
      stateId: "character_state_wounded",
      identityPrompt: "少年额角带伤，山行装破损",
      localReferences: [],
      approvalStatus: "approved",
      userEdited: false,
    },
  ],
  textIdentities: [
    {
      id: "identity_mountain_pass",
      kind: "setting",
      name: "寒风山口",
      aliases: [],
      description: "常年覆雪的狭窄山口",
      approvalStatus: "approved",
      userEdited: false,
    },
    {
      id: "identity_old_bridge",
      kind: "setting",
      name: "断索古桥",
      aliases: [],
      description: "横跨深谷的残破索桥",
      approvalStatus: "approved",
      userEdited: false,
    },
  ],
} satisfies CharacterDesignCatalogDocument;

beforeEach(() => {
  hookHarness.activeComponent = null;
  hookHarness.cursor = 0;
  hookHarness.states.clear();
});

test("列表、网格与时间线共享同一个镜头选中态和检查器", () => {
  let tree = renderHarness();

  clickByAriaLabel(tree, "选择镜头 2");
  tree = renderHarness();
  expect(currentShotText(tree)).toContain("低机位仰视陡峭崖壁");
  expect(regionExists(tree, "分镜列表")).toBe(true);
  expect(textContent(region(tree, "镜头检查器"))).toContain("镜头 2");
  expect(controlByName(tree, "narrative-beat")?.props.value).toBe("险境显露");

  clickButton(tree, "网格");
  tree = renderHarness();
  expect(regionExists(tree, "分镜列表")).toBe(false);
  expect(regionExists(tree, "分镜网格")).toBe(true);
  expect(currentShotText(tree)).toContain("低机位仰视陡峭崖壁");
  expect(textContent(region(tree, "镜头检查器"))).toContain("镜头 2");

  clickButton(tree, "时间线");
  tree = renderHarness();
  expect(regionExists(tree, "分镜网格")).toBe(false);
  expect(regionExists(tree, "分镜时间线")).toBe(true);
  expect(currentShotText(tree)).toContain("低机位仰视陡峭崖壁");
  expect(textContent(region(tree, "镜头检查器"))).toContain("镜头 2");
});

test.each([
  ["取消", false, 0],
  ["确认", true, 1],
] as const)(
  "未保存草稿时点击其他镜头选择%s后保持正确焦点",
  (_choice, switched, focusedIndex) => {
    const selectShot = vi.fn(() => switched);
    const tree = resolveNode(
      createElement(StoryboardWorkspace, {
        snapshot,
        episodeOptions: [{ id: "episode_fixture", label: "第 01 集" }],
        selectedEpisodeId: "episode_fixture",
        selectedShotId: "shot_first",
        draftDirty: true,
        loading: false,
        operation: null,
        problemCode: null,
        onSelectEpisode: vi.fn(),
        onSelectShot: selectShot,
        onGenerate: vi.fn(),
        onChangeProjectImageModel: vi.fn(),
        onReload: vi.fn(),
        onRetryShot: vi.fn(),
        onApprove: vi.fn(),
      }),
      `protected-click-${String(switched)}`,
    );
    const focusers = [{ focus: vi.fn() }, { focus: vi.fn() }];

    clickShotByAriaLabel(tree, "选择镜头 2", focusers);

    expect(selectShot).toHaveBeenCalledWith("shot_second");
    expect(focusers[focusedIndex]!.focus).toHaveBeenCalledOnce();
    expect(focusers[1 - focusedIndex]!.focus).not.toHaveBeenCalled();
  },
);

test.each([
  ["取消", false],
  ["确认", true],
] as const)(
  "未保存草稿时方向键选择%s后保持正确焦点",
  (_choice, switched) => {
    const selectShot = vi.fn(() => switched);
    const tree = resolveNode(
      createElement(StoryboardWorkspace, {
        snapshot,
        episodeOptions: [{ id: "episode_fixture", label: "第 01 集" }],
        selectedEpisodeId: "episode_fixture",
        selectedShotId: "shot_first",
        draftDirty: true,
        loading: false,
        operation: null,
        problemCode: null,
        onSelectEpisode: vi.fn(),
        onSelectShot: selectShot,
        onGenerate: vi.fn(),
        onChangeProjectImageModel: vi.fn(),
        onReload: vi.fn(),
        onRetryShot: vi.fn(),
        onApprove: vi.fn(),
      }),
      `protected-keyboard-${String(switched)}`,
    );
    const focusers = [{ focus: vi.fn() }, { focus: vi.fn() }];
    const preventDefault = vi.fn();

    keyDownByAriaLabel(
      tree,
      "选择镜头 1",
      "ArrowRight",
      focusers,
      preventDefault,
    );

    expect(selectShot).toHaveBeenCalledWith("shot_second");
    expect(preventDefault).toHaveBeenCalledOnce();
    if (switched) {
      expect(focusers[1]!.focus).toHaveBeenCalledOnce();
    } else {
      expect(focusers[0]!.focus).not.toHaveBeenCalled();
      expect(focusers[1]!.focus).not.toHaveBeenCalled();
    }
  },
);

test.each([
  ["列表", "ArrowRight", null, "选择镜头 1", "shot_second", 1],
  ["网格", "ArrowDown", "网格", "选择镜头 1", "shot_second", 1],
  ["时间线", "ArrowLeft", "时间线", "选择镜头 1", "shot_second", 1],
  ["列表", "ArrowUp", null, "选择镜头 2", "shot_first", 0],
] as const)(
  "%s视图用 %s 选择相邻镜头并把焦点移到新镜头",
  (_view, key, viewButton, selectedLabel, expectedShotId, focusedIndex) => {
    const selectShot = vi.fn();
    const renderWorkspace = () =>
      resolveNode(
        createElement(StoryboardWorkspace, {
          snapshot,
          episodeOptions: [{ id: "episode_fixture", label: "第 01 集" }],
          selectedEpisodeId: "episode_fixture",
          selectedShotId:
            selectedLabel === "选择镜头 1" ? "shot_first" : "shot_second",
          draftDirty: false,
          loading: false,
          operation: null,
          problemCode: null,
          onSelectEpisode: vi.fn(),
          onSelectShot: selectShot,
          onGenerate: vi.fn(),
          onChangeProjectImageModel: vi.fn(),
          onReload: vi.fn(),
          onRetryShot: vi.fn(),
          onApprove: vi.fn(),
        }),
        "keyboard-workspace",
      );
    let tree = renderWorkspace();
    if (viewButton !== null) {
      clickButton(tree, viewButton);
      tree = renderWorkspace();
    }
    const focusers = [{ focus: vi.fn() }, { focus: vi.fn() }];
    const preventDefault = vi.fn();

    keyDownByAriaLabel(tree, selectedLabel, key, focusers, preventDefault);

    expect(selectShot).toHaveBeenCalledWith(expectedShotId);
    expect(focusers[focusedIndex]!.focus).toHaveBeenCalledOnce();
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(controlByAriaLabel(tree, selectedLabel)?.props.tabIndex).toBe(0);
  },
);

test("空分镜工作区从当前分集触发生成", () => {
  const generate = vi.fn();
  const tree = resolveNode(
    createElement(StoryboardWorkspace, {
      snapshot: {
        ...snapshot,
        storyboardRevision: null,
        promptManifestRevision: null,
        status: "empty",
        approvalStatus: null,
        shots: [],
      },
      episodeOptions: [{ id: "episode_fixture", label: "第 01 集" }],
      selectedEpisodeId: "episode_fixture",
      selectedShotId: null,
      draftDirty: false,
      loading: false,
      operation: null,
      problemCode: null,
      onSelectEpisode: vi.fn(),
      onSelectShot: vi.fn(),
      onGenerate: generate,
      onChangeProjectImageModel: vi.fn(),
      onReload: vi.fn(),
      onRetryShot: vi.fn(),
      onApprove: vi.fn(),
    }),
    "empty-workspace",
  );

  expect(textContent(tree)).toContain("还没有分镜");
  clickButton(tree, "生成分镜");
  expect(generate).toHaveBeenCalledWith("manual");
});

test("Storyboard 工作区显示并更新 Project 默认即梦模型", () => {
  const updateProjectImageModel = vi.fn();
  const renderWorkspace = (updating: boolean, draftDirty = false) =>
    resolveNode(
      createElement(StoryboardWorkspace, {
        snapshot,
        episodeOptions: [{ id: "episode_fixture", label: "第 01 集" }],
        selectedEpisodeId: "episode_fixture",
        selectedShotId: "shot_first",
        draftDirty,
        loading: false,
        operation: updating ? { kind: "update_project_model" } : null,
        problemCode: null,
        onSelectEpisode: vi.fn(),
        onSelectShot: vi.fn(),
        onGenerate: vi.fn(),
        onChangeProjectImageModel: updateProjectImageModel,
        onReload: vi.fn(),
        onRetryShot: vi.fn(),
        onApprove: vi.fn(),
      }),
      `project-model-workspace-${String(updating)}`,
    );
  let tree = renderWorkspace(false);
  const modelControl = controlByName(tree, "project-image-model");

  expect(modelControl?.props.value).toBe("jimeng-4.6");
  expect(textContent(modelControl === undefined ? [] : [modelControl])).toBe(
    "jimeng-4.0jimeng-4.1jimeng-4.5jimeng-4.6",
  );
  changeControl(tree, "project-image-model", "jimeng-4.1");
  expect(updateProjectImageModel).toHaveBeenCalledWith("jimeng-4.1");

  tree = renderWorkspace(true);
  expect(controlByName(tree, "project-image-model")?.props.disabled).toBe(true);

  tree = renderWorkspace(false, true);
  expect(controlByName(tree, "project-image-model")?.props.disabled).toBe(true);
});

test("关闭生成后检查会直接采用自动审批", () => {
  const generate = vi.fn();
  const renderWorkspace = () =>
    resolveNode(
      createElement(StoryboardWorkspace, {
        snapshot: {
          ...snapshot,
          storyboardRevision: null,
          promptManifestRevision: null,
          status: "empty",
          approvalStatus: null,
          shots: [],
        },
        episodeOptions: [{ id: "episode_fixture", label: "第 01 集" }],
        selectedEpisodeId: "episode_fixture",
        selectedShotId: null,
        draftDirty: false,
        loading: false,
        operation: null,
        problemCode: null,
        onSelectEpisode: vi.fn(),
        onSelectShot: vi.fn(),
        onGenerate: generate,
        onChangeProjectImageModel: vi.fn(),
        onReload: vi.fn(),
        onRetryShot: vi.fn(),
        onApprove: vi.fn(),
      }),
      "automatic-approval-workspace",
    );
  let tree = renderWorkspace();

  changeCheckbox(tree, "manual-approval", false);
  tree = renderWorkspace();
  clickButton(tree, "生成分镜");
  expect(generate).toHaveBeenCalledWith("automatic");
});

test("等待人工审批时确认整集分镜", () => {
  const approve = vi.fn();
  const tree = resolveNode(
    createElement(StoryboardWorkspace, {
      snapshot: {
        ...snapshot,
        status: "waiting_approval",
        approvalStatus: "unapproved",
        promptManifestRevision: null,
        shots: snapshot.shots.map(withoutPrompt),
      },
      episodeOptions: [{ id: "episode_fixture", label: "第 01 集" }],
      selectedEpisodeId: "episode_fixture",
      selectedShotId: "shot_first",
      draftDirty: false,
      loading: false,
      operation: null,
      problemCode: null,
      onSelectEpisode: vi.fn(),
      onSelectShot: vi.fn(),
      onGenerate: vi.fn(),
      onChangeProjectImageModel: vi.fn(),
      onReload: vi.fn(),
      onRetryShot: vi.fn(),
      onApprove: approve,
    }),
    "approval-workspace",
  );

  clickButton(tree, "确认分镜");
  expect(approve).toHaveBeenCalledOnce();
  expect(textContent(tree)).not.toContain("提示词已就绪");
});

test("保存失败保留修改且不会转成整集生成", () => {
  const generate = vi.fn();
  const retryShot = vi.fn();
  const tree = resolveNode(
    createElement(StoryboardWorkspace, {
      snapshot,
      episodeOptions: [{ id: "episode_fixture", label: "第 01 集" }],
      selectedEpisodeId: "episode_fixture",
      selectedShotId: "shot_first",
      draftDirty: true,
      loading: false,
      operation: null,
      problemCode: "prompt_manifest.save_failed",
      problemContext: "save",
      onSelectEpisode: vi.fn(),
      onSelectShot: vi.fn(),
      onGenerate: generate,
      onChangeProjectImageModel: vi.fn(),
      onReload: vi.fn(),
      onReopenProject: vi.fn(),
      onRetryShot: retryShot,
      onApprove: vi.fn(),
    }),
    "failed-save-workspace",
  );

  expect(textContent(tree)).toContain("分镜尚未保存");
  expect(textContent(tree)).toContain("修改仍保留在检查器中");
  expect(textContent(tree)).not.toContain("无法生成分镜");
  expect(
    allNodes(tree).some(
      (node) =>
        node.type === "button" &&
        textContent([node]).trim() === "再试一次",
    ),
  ).toBe(false);
  expect(generate).not.toHaveBeenCalled();
  expect(retryShot).not.toHaveBeenCalled();
});

test("画面含义改变时提醒同步修改用户提示词", () => {
  const tree = resolveNode(
    createElement(StoryboardWorkspace, {
      snapshot,
      episodeOptions: [{ id: "episode_fixture", label: "第 01 集" }],
      selectedEpisodeId: "episode_fixture",
      selectedShotId: "shot_first",
      draftDirty: true,
      loading: false,
      operation: null,
      problemCode: "storyboard.prompt_update_required",
      problemContext: "save",
      onSelectEpisode: vi.fn(),
      onSelectShot: vi.fn(),
      onGenerate: vi.fn(),
      onChangeProjectImageModel: vi.fn(),
      onReload: vi.fn(),
      onReopenProject: vi.fn(),
      onRetryShot: vi.fn(),
      onApprove: vi.fn(),
    }),
    "prompt-update-required-workspace",
  );

  expect(textContent(tree)).toContain("提示词需要同步更新");
  expect(textContent(tree)).toContain("请同步修改提示词后再保存");
});

test("单镜重试失败只会再次重试当前镜头", () => {
  const generate = vi.fn();
  const retryShot = vi.fn();
  const tree = resolveNode(
    createElement(StoryboardWorkspace, {
      snapshot,
      episodeOptions: [{ id: "episode_fixture", label: "第 01 集" }],
      selectedEpisodeId: "episode_fixture",
      selectedShotId: "shot_second",
      draftDirty: false,
      loading: false,
      operation: null,
      problemCode: "prompt_writer.semantic_invalid",
      problemContext: "retry",
      onSelectEpisode: vi.fn(),
      onSelectShot: vi.fn(),
      onGenerate: generate,
      onChangeProjectImageModel: vi.fn(),
      onReload: vi.fn(),
      onReopenProject: vi.fn(),
      onRetryShot: retryShot,
      onApprove: vi.fn(),
    }),
    "failed-retry-workspace",
  );

  expect(textContent(tree)).toContain("无法重新生成镜头");
  clickButton(tree, "重新生成本镜");
  expect(retryShot).toHaveBeenCalledWith("shot_second");
  expect(generate).not.toHaveBeenCalled();
});

test("分镜存储需要恢复时只提供重新打开项目", () => {
  const generate = vi.fn();
  const reload = vi.fn();
  const reopenProject = vi.fn();
  const tree = resolveNode(
    createElement(StoryboardWorkspace, {
      snapshot,
      episodeOptions: [{ id: "episode_fixture", label: "第 01 集" }],
      selectedEpisodeId: "episode_fixture",
      selectedShotId: "shot_first",
      draftDirty: false,
      loading: false,
      operation: null,
      problemCode: "project.recovery_required",
      problemContext: "save",
      onSelectEpisode: vi.fn(),
      onSelectShot: vi.fn(),
      onGenerate: generate,
      onChangeProjectImageModel: vi.fn(),
      onReload: reload,
      onReopenProject: reopenProject,
      onRetryShot: vi.fn(),
      onApprove: vi.fn(),
    }),
    "recovery-required-workspace",
  );

  expect(textContent(tree)).toContain("需要重新打开项目");
  expect(textContent(tree)).toContain("分镜存储需要重新检查");
  expect(controlByName(tree, "project-image-model")?.props.disabled).toBe(
    true,
  );
  const generateButton = allNodes(tree).find(
    (node) =>
      node.type === "button" && textContent([node]).trim() === "生成分镜",
  );
  expect(generateButton?.props.disabled).toBe(true);
  clickButton(tree, "重新打开项目…");
  expect(reopenProject).toHaveBeenCalledOnce();
  expect(reload).not.toHaveBeenCalled();
  expect(generate).not.toHaveBeenCalled();
});

test("分镜存储需要恢复时检查器禁止所有写入", () => {
  const tree = resolveNode(
    createElement(StoryboardShotInspector, {
      snapshot,
      selectedShotId: "shot_first",
      draft: {
        shotId: "shot_first",
        startFrame: 0,
        endFrame: 90,
        visualDescription: "未保存的新画面",
      },
      draftDirty: true,
      operation: null,
      problemCode: "project.recovery_required",
      onChangeDraft: vi.fn(),
      onSave: vi.fn(),
      onRetry: vi.fn(),
    }),
    "recovery-required-inspector",
  );
  const saveButton = allNodes(tree).find(
    (node) =>
      node.type === "button" && textContent([node]).trim() === "保存修改",
  );
  const retryButton = allNodes(tree).find(
    (node) =>
      node.type === "button" && textContent([node]).trim() === "重新生成本镜",
  );

  expect(controlByName(tree, "visual-description")?.props.disabled).toBe(true);
  expect(saveButton?.props.disabled).toBe(true);
  expect(retryButton?.props.disabled).toBe(true);
});

test("生产 Agent 不可用时检查器不会再次提交镜头任务", () => {
  const tree = resolveNode(
    createElement(StoryboardShotInspector, {
      snapshot,
      selectedShotId: "shot_first",
      draft: null,
      draftDirty: false,
      operation: null,
      problemCode: "agent.cli_production_unavailable",
      onChangeDraft: vi.fn(),
      onSave: vi.fn(),
      onRetry: vi.fn(),
    }),
    "production-agent-unavailable-inspector",
  );
  const retryButton = allNodes(tree).find(
    (node) =>
      node.type === "button" && textContent([node]).trim() === "重新生成本镜",
  );

  expect(controlByName(tree, "visual-description")?.props.disabled).toBe(true);
  expect(retryButton?.props.disabled).toBe(true);
});

test("存在未保存的镜头修改时暂不允许确认整集分镜", () => {
  const tree = resolveNode(
    createElement(StoryboardWorkspace, {
      snapshot: {
        ...snapshot,
        status: "waiting_approval",
        approvalStatus: "unapproved",
      },
      episodeOptions: [{ id: "episode_fixture", label: "第 01 集" }],
      selectedEpisodeId: "episode_fixture",
      selectedShotId: "shot_first",
      draftDirty: true,
      loading: false,
      operation: null,
      problemCode: null,
      onSelectEpisode: vi.fn(),
      onSelectShot: vi.fn(),
      onGenerate: vi.fn(),
      onChangeProjectImageModel: vi.fn(),
      onReload: vi.fn(),
      onRetryShot: vi.fn(),
      onApprove: vi.fn(),
    }),
    "approval-with-draft",
  );

  const approveButton = allNodes(tree).find(
    (node) =>
      node.type === "button" && textContent([node]).trim() === "确认分镜",
  );
  expect(approveButton?.props.disabled).toBe(true);
});

function StoryboardHarness() {
  const [selectedShotId, setSelectedShotId] = useState("shot_first");
  return createElement(
    Fragment,
    null,
    createElement(StoryboardWorkspace, {
      snapshot,
      episodeOptions: [{ id: "episode_fixture", label: "第 01 集" }],
      selectedEpisodeId: "episode_fixture",
      selectedShotId,
      draftDirty: false,
      loading: false,
      operation: null,
      problemCode: null,
      onSelectEpisode: vi.fn(),
      onSelectShot: setSelectedShotId,
      onGenerate: vi.fn(),
      onChangeProjectImageModel: vi.fn(),
      onReload: vi.fn(),
      onRetryShot: vi.fn(),
      onApprove: vi.fn(),
    }),
    createElement(StoryboardShotInspector, {
      snapshot,
      selectedShotId,
      draft: null,
      draftDirty: false,
      operation: null,
      problemCode: null,
      onChangeDraft: vi.fn(),
      onSave: vi.fn(),
      onRetry: vi.fn(),
    }),
  );
}

test("镜头检查器显示 30fps 时间码并以整数帧编辑可移动边界", () => {
  const changeDraft = vi.fn();
  const save = vi.fn();
  const retry = vi.fn();
  const renderInspector = (
    draftDirty: boolean,
    imageModelOverride: "jimeng-4.5" | null = "jimeng-4.5",
  ) =>
    resolveNode(
      createElement(StoryboardShotInspector, {
      snapshot,
      selectedShotId: "shot_second",
      draft: {
        shotId: "shot_second",
        startFrame: 90,
        endFrame: 210,
        narrativeBeat: "险境显露",
        visualDescription: "低机位仰视陡峭崖壁",
        sourceRatio: "9:16",
        imageModelOverride,
        prompt: "低机位仰视碎骨崖",
        negativePrompt: "现代服饰",
        motion: snapshot.shots[1]!.motion,
      },
      draftDirty,
      operation: null,
      problemCode: null,
      onChangeDraft: changeDraft,
      onSave: save,
      onRetry: retry,
      }),
      "editable-inspector",
    );
  let tree = renderInspector(true);

  expect(textContent(tree)).toContain("00:03.000 — 00:07.000");
  expect(controlByName(tree, "shot-start-frame")?.props).toMatchObject({
    type: "number",
    step: 1,
    value: 90,
    disabled: false,
  });
  expect(controlByName(tree, "shot-end-frame")?.props).toMatchObject({
    type: "number",
    step: 1,
    value: 210,
    disabled: true,
  });
  expect(controlByName(tree, "visual-description")?.props.maxLength).toBe(
    4_096,
  );
  expect(controlByName(tree, "shot-prompt")?.props.maxLength).toBe(8_192);
  expect(controlByName(tree, "shot-negative-prompt")?.props.maxLength).toBe(
    8_192,
  );
  changeControl(tree, "shot-start-frame", "120");
  expect(changeDraft).toHaveBeenCalledWith({ startFrame: 120 });
  changeControl(tree, "visual-description", "仰视暮色中的陡峭崖壁");
  expect(changeDraft).toHaveBeenCalledWith({
    visualDescription: "仰视暮色中的陡峭崖壁",
  });
  changeControl(tree, "source-ratio", "3:4");
  expect(changeDraft).toHaveBeenCalledWith({
    sourceRatio: "3:4",
    motion: {
      type: "pan_vertical",
      startCrop: { x: 0.1625, y: 0, width: 0.675, height: 0.9 },
      endCrop: { x: 0.1625, y: 0.1, width: 0.675, height: 0.9 },
      easing: "ease_in_out",
    },
  });
  changeControl(tree, "image-model", "");
  expect(changeDraft).toHaveBeenCalledWith({ imageModelOverride: null });
  changeControl(tree, "camera-motion", "slow_pull_out");
  expect(changeDraft).toHaveBeenCalledWith({
    motion: {
      type: "slow_pull_out",
      startCrop: { x: 0.1, y: 0.1, width: 0.8, height: 0.8 },
      endCrop: { x: 0, y: 0, width: 1, height: 1 },
      easing: "ease_in_out",
    },
  });
  changeControl(tree, "shot-prompt", "暮色中的碎骨崖，少年仰头凝视");
  expect(changeDraft).toHaveBeenCalledWith({
    prompt: "暮色中的碎骨崖，少年仰头凝视",
  });
  clickButton(tree, "保存修改");
  tree = renderInspector(false, null);
  expect(controlByName(tree, "image-model")?.props.value).toBe("");
  clickButton(tree, "重新生成本镜");
  expect(save).toHaveBeenCalledOnce();
  expect(retry).toHaveBeenCalledOnce();
});

test("镜头时间编辑为相邻镜头保留至少一帧并阻止无效保存", () => {
  const renderInspector = (startFrame: number, endFrame: number) =>
    resolveNode(
      createElement(StoryboardShotInspector, {
        snapshot: timingSnapshot,
        selectedShotId: "shot_middle",
        draft: {
          shotId: "shot_middle",
          startFrame,
          endFrame,
        },
        draftDirty: true,
        operation: null,
        problemCode: null,
        onChangeDraft: vi.fn(),
        onSave: vi.fn(),
        onRetry: vi.fn(),
      }),
      `timing-inspector-${startFrame}-${endFrame}`,
    );
  let tree = renderInspector(0, 210);
  const invalidSave = allNodes(tree).find(
    (node) =>
      node.type === "button" && textContent([node]).trim() === "保存修改",
  );

  expect(textContent(tree)).toContain(
    "时间边界必须给相邻镜头各保留至少 1 帧。请调整起始帧或结束帧。",
  );
  expect(invalidSave?.props.disabled).toBe(true);
  expect(controlByName(tree, "shot-start-frame")?.props.min).toBe(1);
  expect(controlByName(tree, "shot-end-frame")?.props.max).toBe(299);

  tree = renderInspector(30, 270);
  const validSave = allNodes(tree).find(
    (node) =>
      node.type === "button" && textContent([node]).trim() === "保存修改",
  );
  expect(textContent(tree)).not.toContain("时间边界必须");
  expect(validSave?.props.disabled).toBe(false);
  expect(textContent(tree)).toContain("00:01.000 — 00:09.000");
});

test("帧输入只把非负安全整数写入镜头草稿", () => {
  const changeDraft = vi.fn();
  const tree = resolveNode(
    createElement(StoryboardShotInspector, {
      snapshot,
      selectedShotId: "shot_second",
      draft: {
        shotId: "shot_second",
        startFrame: 90,
        endFrame: 210,
      },
      draftDirty: false,
      operation: null,
      problemCode: null,
      onChangeDraft: changeDraft,
      onSave: vi.fn(),
      onRetry: vi.fn(),
    }),
    "integer-frame-inspector",
  );

  changeControl(tree, "shot-start-frame", "");
  changeControl(tree, "shot-start-frame", "90.5");
  changeControl(tree, "shot-start-frame", "-1");
  expect(changeDraft).not.toHaveBeenCalled();

  changeControl(tree, "shot-start-frame", "120");
  expect(changeDraft).toHaveBeenCalledWith({ startFrame: 120 });
});

test("第一镜起点与末镜终点固定在分集外边界", () => {
  const renderInspector = (shotId: "shot_first" | "shot_last") => {
    const shot = timingSnapshot.shots.find(({ id }) => id === shotId)!;
    return resolveNode(
      createElement(StoryboardShotInspector, {
        snapshot: timingSnapshot,
        selectedShotId: shotId,
        draft: {
          shotId,
          startFrame: shot.startFrame,
          endFrame: shot.endFrame,
        },
        draftDirty: false,
        operation: null,
        problemCode: null,
        onChangeDraft: vi.fn(),
        onSave: vi.fn(),
        onRetry: vi.fn(),
      }),
      `outer-frame-${shotId}`,
    );
  };

  const first = renderInspector("shot_first");
  expect(controlByName(first, "shot-start-frame")?.props).toMatchObject({
    value: 0,
    min: 0,
    max: 0,
    disabled: true,
  });
  expect(controlByName(first, "shot-end-frame")?.props.disabled).toBe(false);

  const last = renderInspector("shot_last");
  expect(controlByName(last, "shot-start-frame")?.props.disabled).toBe(false);
  expect(controlByName(last, "shot-end-frame")?.props).toMatchObject({
    value: 300,
    max: 300,
    disabled: true,
  });
});

test("镜头检查器只从当前角色目录与分镜提供中文身份候选", () => {
  const changeDraft = vi.fn();
  const tree = resolveNode(
    createElement(StoryboardShotInspector, {
      snapshot,
      characterCatalog,
      selectedShotId: "shot_first",
      draft: null,
      draftDirty: false,
      operation: null,
      problemCode: null,
      onChangeDraft: changeDraft,
      onSave: vi.fn(),
      onRetry: vi.fn(),
    }),
    "identity-inspector",
  );

  expect(textContent(tree)).toContain("少年 · 山行装");
  expect(textContent(tree)).toContain("少年 · 负伤");
  expect(textContent(tree)).toContain("寒风山口");
  expect(textContent(tree)).toContain("断索古桥");
  expect(textContent(tree)).toContain("分镜中的文字身份 1");
  expect(
    controlByName(tree, "character-state-character_state_unknown"),
  ).toBeUndefined();
  expect(controlByName(tree, "text-identity-identity_unknown")).toBeUndefined();

  changeCheckbox(
    tree,
    "character-state-character_state_wounded",
    true,
  );
  expect(changeDraft).toHaveBeenCalledWith({
    characterStateIds: ["character_state_young", "character_state_wounded"],
  });
  changeCheckbox(tree, "text-identity-identity_old_bridge", true);
  expect(changeDraft).toHaveBeenCalledWith({
    textIdentityIds: ["identity_mountain_pass", "identity_old_bridge"],
  });
});

test("人工确认前保持提示词只读但仍可编辑分镜内容", () => {
  const pendingSnapshot = {
    ...snapshot,
    status: "waiting_approval" as const,
    approvalStatus: "unapproved" as const,
    promptManifestRevision: null,
    shots: snapshot.shots.map(withoutPrompt),
  } satisfies EpisodeStoryboardSnapshot;
  const tree = resolveNode(
    createElement(StoryboardShotInspector, {
      snapshot: pendingSnapshot,
      selectedShotId: "shot_first",
      draft: null,
      draftDirty: false,
      operation: null,
      problemCode: null,
      onChangeDraft: vi.fn(),
      onSave: vi.fn(),
      onRetry: vi.fn(),
    }),
    "pending-prompt-inspector",
  );

  expect(controlByName(tree, "visual-description")?.props.disabled).toBe(false);
  expect(controlByName(tree, "shot-prompt")?.props.disabled).toBe(true);
  expect(controlByName(tree, "shot-negative-prompt")?.props.disabled).toBe(
    true,
  );
});

test("提示词生成失败时只读提示词但仍可保存分镜修改", () => {
  const failedShot = {
    ...withoutPrompt(snapshot.shots[0]!),
    promptStatus: "failed" as const,
    problem: {
      code: "prompt_writer.semantic_invalid",
      messageKey: "prompts.invalid",
      retryable: true,
    },
  };
  const failedSnapshot = {
    ...snapshot,
    durationFrames: 90,
    status: "failed" as const,
    promptManifestRevision: null,
    problem: failedShot.problem,
    shots: [failedShot],
  } satisfies EpisodeStoryboardSnapshot;
  const tree = resolveNode(
    createElement(StoryboardShotInspector, {
      snapshot: failedSnapshot,
      selectedShotId: "shot_first",
      draft: {
        shotId: "shot_first",
        startFrame: 0,
        endFrame: 90,
        visualDescription: "少年跑向山口",
      },
      draftDirty: true,
      operation: null,
      problemCode: "prompt_writer.semantic_invalid",
      onChangeDraft: vi.fn(),
      onSave: vi.fn(),
      onRetry: vi.fn(),
    }),
    "failed-prompt-inspector",
  );
  const saveButton = allNodes(tree).find(
    (node) =>
      node.type === "button" && textContent([node]).trim() === "保存修改",
  );

  expect(controlByName(tree, "visual-description")?.props.disabled).toBe(false);
  expect(controlByName(tree, "shot-prompt")?.props.disabled).toBe(true);
  expect(controlByName(tree, "shot-negative-prompt")?.props.disabled).toBe(true);
  expect(textContent(tree)).toContain("提示词生成失败，请重新生成分镜。");
  expect(saveButton?.props.disabled).toBe(false);
});

test("旧提示词失效且重编译失败时禁止保存与单镜重试", () => {
  const failedShot = {
    ...withoutPrompt(snapshot.shots[0]!),
    promptStatus: "failed" as const,
  };
  const failedSnapshot = {
    ...snapshot,
    durationFrames: 90,
    status: "failed" as const,
    promptManifestRevision: 1,
    shots: [failedShot],
  } satisfies EpisodeStoryboardSnapshot;
  const tree = resolveNode(
    createElement(StoryboardShotInspector, {
      snapshot: failedSnapshot,
      selectedShotId: "shot_first",
      draft: {
        shotId: "shot_first",
        startFrame: 0,
        endFrame: 90,
        visualDescription: "少年跑向山口",
      },
      draftDirty: true,
      operation: null,
      problemCode: "prompts.failed",
      onChangeDraft: vi.fn(),
      onSave: vi.fn(),
      onRetry: vi.fn(),
    }),
    "failed-stale-prompt-inspector",
  );
  const saveButton = allNodes(tree).find(
    (node) =>
      node.type === "button" && textContent([node]).trim() === "保存修改",
  );
  const retryButton = allNodes(tree).find(
    (node) =>
      node.type === "button" && textContent([node]).trim() === "重新生成本镜",
  );

  expect(controlByName(tree, "visual-description")?.props.disabled).toBe(true);
  expect(saveButton?.props.disabled).toBe(true);
  expect(retryButton?.props.disabled).toBe(true);
});

function motion(type: EpisodeStoryboardSnapshot["shots"][number]["motion"]["type"]) {
  return {
    type,
    startCrop: { x: 0, y: 0, width: 1, height: 1 },
    endCrop: { x: 0.05, y: 0.05, width: 0.9, height: 0.9 },
    easing: "ease_in_out" as const,
  };
}

function withoutPrompt(
  shot: EpisodeStoryboardSnapshot["shots"][number],
): EpisodeStoryboardSnapshot["shots"][number] {
  const next = structuredClone(shot);
  delete next.promptId;
  delete next.prompt;
  delete next.negativePrompt;
  next.promptStatus = "missing";
  return next;
}

function renderHarness(): TestNode[] {
  return resolveNode(createElement(StoryboardHarness), "root");
}

interface TestNode {
  type: string;
  props: Record<string, unknown>;
  children: Array<TestNode | string>;
}

function resolveNode(node: ReactNode, path: string): TestNode[] {
  if (Array.isArray(node)) {
    return node.flatMap((child, index) => resolveNode(child, `${path}.${index}`));
  }
  if (typeof node === "string" || typeof node === "number") {
    return [{ type: "#text", props: {}, children: [String(node)] }];
  }
  if (node === null || node === undefined || typeof node === "boolean") {
    return [];
  }
  const element = node as ReactElement<Record<string, unknown>>;
  const keyedPath = `${path}:${String(element.key ?? "unkeyed")}`;
  if (typeof element.type === "function") {
    const component = element.type as (
      props: Record<string, unknown>,
    ) => ReactNode;
    const componentPath = `${keyedPath}:${component.name || "component"}`;
    const previousComponent = hookHarness.activeComponent;
    const previousCursor = hookHarness.cursor;
    hookHarness.activeComponent = componentPath;
    hookHarness.cursor = 0;
    let rendered: ReactNode;
    try {
      rendered = component(element.props);
    } finally {
      hookHarness.activeComponent = previousComponent;
      hookHarness.cursor = previousCursor;
    }
    return resolveNode(rendered, `${componentPath}.render`);
  }
  if (typeof element.type !== "string") {
    return resolveNode(element.props.children as ReactNode, `${keyedPath}.fragment`);
  }
  return [
    {
      type: element.type,
      props: element.props,
      children: resolveNode(
        element.props.children as ReactNode,
        `${keyedPath}.${element.type}`,
      ),
    },
  ];
}

function allNodes(nodes: readonly TestNode[]): TestNode[] {
  return nodes.flatMap((node) => [
    node,
    ...allNodes(node.children.filter(isTestNode)),
  ]);
}

function isTestNode(value: TestNode | string): value is TestNode {
  return typeof value !== "string";
}

function textContent(nodes: readonly TestNode[]): string {
  return nodes
    .flatMap((node) =>
      node.type === "#text"
        ? node.children.filter((child): child is string => typeof child === "string")
        : [textContent(node.children.filter(isTestNode))],
    )
    .join("");
}

function clickButton(nodes: readonly TestNode[], label: string): void {
  const button = allNodes(nodes).find(
    (node) => node.type === "button" && textContent([node]).trim() === label,
  );
  expect(button, `missing button ${label}`).toBeDefined();
  (button!.props.onClick as () => void)();
}

function clickByAriaLabel(nodes: readonly TestNode[], label: string): void {
  clickShotByAriaLabel(nodes, label, [
    { focus: vi.fn() },
    { focus: vi.fn() },
  ]);
}

function clickShotByAriaLabel(
  nodes: readonly TestNode[],
  label: string,
  focusers: readonly { focus(): void }[],
): void {
  const control = controlByAriaLabel(nodes, label);
  expect(control, `missing control ${label}`).toBeDefined();
  (control!.props.onClick as (event: unknown) => void)({
    currentTarget: {
      parentElement: {
        querySelectorAll: () => focusers,
      },
    },
  });
}

function controlByAriaLabel(
  nodes: readonly TestNode[],
  label: string,
): TestNode | undefined {
  return allNodes(nodes).find((node) => node.props["aria-label"] === label);
}

function keyDownByAriaLabel(
  nodes: readonly TestNode[],
  label: string,
  key: string,
  focusers: readonly { focus(): void }[],
  preventDefault: () => void,
): void {
  const control = controlByAriaLabel(nodes, label);
  expect(control, `missing control ${label}`).toBeDefined();
  expect(control!.props.onKeyDown, `missing key handler ${label}`).toBeTypeOf(
    "function",
  );
  (control!.props.onKeyDown as (event: unknown) => void)({
    key,
    preventDefault,
    currentTarget: {
      parentElement: {
        querySelectorAll: () => focusers,
      },
    },
  });
}

function region(nodes: readonly TestNode[], label: string): TestNode[] {
  const match = allNodes(nodes).find(
    (node) => node.props["aria-label"] === label,
  );
  expect(match, `missing region ${label}`).toBeDefined();
  return [match!];
}

function regionExists(nodes: readonly TestNode[], label: string): boolean {
  return allNodes(nodes).some((node) => node.props["aria-label"] === label);
}

function currentShotText(nodes: readonly TestNode[]): string {
  const current = allNodes(nodes).find(
    (node) => node.props["aria-current"] === "true",
  );
  expect(current, "missing current Storyboard Shot").toBeDefined();
  return textContent([current!]);
}

function controlByName(
  nodes: readonly TestNode[],
  name: string,
): TestNode | undefined {
  return allNodes(nodes).find((node) => node.props.name === name);
}

function changeControl(
  nodes: readonly TestNode[],
  name: string,
  value: string,
): void {
  const control = controlByName(nodes, name);
  expect(control, `missing control ${name}`).toBeDefined();
  (control!.props.onChange as (event: unknown) => void)({
    currentTarget: { value },
  });
}

function changeCheckbox(
  nodes: readonly TestNode[],
  name: string,
  checked: boolean,
): void {
  const control = controlByName(nodes, name);
  expect(control, `missing control ${name}`).toBeDefined();
  (control!.props.onChange as (event: unknown) => void)({
    currentTarget: { checked },
  });
}
