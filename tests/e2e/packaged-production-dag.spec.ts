import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  access,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test, type Locator, type Page } from "@playwright/test";

import type {
  EpisodeBgmWorkspaceSnapshot,
  StaticComicDesktopApi,
} from "../../src/shared/desktop-api";
import type { CharacterDesignsSnapshot } from "../../src/shared/character-design-contract";
import type { EpisodeCandidateImagesSnapshot } from "../../src/shared/candidate-image-api";
import type { EpisodeDeliverySnapshot } from "../../src/shared/delivery-api";
import type { ProjectEpisodeIndexSnapshot } from "../../src/shared/episode-timeline-api";
import type { SourceNarrationSnapshot } from "../../src/shared/narration-production-contract";
import type { EpisodeRenderSnapshot } from "../../src/shared/render-api";
import type { ProjectSourcesSnapshot } from "../../src/shared/script-analysis-contract";
import type { EpisodeStoryboardSnapshot } from "../../src/shared/storyboard-api";

import { electron } from "./isolated-packaged-app";

test.use({ screenshot: "off", trace: "off", video: "off" });

const fixtureExecutablePath = join(
  process.cwd(),
  "out",
  "静态漫工作台 E2E-darwin-arm64",
  "静态漫工作台 E2E.app",
  "Contents",
  "MacOS",
  "静态漫工作台 E2E",
);

test("the packaged fixture completes the production DAG, requires browser authentication, and delivers after restart", async () => {
  test.setTimeout(120_000);
  const temporaryRoot = await mkdtemp(join(tmpdir(), "static-comic-full-dag-"));
  const packagePath = join(temporaryRoot, "全链验收.staticcomic");
  const electronProfilePath = join(temporaryRoot, "electron-profile");
  const sourcePath = join(temporaryRoot, "第一集.txt");
  const bgmPath = join(temporaryRoot, "山门.wav");
  const secretSentinel = `packaged-full-dag-secret-${randomUUID()}`;

  await writeFile(
    sourcePath,
    "【正文】\n少年踏入山门，抬头看见云海翻涌。",
    "utf8",
  );
  await writeFile(bgmPath, minimalWaveFixture());

  try {
    const firstApplication = await electron.launch({
      executablePath: fixtureExecutablePath,
      args: [`--user-data-dir=${electronProfilePath}`],
    });
    let episodeId = "";
    try {
      await stubOpenDialog(firstApplication, temporaryRoot);
      const page = await firstApplication.firstWindow();

      await page.getByRole("button", { name: "新建项目" }).click();
      const projectTitle = page.getByLabel("项目名称");
      await projectTitle.fill("全链验收");
      await expect(projectTitle).toHaveValue("全链验收");
      await page.getByRole("button", { name: "选择位置" }).click();
      await page.getByRole("radio", { name: "竖屏 9:16" }).check();
      await page.getByRole("button", { name: "创建" }).click();
      await expect(page.getByRole("heading", { name: "全链验收" })).toBeVisible();
      await page
        .getByRole("navigation", { name: "项目与制作" })
        .getByRole("button", { name: "设置", exact: true })
        .click();
      await expect(
        page.getByRole("heading", { name: "服务与密钥" }),
      ).toBeVisible();
      const minimaxSettings = page.getByRole("group", { name: "MiniMax" });
      await minimaxSettings.getByRole("button", { name: "配置" }).click();
      const secretDialog = page.getByRole("dialog", { name: "配置 MiniMax" });
      await secretDialog.getByLabel("API Key").fill(secretSentinel);
      await secretDialog.getByRole("button", { name: "保存" }).click();
      await expect(secretDialog).toBeHidden();
      await expect(
        minimaxSettings.getByText("已配置", { exact: true }),
      ).toBeVisible();
      const secretStatus = await desktopCall<{
        slots: Array<{ id: string; configured: boolean }>;
      }>(page, "getSecretStatus");
      expect(secretStatus.slots).toContainEqual({
        id: "secret_slot_minimax_api_key",
        configured: true,
      });
      expect(await page.locator("body").textContent()).not.toContain(
        secretSentinel,
      );

      await page
        .getByRole("navigation", { name: "制作阶段" })
        .getByRole("button", { name: /^剧本/ })
        .click();
      await stubOpenDialog(firstApplication, sourcePath);
      await page.getByRole("button", { name: "导入剧本" }).click();
      await expect(page.getByRole("heading", { name: "第一集.txt" })).toBeVisible();

      let sources = await desktopCall<ProjectSourcesSnapshot>(
        page,
        "getProjectSources",
      );
      const source = sources.sources[0]!;
      await page.getByRole("button", { name: "分析剧本" }).click();
      await expect
        .poll(
          async () => {
            sources = await desktopCall<ProjectSourcesSnapshot>(
              page,
              "getProjectSources",
            );
            return sources.sources[0]?.analysisStatus;
          },
          { intervals: [10, 20, 50, 100], timeout: 10_000 },
        )
        .toBe("complete");

      await page
        .getByRole("navigation", { name: "项目与制作" })
        .getByRole("button", { name: "素材库", exact: true })
        .click();
      const characterWorkspace = page.getByRole("region", {
        name: "角色设计工作区",
      });
      await expect(
        characterWorkspace.getByRole("button", { name: "生成角色" }),
      ).toBeEnabled();
      await characterWorkspace
        .getByRole("button", { name: "生成角色" })
        .click();
      let characters = await pollDesktop<CharacterDesignsSnapshot>(
        page,
        "getCharacterDesigns",
        { sourceId: source.id },
        (snapshot) => snapshot.catalog !== null,
      );
      await approveAllCharacterDesignsThroughUi(characterWorkspace, {
        designs: characters.catalog!.characterDesigns.length,
        identities: characters.catalog!.textIdentities.length,
      });
      characters = await pollDesktop<CharacterDesignsSnapshot>(
        page,
        "getCharacterDesigns",
        { sourceId: source.id },
        (snapshot) => snapshot.status === "ready",
      );
      expect(characters.status).toBe("ready");

      await page
        .getByRole("navigation", { name: "制作阶段" })
        .getByRole("button", { name: /^声音/ })
        .click();
      const narrationWorkspace = page.getByRole("region", {
        name: "旁白工作区",
      });
      await expect(
        narrationWorkspace.getByRole("button", { name: "生成旁白" }),
      ).toBeEnabled();
      await narrationWorkspace
        .getByRole("button", { name: "生成旁白" })
        .click();
      const narration = await pollDesktop<SourceNarrationSnapshot>(
        page,
        "getSourceNarration",
        { sourceId: source.id },
        (snapshot) => snapshot.status === "ready_to_lock",
      );
      expect(narration.generationId).toBeTruthy();
      const lockNarration = narrationWorkspace.getByRole("button", {
        name: "锁定旁白",
      });
      await expect(lockNarration).toBeEnabled();
      await lockNarration.click();
      await pollDesktop<SourceNarrationSnapshot>(
        page,
        "getSourceNarration",
        { sourceId: source.id },
        (snapshot) => snapshot.status === "locked",
      );

      await page
        .getByRole("navigation", { name: "项目与制作" })
        .getByRole("button", { name: "分集", exact: true })
        .click();
      const episodeWorkspace = page.getByRole("region", {
        name: "分集与字幕工作区",
      });
      const generateEpisodes = episodeWorkspace
        .getByRole("button", {
          name: "生成分集",
        })
        .first();
      await expect(generateEpisodes).toBeEnabled();
      await generateEpisodes.click();
      const episodeIndex = await pollDesktop<ProjectEpisodeIndexSnapshot>(
        page,
        "getProjectEpisodeIndex",
        undefined,
        (snapshot) => (snapshot.sources[0]?.episodes.length ?? 0) > 0,
      );
      const episode = episodeIndex.sources[0]!.episodes[0]!;
      episodeId = episode.id;
      expect(episode.actualDurationFrames).toBe(30);
      expect(episode.manualPaddingFrames).toBe(8_970);
      expect(episode.actualDurationFrames + episode.manualPaddingFrames).toBe(
        9_000,
      );
      const timeline = await desktopCall<{
        projectRevision: string;
        timelineRevision: number;
        episode: {
          actualDurationFrames: number;
          manualPaddingFrames: number;
        };
      }>(page, "getEpisodeTimelineReview", { episodeId });
      expect(timeline.episode).toMatchObject({
        actualDurationFrames: 30,
        manualPaddingFrames: 8_970,
      });

      await page
        .getByRole("navigation", { name: "制作阶段" })
        .getByRole("button", { name: /^节拍/ })
        .click();
      const rhythmWorkspace = page.getByRole("region", {
        name: "节拍工作区",
      });
      const releaseBgmDialog = await stubDeferredOpenDialog(
        firstApplication,
        bgmPath,
      );
      const importBgm = rhythmWorkspace
        .getByRole("button", { name: "导入音乐…" })
        .first();
      const storyboardNavigation = page
        .getByRole("navigation", { name: "制作阶段" })
        .getByRole("button", { name: /^分镜/ });
      await expect(importBgm).toBeEnabled();
      await importBgm.click();
      try {
        await expect(storyboardNavigation).toBeDisabled();
      } finally {
        await releaseBgmDialog();
      }
      let bgm = await pollDesktop<EpisodeBgmWorkspaceSnapshot>(
        page,
        "getEpisodeBgm",
        { episodeId },
        (snapshot) => snapshot.tracks.length === 1,
      );
      expect(bgm.tracks[0]?.originalFilename).toBe("山门.wav");
      expect(bgm.clips).toHaveLength(1);
      const bgmGain = page.getByRole("spinbutton", { name: "音量 dB" });
      await expect(importBgm).toBeEnabled();
      await expect(storyboardNavigation).toBeEnabled();
      await expect(bgmGain).toBeEnabled();
      await expect(bgmGain).toHaveValue("-12");
      await bgmGain.click();
      await bgmGain.fill("-11");
      await expect(bgmGain).toHaveValue("-11");
      const saveBgmPlan = rhythmWorkspace.getByRole("button", {
        name: "保存调整",
      });
      await expect(saveBgmPlan).toBeEnabled();
      await saveBgmPlan.click();
      bgm = await pollDesktop<EpisodeBgmWorkspaceSnapshot>(
        page,
        "getEpisodeBgm",
        { episodeId },
        (snapshot) =>
          snapshot.clips.length === 1 && snapshot.clips[0]?.gainDb === -11,
      );
      const generateRoughCut = rhythmWorkspace.getByRole("button", {
        name: "生成粗剪",
      });
      await expect(generateRoughCut).toBeEnabled();
      await generateRoughCut.click();
      bgm = await pollDesktop<EpisodeBgmWorkspaceSnapshot>(
        page,
        "getEpisodeBgm",
        { episodeId },
        (snapshot) => snapshot.status === "ready" && snapshot.roughMix !== null,
      );
      expect(bgm.status).toBe("ready");
      const storyboardPrerequisite =
        await desktopCall<EpisodeStoryboardSnapshot>(
          page,
          "getEpisodeStoryboard",
          { episodeId },
        );
      expect(storyboardPrerequisite.status).toBe("empty");

      await page
        .getByRole("navigation", { name: "制作阶段" })
        .getByRole("button", { name: /^分镜/ })
        .click();
      const storyboardWorkspace = page.getByRole("region", {
        name: "分镜工作区",
      });
      await expect(
        storyboardWorkspace.getByRole("combobox", { name: "当前分集" }),
      ).toHaveValue(episodeId);
      const manualStoryboardReview = storyboardWorkspace.getByRole("switch", {
        name: "生成后先检查",
      });
      await manualStoryboardReview.check();
      const generateStoryboard = storyboardWorkspace.getByRole("button", {
        name: "生成分镜",
      });
      await expect(generateStoryboard).toBeEnabled();
      await generateStoryboard.click();
      let storyboard = await pollDesktop<EpisodeStoryboardSnapshot>(
        page,
        "getEpisodeStoryboard",
        { episodeId },
        (snapshot) => snapshot.status === "waiting_approval",
      );
      expect(storyboard.shots).toHaveLength(3);
      const approveStoryboard = storyboardWorkspace.getByRole("button", {
        name: "确认分镜",
      });
      const imagesNavigation = page
        .getByRole("navigation", { name: "制作阶段" })
        .getByRole("button", { name: /^生图/ });
      await expect(approveStoryboard).toBeEnabled();
      await approveStoryboard.click();
      await expect(imagesNavigation).toBeDisabled();
      storyboard = await pollDesktop<EpisodeStoryboardSnapshot>(
        page,
        "getEpisodeStoryboard",
        { episodeId },
        (snapshot) => snapshot.status === "ready",
      );
      expect(storyboard.promptManifestRevision).not.toBeNull();
      await expect(approveStoryboard).toBeHidden();

      await expect(imagesNavigation).toBeEnabled();
      await imagesNavigation.click();
      const startImages = page.getByRole("button", { name: "开始生图" });
      await expect(startImages).toBeVisible();
      await expect(startImages).toBeEnabled();
      await startImages.click();
      const takeover = await pollDesktop<EpisodeCandidateImagesSnapshot>(
        page,
        "getEpisodeCandidateImages",
        { episodeId },
        (snapshot) => snapshot.status === "waiting_for_user",
      );
      expect(takeover).toMatchObject({
        status: "waiting_for_user",
        interaction: { kind: "login_required" },
      });
      await expect(page.getByText(/在 Chrome 中登录即梦/)).toBeVisible();
      await page.getByRole("button", { name: "打开 Chrome" }).click();
      await expect(page.getByText(/登录状态只保存在浏览器中/)).toBeVisible();
      await page.getByRole("button", { name: "我已登录" }).click();
      let candidates = await pollDesktop<EpisodeCandidateImagesSnapshot>(
        page,
        "getEpisodeCandidateImages",
        { episodeId },
        (snapshot) => snapshot.status === "ready",
      );
      expect(candidates.shots).toHaveLength(3);
      expect(candidates.shots.flatMap(({ candidates }) => candidates)).toHaveLength(
        12,
      );
      expect(candidates.shots.every((shot) => shot.candidates.length === 4)).toBe(
        true,
      );
      expect(
        candidates.shots.every((shot) => shot.selection?.ordinal === 1),
      ).toBe(true);
      await page
        .getByRole("button", {
          name: /镜头 01，候选图 2，选择这张/,
        })
        .click();
      await expect(
        page.getByRole("button", {
          name: /镜头 01，候选图 2，已选择/,
        }),
      ).toBeVisible();
      candidates = await pollDesktop<EpisodeCandidateImagesSnapshot>(
        page,
        "getEpisodeCandidateImages",
        { episodeId },
        (snapshot) =>
          snapshot.shots[0]?.selection?.mode === "manual" &&
          snapshot.shots[0]?.selection?.ordinal === 2,
      );
      expect(candidates.shots[0]?.selection).toMatchObject({
        mode: "manual",
        ordinal: 2,
      });
      expect(
        candidates.shots.slice(1).every((shot) =>
          shot.selection?.mode === "default" && shot.selection.ordinal === 1
        ),
      ).toBe(true);

      await page
        .getByRole("navigation", { name: "制作阶段" })
        .getByRole("button", { name: /^成片/ })
        .click();
      const finalWorkspace = page.getByRole("region", { name: "成片" });
      const renderFinal = finalWorkspace.getByRole("button", {
        name: "渲染成片",
      });
      await expect(renderFinal).toBeEnabled();
      await renderFinal.click();
      const render = await pollDesktop<EpisodeRenderSnapshot>(
        page,
        "getEpisodeRender",
        { episodeId },
        (snapshot) => snapshot.status === "complete",
      );
      expect(render.final).toMatchObject({
        kind: "final",
        frameCount: timeline.episode.actualDurationFrames,
        fps: 30,
        width: 1_440,
        height: 2_560,
      });
      expect(render.warning).toEqual({
        code: "render.manual_padding",
        frames: 8_970,
        seconds: 299,
        blocking: false,
      });
    } finally {
      await firstApplication.close();
    }

    const restartedApplication = await electron.launch({
      executablePath: fixtureExecutablePath,
      args: [`--user-data-dir=${electronProfilePath}`],
    });
    try {
      await stubOpenDialog(restartedApplication, packagePath);
      const page = await restartedApplication.firstWindow();
      await page.getByRole("button", { name: "打开项目" }).click();
      await expect(page.getByRole("heading", { name: "全链验收" })).toBeVisible();

      const render = await desktopCall<EpisodeRenderSnapshot>(
        page,
        "getEpisodeRender",
        { episodeId },
      );
      expect(render.status).toBe("complete");
      await page
        .getByRole("navigation", { name: "制作阶段" })
        .getByRole("button", { name: /^成片/ })
        .click();
      const finalWorkspace = page.getByRole("region", { name: "成片" });
      const exportDelivery = finalWorkspace.getByRole("button", {
        name: "导出素材包",
      });
      await expect(exportDelivery).toBeEnabled();
      await exportDelivery.click();
      const delivery = await pollDesktop<EpisodeDeliverySnapshot>(
        page,
        "getEpisodeDelivery",
        { episodeId },
        (snapshot) => snapshot.status === "complete",
      );
      expect(delivery).toMatchObject({
        status: "complete",
        verification: {
          schemasValid: true,
          filesPresent: true,
          videoPlayable: true,
          videoPropertiesMatch: true,
          secretsScanPassed: true,
        },
        warning: {
          code: "delivery.manual_padding_required",
          frames: 8_970,
          seconds: 299,
          blocking: false,
        },
      });
      await page.reload();
      await stubOpenDialog(restartedApplication, packagePath);
      await page.getByRole("button", { name: "打开项目" }).click();
      await page
        .getByRole("navigation", { name: "制作阶段" })
        .getByRole("button", { name: /^成片/ })
        .click();
      const deliveryPanel = page.getByRole("region", { name: "交付素材包" });
      await expect(deliveryPanel.getByText("素材包已导出")).toBeVisible();
      await expect(deliveryPanel.getByText("密钥扫描通过")).toBeVisible();
    } finally {
      await restartedApplication.close();
    }

    await access(join(packagePath, `episodes/${episodeId}/renders/final.mp4`));
    // P00/P10 are Project/source manifest authorities rather than dag/state
    // nodes. P35 is asserted above by the approved Character Catalog's ready
    // status and is folded into the persisted characters.extract lifecycle.
    const projectDocument = JSON.parse(
      await readFile(join(packagePath, "project.json"), "utf8"),
    ) as {
      schemaVersion: number;
      title: string;
      primaryAspectRatio: string;
      sources: unknown[];
    };
    expect(projectDocument).toMatchObject({
      schemaVersion: 2,
      title: "全链验收",
      primaryAspectRatio: "9:16",
    });
    expect(projectDocument.sources).toHaveLength(1);
    const deliveryEntries = await readdir(join(packagePath, "delivery"));
    expect(deliveryEntries).toHaveLength(1);
    const deliveryBundlePath = join(
      packagePath,
      "delivery",
      deliveryEntries[0]!,
    );
    const manifest = JSON.parse(
      await readFile(
        join(deliveryBundlePath, "delivery-manifest.json"),
        "utf8",
      ),
    ) as { files: Array<{ role: string; relativePath: string }> };
    expect(manifest.files.map(({ role }) => role)).toEqual(
      expect.arrayContaining([
        "final_video",
        "base_timeline",
        "final_timeline",
        "srt",
        "bgm_mix",
      ]),
    );
    expect(
      manifest.files.filter(({ role }) => role === "candidate_image"),
    ).toHaveLength(12);
    const selectionManifestFile = manifest.files.find(
      ({ role }) => role === "selection_manifest",
    );
    expect(selectionManifestFile).toBeDefined();
    const selectionManifest = JSON.parse(
      await readFile(
        join(deliveryBundlePath, selectionManifestFile!.relativePath),
        "utf8",
      ),
    ) as {
      selections: Array<{
        shotId: string;
        candidateOrdinal: number;
        selectionMode: string;
      }>;
    };
    expect(
      selectionManifest.selections.map(
        ({ shotId, candidateOrdinal, selectionMode }) => ({
          shotId,
          candidateOrdinal,
          selectionMode,
        }),
      ),
    ).toEqual([
      {
        shotId: "shot_001",
        candidateOrdinal: 2,
        selectionMode: "manual",
      },
      {
        shotId: "shot_002",
        candidateOrdinal: 1,
        selectionMode: "default",
      },
      {
        shotId: "shot_003",
        candidateOrdinal: 1,
        selectionMode: "default",
      },
    ]);
    const dag = JSON.parse(
      await readFile(join(packagePath, "dag/state.json"), "utf8"),
    ) as {
      nodes: Array<{ type: string; status: string }>;
      pendingInteractions: unknown[];
    };
    expect([...new Set(dag.nodes.map(({ type }) => type))]).toEqual(
      expect.arrayContaining([
        "script.analyze",
        "characters.extract",
        "narration.synthesize",
        "narration.lock",
        "narration.align",
        "episodes.finalize",
        "timeline.compile_base",
        "bgm.select_and_analyze",
        "bgm.rough_mix",
        "storyboard.generate",
        "storyboard.review",
        "prompts.compile",
        "images.generate",
        "images.select_default",
        "timeline.compile_final",
        "video.render",
        "delivery.package",
      ]),
    );
    expect(dag.pendingInteractions).toEqual([]);
    expect(
      dag.nodes.filter(({ status }) =>
        [
          "pending",
          "ready",
          "running",
          "waiting_for_user",
          "failed",
          "stale",
          "cancelled",
        ].includes(status),
      ),
    ).toEqual([]);
    const secretAudit = spawnSync(
      process.execPath,
      ["scripts/secret-scan.mjs", packagePath, electronProfilePath],
      {
        cwd: process.cwd(),
        encoding: "utf8",
        env: {
          ...process.env,
          STATIC_COMIC_SECRET_SENTINEL: secretSentinel,
        },
      },
    );
    expect(secretAudit.status, secretAudit.stderr).toBe(0);
    expect(`${secretAudit.stdout}\n${secretAudit.stderr}`).not.toContain(
      secretSentinel,
    );
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});

async function approveAllCharacterDesignsThroughUi(
  workspace: Locator,
  expected: { designs: number; identities: number },
): Promise<void> {
  for (const [label, count] of [
    ["确认设计", expected.designs],
    ["确认身份", expected.identities],
  ] as const) {
    const pending = workspace.getByRole("button", { name: label });
    for (let index = 0; index < count; index += 1) {
      await expect(pending.first()).toBeEnabled();
      await pending.first().click();
      await expect(pending).toHaveCount(count - index - 1);
    }
  }
}

async function pollDesktop<T>(
  page: Page,
  method: keyof StaticComicDesktopApi,
  request: unknown,
  complete: (value: T) => boolean,
): Promise<T> {
  let latest: T | undefined;
  try {
    await expect
      .poll(
        async () => {
          latest = await desktopCall<T>(page, method, request);
          return complete(latest);
        },
        { intervals: [10, 20, 50, 100], timeout: 10_000 },
      )
      .toBe(true);
  } catch (error) {
    const serialized = JSON.stringify(latest) ?? "unavailable";
    throw new Error(
      `Desktop polling timed out for ${String(method)}. ` +
        `Latest snapshot: ${serialized.slice(0, 4_000)}`,
      { cause: error },
    );
  }
  return latest!;
}

async function desktopCall<T>(
  page: Page,
  method: keyof StaticComicDesktopApi,
  request?: unknown,
): Promise<T> {
  return page.evaluate(
    async ({ method, request }) => {
      const desktop = (
        window as typeof window & { staticComic: StaticComicDesktopApi }
      ).staticComic;
      const operation = desktop[method] as unknown as (
        argument?: unknown,
      ) => Promise<
        | { ok: true; value: unknown }
        | { ok: false; problem: { code: string } }
      >;
      const result = await operation.call(desktop, request);
      if (!result.ok) {
        throw new Error(result.problem.code);
      }
      return result.value;
    },
    { method, request },
  ) as Promise<T>;
}

async function stubOpenDialog(
  electronApplication: Awaited<ReturnType<typeof electron.launch>>,
  selectedPath: string,
): Promise<void> {
  await electronApplication.evaluate(({ dialog }, filePath) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [filePath],
    });
  }, selectedPath);
}

async function stubDeferredOpenDialog(
  electronApplication: Awaited<ReturnType<typeof electron.launch>>,
  selectedPath: string,
): Promise<() => Promise<void>> {
  const gateId = `dialog_gate_${randomUUID()}`;
  await electronApplication.evaluate(
    ({ dialog }, { filePath, id }) => {
      type DialogGate = {
        released: boolean;
        resolve: (() => void) | null;
      };
      const processGlobal = globalThis as typeof globalThis & {
        __staticComicDialogGates?: Map<string, DialogGate>;
      };
      const gates =
        processGlobal.__staticComicDialogGates ?? new Map<string, DialogGate>();
      processGlobal.__staticComicDialogGates = gates;
      const gate: DialogGate = { released: false, resolve: null };
      gates.set(id, gate);
      dialog.showOpenDialog = () =>
        new Promise((resolve) => {
          gate.resolve = () => {
            gates.delete(id);
            resolve({ canceled: false, filePaths: [filePath] });
          };
          if (gate.released) gate.resolve();
        });
    },
    { filePath: selectedPath, id: gateId },
  );
  return async () => {
    await electronApplication.evaluate((_electron, id) => {
      type DialogGate = {
        released: boolean;
        resolve: (() => void) | null;
      };
      const processGlobal = globalThis as typeof globalThis & {
        __staticComicDialogGates?: Map<string, DialogGate>;
      };
      const gate = processGlobal.__staticComicDialogGates?.get(id);
      if (gate === undefined) {
        throw new Error("Deferred dialog gate is unavailable.");
      }
      gate.released = true;
      gate.resolve?.();
    }, gateId);
  };
}

function minimalWaveFixture(): Buffer {
  const bytes = Buffer.alloc(44);
  bytes.write("RIFF", 0, "ascii");
  bytes.writeUInt32LE(36, 4);
  bytes.write("WAVE", 8, "ascii");
  bytes.write("fmt ", 12, "ascii");
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(8_000, 24);
  bytes.writeUInt32LE(16_000, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write("data", 36, "ascii");
  bytes.writeUInt32LE(0, 40);
  return bytes;
}
