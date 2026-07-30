import { expect, test, vi } from "vitest";

import type { ProjectSnapshot } from "../shared/production-contract";
import {
  chooseProjectToOpen,
  episodeReviewProblemForRhythm,
  finalSelectionAuthorityFor,
  hasUnsavedScriptDrafts,
  projectOpenTransition,
  reloadAgentAffectedWorkspaces,
  reloadRhythmWorkspace,
  requestRhythmDraftDiscard,
  requestRhythmIdentityChange,
  requestScriptDraftDiscard,
  requestStoryboardDraftDiscard,
  requestStoryboardShotChange,
} from "./app";

const currentProject: ProjectSnapshot = {
  revision: "a".repeat(64),
  eventCursor: 7,
  project: {
    id: "project_current",
    title: "当前项目",
    packagePath: "/projects/current.staticcomic",
    primaryAspectRatio: "9:16",
    createdAt: "2026-07-29T00:00:00.000Z",
    updatedAt: "2026-07-29T00:00:00.000Z",
    output: { width: 1080, height: 1920, fps: 30 },
  },
};

test("成片入口只继承当前分集的候选与选图 authority", () => {
  const snapshot = {
    episodeId: "episode_current",
    candidateManifestRevision: 11,
    selectionManifestRevision: 5,
  };

  expect(finalSelectionAuthorityFor(snapshot, "episode_current")).toEqual({
    candidateManifestRevision: 11,
    selectionManifestRevision: 5,
  });
  expect(finalSelectionAuthorityFor(snapshot, "episode_other")).toEqual({
    candidateManifestRevision: null,
    selectionManifestRevision: null,
  });
  expect(finalSelectionAuthorityFor(null, "episode_current")).toEqual({
    candidateManifestRevision: null,
    selectionManifestRevision: null,
  });
});

test("重新打开项目使用现有选择器，取消时保留当前项目", async () => {
  const chooseAndOpenProject = vi.fn().mockResolvedValue({
    ok: true,
    value: null,
  });

  await expect(
    chooseProjectToOpen({ chooseAndOpenProject }, currentProject),
  ).resolves.toEqual({ ok: true, value: currentProject });
  expect(chooseAndOpenProject).toHaveBeenCalledOnce();
});

test("重新打开已验证项目时重建工作区，取消时不重建", () => {
  const reopenedProject = structuredClone(currentProject);

  expect(
    projectOpenTransition(currentProject, {
      ok: true,
      value: reopenedProject,
    }),
  ).toEqual({
    project: reopenedProject,
    problemCode: null,
    remountWorkspace: true,
  });
  expect(
    projectOpenTransition(currentProject, {
      ok: true,
      value: currentProject,
    }),
  ).toEqual({
    project: currentProject,
    problemCode: null,
    remountWorkspace: false,
  });

  expect(
    projectOpenTransition(currentProject, {
      ok: true,
      value: reopenedProject,
      notice: { code: "project.package_invalid" },
    }),
  ).toEqual({
    project: reopenedProject,
    problemCode: "project.package_invalid",
    remountWorkspace: true,
  });
});

test("项目会话丢失时不再显示陈旧工作区", () => {
  expect(
    projectOpenTransition(currentProject, {
      ok: false,
      problem: { code: "project.session_lost" },
    }),
  ).toEqual({
    project: null,
    problemCode: "project.session_lost",
    remountWorkspace: false,
  });
  expect(
    projectOpenTransition(currentProject, {
      ok: false,
      problem: { code: "project.package_invalid" },
    }),
  ).toEqual({
    project: currentProject,
    problemCode: "project.package_invalid",
    remountWorkspace: false,
  });
});

test("未保存配乐调整必须确认后才能切换身份", () => {
  const changeIdentity = vi.fn();
  const discardPlan = vi.fn();
  const confirmDiscard = vi.fn().mockReturnValue(false);

  expect(
    requestRhythmIdentityChange({
      planDirty: true,
      currentIdentity: "episode_first",
      nextIdentity: "episode_second",
      confirmDiscard,
      discardPlan,
      changeIdentity,
    }),
  ).toBe(false);
  expect(confirmDiscard).toHaveBeenCalledWith(
    "当前配乐调整尚未保存。要放弃调整并继续吗？",
  );
  expect(discardPlan).not.toHaveBeenCalled();
  expect(changeIdentity).not.toHaveBeenCalled();

  confirmDiscard.mockReturnValue(true);
  expect(
    requestRhythmIdentityChange({
      planDirty: true,
      currentIdentity: "episode_first",
      nextIdentity: "episode_second",
      confirmDiscard,
      discardPlan,
      changeIdentity,
    }),
  ).toBe(true);
  expect(discardPlan).toHaveBeenCalledOnce();
  expect(changeIdentity).toHaveBeenCalledWith("episode_second");
});

test("重新打开项目前确认放弃未保存的旁白修改", () => {
  const confirmDiscard = vi.fn().mockReturnValue(false);
  const reopenProject = vi.fn();

  expect(
    requestScriptDraftDiscard({
      draftDirty: true,
      confirmDiscard,
      continueAction: reopenProject,
    }),
  ).toBe(false);
  expect(confirmDiscard).toHaveBeenCalledWith(
    "当前旁白修改尚未保存。要放弃修改并重新打开项目吗？",
  );
  expect(reopenProject).not.toHaveBeenCalled();

  confirmDiscard.mockReturnValue(true);
  expect(
    requestScriptDraftDiscard({
      draftDirty: true,
      confirmDiscard,
      continueAction: reopenProject,
    }),
  ).toBe(true);
  expect(reopenProject).toHaveBeenCalledOnce();
});

test("编辑剧本 A 后切到未修改的剧本 B，重新打开仍确认放弃 A 的草稿", () => {
  const confirmDiscard = vi.fn().mockReturnValue(false);
  const reopenProject = vi.fn();
  const drafts = {
    source_a: "A 的未保存修改",
    source_b: "B 的已保存旁白",
  };
  const baselines = {
    source_a: "A 的已保存旁白",
    source_b: "B 的已保存旁白",
  };

  expect(
    requestScriptDraftDiscard({
      draftDirty: hasUnsavedScriptDrafts(drafts, baselines),
      confirmDiscard,
      continueAction: reopenProject,
    }),
  ).toBe(false);
  expect(confirmDiscard).toHaveBeenCalledOnce();
  expect(reopenProject).not.toHaveBeenCalled();
});

test("离开节奏工作区统一先确认并丢弃未保存计划", () => {
  const events: string[] = [];
  const confirmDiscard = vi.fn().mockReturnValue(false);
  const discardPlan = vi.fn(() => events.push("discard"));
  const continueAction = vi.fn(() => events.push("continue"));

  expect(requestRhythmDraftDiscard({
    planDirty: true,
    confirmDiscard,
    discardPlan,
    continueAction,
  })).toBe(false);
  expect(discardPlan).not.toHaveBeenCalled();
  expect(continueAction).not.toHaveBeenCalled();

  confirmDiscard.mockReturnValue(true);
  expect(requestRhythmDraftDiscard({
    planDirty: true,
    confirmDiscard,
    discardPlan,
    continueAction,
  })).toBe(true);
  expect(events).toEqual(["discard", "continue"]);
});

test("离开分镜工作区统一先确认并丢弃未保存镜头", () => {
  const events: string[] = [];
  const confirmDiscard = vi.fn().mockReturnValue(false);
  const discardDraft = vi.fn(() => events.push("discard"));
  const continueAction = vi.fn(() => events.push("continue"));

  expect(
    requestStoryboardDraftDiscard({
      draftDirty: true,
      confirmDiscard,
      discardDraft,
      continueAction,
    }),
  ).toBe(false);
  expect(confirmDiscard).toHaveBeenCalledWith(
    "当前镜头修改尚未保存。要放弃修改并继续吗？",
  );
  expect(events).toEqual([]);

  confirmDiscard.mockReturnValue(true);
  expect(
    requestStoryboardDraftDiscard({
      draftDirty: true,
      confirmDiscard,
      discardDraft,
      continueAction,
    }),
  ).toBe(true);
  expect(events).toEqual(["discard", "continue"]);
});

test("切换镜头时取消会保留草稿，确认后先放弃再切换", () => {
  const events: string[] = [];
  const confirmDiscard = vi.fn().mockReturnValue(false);
  const discardDraft = vi.fn(() => events.push("discard"));
  const selectShot = vi.fn((shotId: string) => events.push(`select:${shotId}`));
  const request = {
    draftDirty: true,
    currentShotId: "shot_first",
    nextShotId: "shot_second",
    confirmDiscard,
    discardDraft,
    selectShot,
  };

  expect(requestStoryboardShotChange(request)).toBe(false);
  expect(confirmDiscard).toHaveBeenCalledWith(
    "当前镜头修改尚未保存。要放弃修改并继续吗？",
  );
  expect(events).toEqual([]);

  confirmDiscard.mockReturnValue(true);
  expect(requestStoryboardShotChange(request)).toBe(true);
  expect(events).toEqual(["discard", "select:shot_second"]);

  confirmDiscard.mockClear();
  expect(
    requestStoryboardShotChange({ ...request, nextShotId: "shot_first" }),
  ).toBe(false);
  expect(confirmDiscard).not.toHaveBeenCalled();
});

test("分集审阅读取失败由节奏页重新载入分集权威", async () => {
  const episodeProblemCode = episodeReviewProblemForRhythm(
    "episode_timeline.review_failed",
    "load",
  );
  const reloadEpisode = vi.fn().mockResolvedValue(undefined);
  const reloadRhythm = vi.fn().mockResolvedValue(undefined);

  expect(episodeProblemCode).toBe("episode_timeline.review_failed");
  await reloadRhythmWorkspace({
    episodeProblemCode,
    reloadEpisode,
    reloadRhythm,
  });
  expect(reloadEpisode).toHaveBeenCalledOnce();
  expect(reloadRhythm).not.toHaveBeenCalled();
});

test("Agent 配置更新后重读所有可能受影响的工作区", async () => {
  const reloadSources = vi.fn().mockResolvedValue(undefined);
  const reloadCharacters = vi.fn().mockResolvedValue(undefined);
  const reloadEpisodes = vi.fn().mockResolvedValue(undefined);
  const reloadStoryboard = vi.fn().mockResolvedValue(undefined);

  await reloadAgentAffectedWorkspaces({
    reloadSources,
    reloadCharacters,
    reloadEpisodes,
    reloadStoryboard,
  });

  expect(reloadSources).toHaveBeenCalledOnce();
  expect(reloadCharacters).toHaveBeenCalledOnce();
  expect(reloadEpisodes).toHaveBeenCalledOnce();
  expect(reloadStoryboard).toHaveBeenCalledOnce();
});
