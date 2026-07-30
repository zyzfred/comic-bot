import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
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

test.use({ screenshot: "off", trace: "off", video: "off" });

test("configuring a MiniMax secret exposes only status and leaves the Project portable", async () => {
  const temporaryRoot = await mkdtemp(join(tmpdir(), "static-comic-settings-"));
  const electronProfilePath = join(temporaryRoot, "electron-profile");
  const packagePath = join(temporaryRoot, "密钥隔离.staticcomic");
  const sentinel = `ticket-02-secret-${randomUUID()}`;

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
      await page.getByRole("button", { name: "新建项目" }).click();
      const projectTitle = page.getByLabel("项目名称");
      await projectTitle.fill("密钥隔离");
      await expect(projectTitle).toHaveValue("密钥隔离");
      await page.getByRole("button", { name: "选择位置" }).click();
      await page.getByRole("radio", { name: "竖屏 9:16" }).check();
      await page.getByRole("button", { name: "创建" }).click();
      await expect(
        page.getByRole("heading", { name: "密钥隔离", exact: true })
      ).toBeVisible();

      await page.getByRole("button", { name: "设置", exact: true }).click();
      await expect(
        page.getByRole("heading", { name: "服务与密钥" })
      ).toBeVisible();
      const minimaxRow = page.getByRole("group", { name: "MiniMax" });
      await expect(minimaxRow.getByText("未配置", { exact: true })).toBeVisible();
      await minimaxRow.getByRole("button", { name: "配置" }).click();

      const dialog = page.getByRole("dialog", { name: "配置 MiniMax" });
      await dialog.getByLabel("API Key").fill(sentinel);
      await dialog.getByRole("button", { name: "保存" }).click();
      await expect(dialog).toBeHidden();
      await expect(minimaxRow.getByText("已配置", { exact: true })).toBeVisible();

      const bridgeProjection = await page.evaluate(async () => {
        const api = (
          window as typeof window & { staticComic: StaticComicDesktopApi }
        ).staticComic;
        return {
          keys: Object.keys(api).sort(),
          status: await api.getSecretStatus()
        };
      });
      expect(bridgeProjection.keys).not.toContain("getSecret");
      expect(JSON.stringify(bridgeProjection)).not.toContain(sentinel);
      expect(await page.locator("body").textContent()).not.toContain(sentinel);

      const userDataPath = await electronApplication.evaluate(({ app }) =>
        app.getPath("userData")
      );
      expect(await directoryContains(packagePath, sentinel)).toBe(false);
      expect(await directoryContains(userDataPath, sentinel)).toBe(false);
      expect(
        (await stat(join(userDataPath, "settings", "secrets.v1.json"))).mode &
          0o777
      ).toBe(0o600);
      const secretAudit = spawnSync(
        process.execPath,
        ["scripts/secret-scan.mjs", packagePath, userDataPath],
        {
          cwd: process.cwd(),
          encoding: "utf8",
          env: {
            ...process.env,
            STATIC_COMIC_SECRET_SENTINEL: sentinel
          }
        }
      );
      expect(secretAudit.status, secretAudit.stderr).toBe(0);
      expect(`${secretAudit.stdout}\n${secretAudit.stderr}`).not.toContain(
        sentinel
      );
    } finally {
      await electronApplication.close();
    }
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});

async function directoryContains(
  directoryPath: string,
  value: string
): Promise<boolean> {
  const entries = await readdir(directoryPath, { withFileTypes: true });
  for (const entry of entries) {
    const path = join(directoryPath, entry.name);
    if (entry.isDirectory()) {
      if (await directoryContains(path, value)) {
        return true;
      }
    } else if (entry.isFile()) {
      const contents = await readFile(path);
      if (contents.includes(Buffer.from(value, "utf8"))) {
        return true;
      }
    }
  }
  return false;
}
