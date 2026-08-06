import {
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile
} from "node:fs/promises";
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

test("a packaged user journey imports a script, retries invalid analysis, saves narration edits, and reuses the cache", async () => {
  test.setTimeout(60_000);
  const temporaryRoot = await mkdtemp(join(tmpdir(), "static-comic-analysis-e2e-"));
  const electronProfilePath = join(temporaryRoot, "electron-profile");
  const fakeBinPath = join(temporaryRoot, "fake-bin");
  const fakeAgentPath = join(fakeBinPath, "fake-script-analysis-codex.mjs");
  const fakeCodexPath = join(fakeBinPath, "codex");
  const sourcePath = join(
    process.cwd(),
    "tests/fixtures/fanren-script-sample.txt"
  );

  try {
    await mkdir(fakeBinPath);
    await copyFile(
      join(process.cwd(), "tests/fixtures/fake-script-analysis-codex.mjs"),
      fakeAgentPath
    );
    await writeFile(
      fakeCodexPath,
      `#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(fakeAgentPath)} "$@"\n`,
      "utf8"
    );
    await chmod(fakeCodexPath, 0o755);

    const electronApplication = await electron.launch({
      executablePath,
      args: [`--user-data-dir=${electronProfilePath}`],
      env: {
        ...process.env,
        PATH: `${fakeBinPath}:${process.env.PATH ?? "/usr/bin:/bin"}`
      }
    });
    try {
      await stubOpenDialog(electronApplication, temporaryRoot);
      const page = await electronApplication.firstWindow();
      await page.getByRole("button", { name: "新建项目" }).click();
      await page.getByLabel("项目名称").fill("剧本分析验收");
      await page.getByRole("button", { name: "选择位置" }).click();
      await page.getByRole("radio", { name: "竖屏 9:16" }).check();
      await page.getByRole("button", { name: "创建" }).click();

      await stubOpenDialog(electronApplication, sourcePath);
      await page.getByRole("button", { name: "导入剧本" }).click();
      await expect(
        page.getByRole("heading", { name: "fanren-script-sample.txt" })
      ).toBeVisible();
      await expect(page.getByRole("button", { name: "分析剧本" })).toBeVisible();

      await page.getByRole("button", { name: "分析剧本" }).click();
      await expect(
        page.getByRole("progressbar", { name: "剧本分析进度" })
      ).toBeVisible();
      await expect(
        page.getByRole("progressbar", { name: "剧本分析进度" })
      ).toHaveAttribute("aria-valuetext", "Agent 正在分析剧本…", {
        timeout: 15_000,
      });
      await writeFile(join(fakeBinPath, "release-1.marker"), "release\n", "utf8");

      const validationAlert = page.getByRole("alert");
      await expect(validationAlert).toContainText("分析结果需要检查", {
        timeout: 15_000
      });
      await expect(
        page.getByRole("list", { name: "验证问题" })
      ).toBeVisible();
      await validationAlert.getByRole("button", { name: "再试一次" }).click();
      await expect(
        page.getByRole("progressbar", { name: "剧本分析进度" })
      ).toBeVisible();
      await expect(
        page.getByRole("progressbar", { name: "剧本分析进度" })
      ).toHaveAttribute("aria-valuetext", "Agent 正在分析剧本…", {
        timeout: 15_000,
      });
      await writeFile(join(fakeBinPath, "release-2.marker"), "release\n", "utf8");

      const editor = page.getByRole("textbox", { name: "可朗读内容" });
      await expect(editor).toBeVisible({ timeout: 15_000 });
      const narration = await editor.inputValue();
      expect(narration).toContain("指甲抠进岩缝");
      expect(narration).toContain("正午前爬不上碎骨崖");
      expect(narration).toContain("这地方，门是从外面锁死的");
      expect(narration).not.toContain("【爆款 Hook】");
      expect(narration).not.toContain("【改写后小说内容】");
      expect(narration).not.toContain("【结尾钩子】");
      await expect(page.getByRole("heading", { name: "章节" })).toBeVisible();
      await expect(page.getByRole("heading", { name: "故事边界" })).toBeVisible();
      await expect(page.getByText("结尾形成完整钩子")).toBeVisible();
      await expect(page.getByText("没有发现问题")).toBeVisible();
      expect(await invocationCount(fakeBinPath)).toBe(2);

      const manualNarrationLine = "这是人工补充并保存的旁白。";
      const editedNarration = `${narration}\n\n${manualNarrationLine}`;
      const saveButton = page.getByRole("button", { name: "保存修改" });
      await editor.fill(editedNarration);
      await expect(page.getByText("有未保存的修改")).toBeVisible();
      await expect(saveButton).toBeEnabled();
      await saveButton.click();
      await expect(page.getByText("旁白修改已保存")).toBeVisible();
      await expect(page.getByText("有未保存的修改")).not.toBeVisible();
      await expect(saveButton).toBeDisabled();
      await expect(editor).toHaveValue(editedNarration);

      await page.getByRole("button", { name: "重新分析" }).click();
      await expect(page.getByText("已复用上次结果")).toBeVisible({
        timeout: 15_000
      });
      await expect(editor).toHaveValue(editedNarration);
      await expect(saveButton).toBeDisabled();
      expect(await invocationCount(fakeBinPath)).toBe(2);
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

async function invocationCount(fakeBinPath: string): Promise<number> {
  return Number.parseInt(
    await readFile(join(fakeBinPath, "invocation-count.txt"), "utf8"),
    10
  );
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'"'"'`)}'`;
}
