import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { electron } from "./isolated-packaged-app";

import type { StaticComicDesktopApi } from "../../src/shared/desktop-api";

const executablePath = join(
  process.cwd(),
  "out",
  "静态漫工作台-darwin-arm64",
  "静态漫工作台.app",
  "Contents",
  "MacOS",
  "静态漫工作台"
);

test("CLI discovery shows actionable Codex and Kimi states without executable paths", async () => {
  const temporaryRoot = await mkdtemp(join(tmpdir(), "static-comic-cli-ui-"));
  const electronProfilePath = join(temporaryRoot, "electron-profile");

  try {
    const electronApplication = await electron.launch({
      executablePath,
      args: [`--user-data-dir=${electronProfilePath}`]
    });
    try {
      await electronApplication.evaluate(({ dialog }, selectedPath) => {
        dialog.showOpenDialog = async () => ({
          canceled: false,
          filePaths: [selectedPath]
        });
      }, temporaryRoot);
      const page = await electronApplication.firstWindow();
      const capabilityResult = await page.evaluate(() =>
        (
          window as typeof window & { staticComic: StaticComicDesktopApi }
        ).staticComic.discoverCliCapabilities()
      );
      expect(JSON.stringify(capabilityResult)).not.toContain("executable");
      expect(JSON.stringify(capabilityResult)).not.toMatch(
        /\/(?:Users|Applications|opt|usr|bin)\//u
      );
      await page.getByRole("button", { name: "新建项目" }).click();
      await page.getByLabel("项目名称").fill("命令行检查");
      await page.getByRole("button", { name: "选择位置" }).click();
      await page.getByRole("radio", { name: "竖屏 9:16" }).check();
      await page.getByRole("button", { name: "创建" }).click();
      await page.getByRole("button", { name: "设置", exact: true }).click();

      const terminalStatus = /^(?:可用|未找到|版本不支持|需要检查)$/u;
      for (const name of ["Codex CLI", "Kimi CLI"]) {
        const row = page.getByRole("group", { name });
        await expect(row.getByText(terminalStatus)).toBeVisible({
          timeout: 10_000
        });
        const visibleText = (await row.textContent()) ?? "";
        if (visibleText.includes("可用")) {
          expect(visibleText).toMatch(/版本\s+\S+/u);
        }
        expect(visibleText).not.toMatch(
          /\/(?:Users|Applications|opt|usr|bin)\//u
        );
      }

      const cliSection = page.getByRole("region", { name: "命令行程序" });
      const refresh = cliSection.getByRole("button");
      await expect(refresh).toHaveText("重新检查");
      await refresh.click();
      await expect(refresh).toHaveText("正在检查…");
      await expect(refresh).toHaveText("重新检查", { timeout: 10_000 });
    } finally {
      await electronApplication.close();
    }
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});
