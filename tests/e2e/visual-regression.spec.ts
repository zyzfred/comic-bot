import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import {
  electron,
  launchIsolatedPackagedApp,
} from "./isolated-packaged-app";

const executablePath = join(
  process.cwd(),
  "out",
  "静态漫工作台-darwin-arm64",
  "静态漫工作台.app",
  "Contents",
  "MacOS",
  "静态漫工作台",
);

const screenshotOptions = {
  animations: "disabled" as const,
  caret: "hide" as const,
  scale: "css" as const,
};

test("欢迎页的浅色与深色主题保持稳定", async () => {
  const { electronApplication, close } =
    await launchIsolatedPackagedApp(executablePath);

  try {
    const page = await electronApplication.firstWindow();
    await expect(page.getByRole("heading", { name: "开始创作" })).toBeVisible();
    await expect(page).toHaveScreenshot("welcome-light.png", screenshotOptions);

    await page
      .getByRole("button", { name: "切换到深色外观" })
      .click();
    await expect(
      page.getByRole("button", { name: "切换到浅色外观" }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(page).toHaveScreenshot("welcome-dark.png", screenshotOptions);
  } finally {
    await close();
  }
});

test("创建项目后的 Focus 工作区保持稳定的 shell 几何", async () => {
  const temporaryRoot = await mkdtemp(join(tmpdir(), "static-comic-visual-project-"));
  const profilePath = join(temporaryRoot, "electron-profile");

  try {
    const electronApplication = await electron.launch({
      executablePath,
      args: [`--user-data-dir=${profilePath}`],
    });

    try {
      await electronApplication.evaluate(({ dialog }, selectedPath) => {
        dialog.showOpenDialog = async () => ({
          canceled: false,
          filePaths: [selectedPath],
        });
      }, temporaryRoot);

      const page = await electronApplication.firstWindow();
      await page.getByRole("button", { name: "新建项目" }).click();
      await page.getByLabel("项目名称").fill("视觉回归项目");
      await page.getByRole("button", { name: "选择位置" }).click();
      await page.getByRole("radio", { name: "横屏 16:9" }).check();
      await page.getByRole("button", { name: "创建" }).click();

      await expect(page.getByRole("heading", { name: "视觉回归项目" })).toBeVisible();
      await expect(
        page.getByRole("navigation", { name: "项目与制作" }),
      ).toBeVisible();
      await expect(
        page.getByRole("complementary", { name: "检查器" }),
      ).toBeVisible();
      await expect(page).toHaveScreenshot(
        "project-shell-light.png",
        screenshotOptions,
      );

      await page
        .getByRole("button", { name: "切换到深色外观" })
        .click();
      await expect(
        page.getByRole("button", { name: "切换到浅色外观" }),
      ).toHaveAttribute("aria-pressed", "true");
      await expect(page).toHaveScreenshot(
        "project-shell-dark.png",
        screenshotOptions,
      );
    } finally {
      await electronApplication.close();
    }
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});
