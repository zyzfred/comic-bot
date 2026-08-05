import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { electron } from "./isolated-packaged-app";

const executablePath = join(
  process.cwd(),
  "out",
  "静态漫工作台-darwin-arm64",
  "静态漫工作台.app",
  "Contents",
  "MacOS",
  "静态漫工作台"
);

test("a user creates a portable Project and reopens it after an application restart", async () => {
  const temporaryRoot = await mkdtemp(join(tmpdir(), "static-comic-desktop-"));
  const packagePath = join(temporaryRoot, "凡人静态漫.staticcomic");
  const electronProfilePath = join(temporaryRoot, "electron-profile");

  try {
    const firstApplication = await electron.launch({
      executablePath,
      args: [`--user-data-dir=${electronProfilePath}`]
    });
    try {
      await stubOpenDialog(firstApplication, temporaryRoot);
      const page = await firstApplication.firstWindow();

      await page.getByRole("button", { name: "新建项目" }).click();
      await page.getByLabel("项目名称").fill("凡人静态漫");
      await page.getByRole("button", { name: "选择位置" }).click();
      await page.getByRole("radio", { name: "竖屏 9:16" }).check();
      await expect(page.getByRole("button", { name: "创建" })).toBeEnabled();
      await page.getByRole("button", { name: "创建" }).click();

      await expect(page.getByRole("heading", { name: "凡人静态漫" })).toBeVisible();
      await expect(page.getByText("竖屏 9:16")).toBeVisible();
      await expect(page.getByRole("radio")).toHaveCount(0);

      const projectNavigation = page.getByRole("navigation", {
        name: "项目与制作"
      });
      await expect(projectNavigation).toHaveCSS("width", "224px");
      await expect(
        projectNavigation.getByRole("separator", {
          name: "调整项目总览宽度",
        }),
      ).toBeVisible();

      const stageRail = page.getByRole("navigation", { name: "制作阶段" });
      await expect(stageRail.getByRole("button")).toHaveCount(8);
      const scriptStage = stageRail.getByRole("button", {
        name: /剧本.*可以开始/
      });
      await expect(scriptStage).toHaveAttribute("aria-current", "step");
      const voiceStage = stageRail.getByRole("button", {
        name: /声音.*尚未开始/
      });
      await voiceStage.click();
      await expect(voiceStage).toHaveAttribute("aria-current", "step");
      await expect(
        page.getByRole("region", { name: "旁白工作区" })
      ).toBeVisible();

      const stageShortcuts = [
        "剧本",
        "声音",
        "分集",
        "节拍",
        "角色",
        "分镜",
        "生图",
        "成片",
      ];
      const stageHeadings = {
        节拍: "音乐与节拍",
        分镜: "设计分镜",
        生图: "生成图片",
        成片: "成片"
      } as const;
      for (const [index, stageName] of stageShortcuts.entries()) {
        await page.keyboard.press(`Meta+${index + 1}`);
        if (stageName === "剧本") {
          await expect(
            page.getByRole("region", { name: "剧本工作区" })
          ).toBeVisible();
        } else if (stageName === "声音") {
          await expect(
            page.getByRole("region", { name: "旁白工作区" })
          ).toBeVisible();
        } else if (stageName === "分集") {
          await expect(
            page.getByRole("region", { name: "分集与字幕工作区" })
          ).toBeVisible();
        } else if (stageName === "角色") {
          await expect(
            page.getByRole("region", { name: "角色设计工作区" })
          ).toBeVisible();
        } else if (stageName === "生图") {
          await expect(
            page
              .getByRole("region", { name: "生图工作区" })
              .getByRole("heading", { name: "生成图片", exact: true })
          ).toBeVisible();
        } else {
          await expect(
            page.getByRole("heading", {
              name: stageHeadings[stageName as keyof typeof stageHeadings],
              exact: true
            })
          ).toBeVisible();
        }
        await expect(
          stageRail.getByRole("button", { name: new RegExp(`^${stageName}`) })
        ).toHaveAttribute("aria-current", "step");
      }

      const inspector = page.getByRole("complementary", { name: "检查器" });
      await expect(inspector).toHaveCSS("width", "304px");
      const inspectorControls = page.getByRole("group", { name: "调整检查器" });
      const widenInspector = inspectorControls.getByRole("button", {
        name: "放大检查器"
      });
      for (let step = 0; step < 5; step += 1) {
        await widenInspector.click();
      }
      await expect(inspector).toHaveCSS("width", "420px");
      await expect(widenInspector).toBeDisabled();
      const projectWorkspace = page.getByRole("main", { name: "制作工作台" });
      expect(
        await projectWorkspace.evaluate(
          (element) => element.scrollWidth <= element.clientWidth
        )
      ).toBe(true);

      const narrowInspector = inspectorControls.getByRole("button", {
        name: "缩小检查器"
      });
      for (let step = 0; step < 6; step += 1) {
        await narrowInspector.click();
      }
      await expect(inspector).toHaveCSS("width", "280px");
      await expect(narrowInspector).toBeDisabled();

      const consoleToggle = page.getByRole("button", { name: "Agent 控制台" });
      await expect(consoleToggle).toHaveAttribute("aria-expanded", "false");
      await consoleToggle.click();
      await expect(consoleToggle).toHaveAttribute("aria-expanded", "true");
      await expect(
        page.getByText("以下内容来自外部 CLI，请勿输入敏感信息")
      ).toBeVisible();
      await page.keyboard.press("Meta+j");
      await expect(consoleToggle).toHaveAttribute("aria-expanded", "false");
      await page.keyboard.press("Meta+j");
      await expect(consoleToggle).toHaveAttribute("aria-expanded", "true");
      await expect(page.getByRole("button", { name: "导入剧本" })).toHaveCount(0);
    } finally {
      await firstApplication.close();
    }

    const restartedApplication = await electron.launch({
      executablePath,
      args: [`--user-data-dir=${electronProfilePath}`]
    });
    try {
      await stubOpenDialog(restartedApplication, packagePath);
      const page = await restartedApplication.firstWindow();

      await expect(page.getByRole("button", { name: "打开项目" })).toBeVisible();
      await page.keyboard.press("Meta+o");

      await expect(page.getByRole("heading", { name: "凡人静态漫" })).toBeVisible();
      await expect(page.getByText("竖屏 9:16")).toBeVisible();
      await expect(page.getByRole("radio")).toHaveCount(0);
    } finally {
      await restartedApplication.close();
    }
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});

test("a failed Project creation returns control with a clear recovery action", async () => {
  const temporaryRoot = await mkdtemp(join(tmpdir(), "static-comic-create-failure-"));
  const electronProfilePath = join(temporaryRoot, "electron-profile");

  try {
    const electronApplication = await electron.launch({
      executablePath,
      args: [`--user-data-dir=${electronProfilePath}`]
    });
    try {
      await stubOpenDialog(electronApplication, temporaryRoot);
      const page = await electronApplication.firstWindow();

      await page.getByRole("button", { name: "新建项目" }).click();
      const titleInput = page.getByLabel("项目名称");
      await titleInput.fill(".");
      await page.getByRole("button", { name: "选择位置" }).click();
      await page.getByRole("radio", { name: "竖屏 9:16" }).check();
      await page.getByRole("button", { name: "创建" }).click();

      await expect(page.getByRole("alert")).toContainText("无法创建项目");
      await expect(page.getByText("正在创建…")).toHaveCount(0);
      const recovery = page.getByRole("button", { name: "修改名称" });
      await recovery.click();
      await expect(titleInput).toBeFocused();
    } finally {
      await electronApplication.close();
    }
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});

test("a failed Project open returns control and can retry", async () => {
  const temporaryRoot = await mkdtemp(join(tmpdir(), "static-comic-open-failure-"));
  const electronProfilePath = join(temporaryRoot, "electron-profile");

  try {
    const electronApplication = await electron.launch({
      executablePath,
      args: [`--user-data-dir=${electronProfilePath}`]
    });
    try {
      await stubRejectedOpenDialog(electronApplication);
      const page = await electronApplication.firstWindow();

      await page.getByRole("button", { name: "打开项目" }).click();

      const alert = page.getByRole("alert");
      await expect(alert).toContainText("项目暂时不可用");
      await expect(alert).not.toContainText("dialog-rejection-sentinel");
      await expect(page.getByText("正在打开…")).toHaveCount(0);

      await stubCancelledOpenDialog(electronApplication);
      await page.getByRole("button", { name: "再试一次" }).click();
      await expect(alert).toHaveCount(0);
      await expect(page.getByRole("button", { name: "打开项目" })).toBeEnabled();
    } finally {
      await electronApplication.close();
    }
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});

test("an invalid Project document is distinguished from a temporarily unavailable Project", async () => {
  const temporaryRoot = await mkdtemp(join(tmpdir(), "static-comic-invalid-"));
  const packagePath = join(temporaryRoot, "损坏项目.staticcomic");
  const electronProfilePath = join(temporaryRoot, "electron-profile");

  try {
    await mkdir(packagePath);
    await writeFile(join(packagePath, "project.json"), "{}\n", "utf8");

    const electronApplication = await electron.launch({
      executablePath,
      args: [`--user-data-dir=${electronProfilePath}`]
    });
    try {
      await stubOpenDialog(electronApplication, packagePath);
      const page = await electronApplication.firstWindow();

      await page.getByRole("button", { name: "打开项目" }).click();

      const alert = page.getByRole("alert");
      await expect(alert).toContainText("无法打开项目");
      await expect(alert).toContainText(
        "请选择有效的静态漫项目，然后再试一次。"
      );
      await expect(alert).not.toContainText("项目暂时不可用");
    } finally {
      await electronApplication.close();
    }
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});

test("a failed location choice offers a working choose-again action", async () => {
  const temporaryRoot = await mkdtemp(join(tmpdir(), "static-comic-location-failure-"));
  const electronProfilePath = join(temporaryRoot, "electron-profile");

  try {
    const electronApplication = await electron.launch({
      executablePath,
      args: [`--user-data-dir=${electronProfilePath}`]
    });
    try {
      await stubRejectedOpenDialog(electronApplication);
      const page = await electronApplication.firstWindow();

      await page.getByRole("button", { name: "新建项目" }).click();
      await page.getByRole("button", { name: "选择位置" }).click();

      const alert = page.getByRole("alert");
      await expect(alert).toContainText("无法选择位置");
      await expect(alert).not.toContainText("dialog-rejection-sentinel");

      await stubOpenDialog(electronApplication, temporaryRoot);
      await page.getByRole("button", { name: "重新选择" }).click();
      await expect(alert).toHaveCount(0);
      await expect(page.getByText(temporaryRoot)).toBeVisible();
    } finally {
      await electronApplication.close();
    }
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});

async function stubOpenDialog(
  electronApplication: Awaited<ReturnType<typeof electron.launch>>,
  selectedPath: string
): Promise<void> {
  await electronApplication.evaluate(({ dialog }, filePath) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [filePath]
    });
  }, selectedPath);
}

async function stubRejectedOpenDialog(
  electronApplication: Awaited<ReturnType<typeof electron.launch>>
): Promise<void> {
  await electronApplication.evaluate(({ dialog }) => {
    dialog.showOpenDialog = async () => {
      throw new Error("dialog-rejection-sentinel");
    };
  });
}

async function stubCancelledOpenDialog(
  electronApplication: Awaited<ReturnType<typeof electron.launch>>
): Promise<void> {
  await electronApplication.evaluate(({ dialog }) => {
    dialog.showOpenDialog = async () => ({
      canceled: true,
      filePaths: []
    });
  });
}
