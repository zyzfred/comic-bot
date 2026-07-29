import { constants as fileSystemConstants } from "node:fs";
import { access } from "node:fs/promises";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { launchIsolatedPackagedApp } from "./isolated-packaged-app";

const executablePath = join(
  process.cwd(),
  "out",
  "静态漫工作台-darwin-arm64",
  "静态漫工作台.app",
  "Contents",
  "MacOS",
  "静态漫工作台"
);

const deliveryHelperPath = join(
  process.cwd(),
  "out",
  "静态漫工作台-darwin-arm64",
  "静态漫工作台.app",
  "Contents",
  "Resources",
  "static-comic-safe-delivery-fs",
);

test("the packaged app includes its executable Delivery helper", async () => {
  await expect(
    access(deliveryHelperPath, fileSystemConstants.X_OK),
  ).resolves.toBeUndefined();
});

test("the packaged app shows Chinese welcome and create states in a sandboxed Renderer", async () => {
  const { electronApplication, close } =
    await launchIsolatedPackagedApp(executablePath);

  try {
    const page = await electronApplication.firstWindow();

    await expect(page.getByRole("heading", { name: "开始创作" })).toBeVisible();
    await expect(page.getByRole("button", { name: "新建项目" })).toBeVisible();
    await expect(page.getByRole("button", { name: "打开项目" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "最近项目" })).toBeVisible();
    await expect(page.getByText("还没有项目")).toBeVisible();

    const rendererGlobals = await page.evaluate(() => ({
      requireType: typeof (globalThis as { require?: unknown }).require,
      processType: typeof (globalThis as { process?: unknown }).process
    }));
    expect(rendererGlobals).toEqual({
      requireType: "undefined",
      processType: "undefined"
    });

    const narrationMediaStatus = await page.evaluate(async () => {
      const response = await fetch(
        `static-comic-media://audio/${"a".repeat(32)}`
      );
      return response.status;
    });
    expect(narrationMediaStatus).toBe(404);

    await page.getByRole("button", { name: "新建项目" }).click();
    await expect(page.getByRole("dialog", { name: "新建项目" })).toBeVisible();
    await expect(page.getByLabel("项目名称")).toBeVisible();
    await expect(page.getByRole("button", { name: "选择位置" })).toBeVisible();
    await expect(page.getByRole("radio", { name: "竖屏 9:16" })).toBeVisible();
    await expect(page.getByRole("radio", { name: "横屏 16:9" })).toBeVisible();
    await expect(page.getByText("创建后不可更改")).toBeVisible();
  } finally {
    await close();
  }
});
