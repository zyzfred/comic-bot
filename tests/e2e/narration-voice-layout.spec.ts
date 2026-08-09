import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { electron } from "./isolated-packaged-app";

const fixtureExecutablePath = join(
  process.cwd(),
  "out",
  "静态漫工作台 E2E-darwin-arm64",
  "静态漫工作台 E2E.app",
  "Contents",
  "MacOS",
  "静态漫工作台 E2E",
);

test("窄窗口中的声音目录恢复动作不与音色分组重叠", async () => {
  const temporaryRoot = await mkdtemp(
    join(tmpdir(), "static-comic-voice-layout-"),
  );
  const electronProfilePath = join(temporaryRoot, "electron-profile");
  let application;
  try {
    application = await electron.launch({
      executablePath: fixtureExecutablePath,
      args: [`--user-data-dir=${electronProfilePath}`],
    });
    await application.evaluate(async ({ dialog }, destination) => {
      dialog.showOpenDialog = async () => ({
        canceled: false,
        filePaths: [destination],
      });
    }, temporaryRoot);
    const page = await application.firstWindow();
    await page.setViewportSize({ width: 1_180, height: 720 });

    await page.getByRole("button", { name: "新建项目" }).click();
    await page.getByLabel("项目名称").fill("声音布局验收");
    await page.getByRole("button", { name: "选择位置" }).click();
    await page.getByRole("radio", { name: "竖屏 9:16" }).check();
    await page.getByRole("button", { name: "创建", exact: true }).click();
    await page
      .getByRole("navigation", { name: "制作阶段" })
      .getByRole("button", { name: /^声音/u })
      .click();

    const catalog = page.locator(".narration-voice-catalog");
    await expect(catalog).toBeVisible();
    await expect(catalog.getByRole("alert")).toContainText(
      "声音列表未能载入",
    );

    const geometry = await catalog.evaluate((element) => {
      const status = element.querySelector<HTMLElement>(
        ".narration-voice-catalog-status",
      )!;
      const retry = status.querySelector<HTMLElement>("button")!;
      const firstGroup = element.querySelector<HTMLElement>(
        ".narration-voice-group",
      )!;
      const groups = element.querySelector<HTMLElement>(
        ".narration-voice-groups",
      )!;
      const bounds = (target: HTMLElement) => {
        const rect = target.getBoundingClientRect();
        return {
          top: rect.top,
          right: rect.right,
          bottom: rect.bottom,
          left: rect.left,
        };
      };
      return {
        status: bounds(status),
        retry: bounds(retry),
        firstGroup: bounds(firstGroup),
        statusClientHeight: status.clientHeight,
        statusScrollHeight: status.scrollHeight,
        groupsOverflowY: getComputedStyle(groups).overflowY,
      };
    });

    expect(geometry.status.bottom).toBeLessThanOrEqual(
      geometry.firstGroup.top,
    );
    expect(geometry.retry.top).toBeGreaterThanOrEqual(geometry.status.top);
    expect(geometry.retry.right).toBeLessThanOrEqual(geometry.status.right);
    expect(geometry.retry.bottom).toBeLessThanOrEqual(geometry.status.bottom);
    expect(geometry.statusScrollHeight).toBeLessThanOrEqual(
      geometry.statusClientHeight,
    );
    expect(geometry.groupsOverflowY).toBe("auto");
  } finally {
    try {
      await application?.close();
    } finally {
      await rm(temporaryRoot, { recursive: true, force: true });
    }
  }
});
