import {
  chmod,
  copyFile,
  mkdtemp,
  readFile,
  rm,
  symlink
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  expect,
  test,
  type Locator
} from "@playwright/test";

import type { StaticComicDesktopApi } from "../../src/shared/desktop-api";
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

test.use({ screenshot: "off", trace: "off", video: "off" });

test("a console-only custom CLI stays out of production Profiles and runs through the packaged Agent console", async () => {
  test.setTimeout(45_000);
  const temporaryRoot = await mkdtemp(
    join(tmpdir(), "static-comic-agent-profile-")
  );
  const electronProfilePath = join(temporaryRoot, "electron-profile");
  const packagePath = join(temporaryRoot, "Agent 控制台.staticcomic");
  const fixturePath = join(temporaryRoot, "fixture-agent");

  try {
    await copyFile(
      join(process.cwd(), "tests/fixtures/fake-interactive-agent.mjs"),
      fixturePath
    );
    await chmod(fixturePath, 0o755);
    await symlink(process.execPath, join(temporaryRoot, "node"), "file");

    const electronApplication = await electron.launch({
      executablePath,
      args: [`--user-data-dir=${electronProfilePath}`]
    });
    try {
      await stubOpenDialog(electronApplication, temporaryRoot);
      const page = await electronApplication.firstWindow();
      await page.getByRole("button", { name: "新建项目" }).click();
      await page.getByLabel("项目名称").fill("Agent 控制台");
      await page.getByRole("button", { name: "选择位置" }).click();
      await page.getByRole("radio", { name: "竖屏 9:16" }).check();
      await page.getByRole("button", { name: "创建" }).click();

      await page.getByRole("button", { name: "设置", exact: true }).click();
      const agentSettings = page.getByRole("region", { name: "Agent 配置" });
      await expect(agentSettings).toBeVisible();
      await expect(
        agentSettings.getByRole("tab", { name: "剧本整理" })
      ).toHaveAttribute("aria-selected", "true");
      await agentSettings
        .getByRole("tab", { name: "剧本整理" })
        .press("ArrowRight");
      await expect(
        agentSettings.getByRole("tab", { name: "主角设计" })
      ).toHaveAttribute("aria-selected", "true");
      await agentSettings
        .getByRole("tab", { name: "主角设计" })
        .press("Home");
      await expect(
        agentSettings.getByRole("tab", { name: "剧本整理" })
      ).toHaveAttribute("aria-selected", "true");

      await stubOpenDialog(electronApplication, fixturePath);
      await agentSettings
        .getByRole("button", { name: /添加自定义 CLI/u })
        .click();
      const installationSelect = agentSettings.getByLabel("命令行程序", {
        exact: true
      });
      await expect(installationSelect).toHaveValue(
        "cli_installation_codex_default",
        { timeout: 10_000 }
      );
      await expect(installationSelect.locator("option:checked")).toContainText(
        "Codex CLI"
      );
      await expect(
        agentSettings.getByRole("button", { name: "保存 Agent 配置" })
      ).toBeDisabled();

      const publicSettings = await page.evaluate(async () => {
        const api = (
          window as typeof window & { staticComic: StaticComicDesktopApi }
        ).staticComic;
        return api.getAgentSettings();
      });
      expect(JSON.stringify(publicSettings)).not.toContain("executablePath");
      expect(JSON.stringify(publicSettings)).not.toContain(fixturePath);
      expect(
        publicSettings.ok &&
          publicSettings.value.installations.some(
            ({ label }) => label === "fixture-agent"
          )
      ).toBe(true);

      const profilesText = await readFile(
        join(packagePath, "agents/profiles.json"),
        "utf8"
      );
      expect(profilesText).toContain("cli_installation_");
      expect(profilesText).not.toContain(fixturePath);
      expect(profilesText).not.toContain(temporaryRoot);

      await page
        .getByRole("navigation", { name: "制作阶段" })
        .getByRole("button", { name: /剧本/u })
        .click();
      await page.getByRole("button", { name: "Agent 控制台" }).click();
      await expect(
        page.getByText("以下内容来自外部 CLI，请勿输入敏感信息")
      ).toBeVisible();
      const consoleInstallationSelect = page.locator(
        "#agent-console .agent-console-installation select"
      );
      const customConsoleOption = consoleInstallationSelect
        .locator("option")
        .filter({ hasText: "fixture-agent · 1.0.0" });
      await expect(customConsoleOption).toHaveCount(1);
      await consoleInstallationSelect.selectOption(
        (await customConsoleOption.getAttribute("value")) ?? ""
      );
      await page.getByRole("button", { name: "打开 CLI 会话" }).click();
      const output = page.getByRole("log", { name: "Agent 运行输出" });
      await expect(output).toContainText("READY", { timeout: 10_000 });

      const terminalInput = output.locator(".xterm-helper-textarea");
      await terminalInput.focus();
      await terminalInput.press("ArrowUp");
      await expect(output).toContainText("ARROW_UP");

      await electronApplication.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0]?.setSize(1380, 820);
      });
      await expect(output).toContainText(/RESIZED \d+x\d+/u);

      await page.getByRole("button", { name: "Agent 控制台" }).click();
      await expect(page.locator(".agent-console > .sr-only")).toHaveText(
        "正在运行"
      );
      await page.getByRole("button", { name: "Agent 控制台" }).click();

      const input = page.getByPlaceholder("向 CLI 继续说明…");
      await input.fill("PING");
      await page.getByRole("button", { name: "发送" }).click();
      await expect(output).toContainText("PONG");

      await input.fill("SPAWN_CHILD");
      await page.getByRole("button", { name: "发送" }).click();
      const stoppedChildPid = await readChildPid(output);
      await page.getByRole("button", { name: "停止" }).click();
      await expect(
        page
          .getByRole("region", { name: "Agent 控制台" })
          .getByRole("status")
      ).toHaveText("已停止", { timeout: 8_000 });
      await expect
        .poll(() => processExists(stoppedChildPid), { timeout: 5_000 })
        .toBe(false);

      await page.getByRole("button", { name: "重新运行" }).click();
      await expect(output).toContainText("READY", { timeout: 10_000 });
      await input.fill("SPAWN_CHILD");
      await page.getByRole("button", { name: "发送" }).click();
      const shutdownChildPid = await readChildPid(output);

      await electronApplication.close();
      await expect
        .poll(() => processExists(shutdownChildPid), { timeout: 8_000 })
        .toBe(false);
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
  await electronApplication.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [path]
    });
  }, selectedPath);
}

async function readChildPid(
  output: Locator
): Promise<number> {
  await expect(output).toContainText(/CHILD_PID \d+/u);
  const childPid = Number((await output.textContent())?.match(/CHILD_PID (\d+)/u)?.[1]);
  expect(Number.isSafeInteger(childPid) && childPid > 0).toBe(true);
  return childPid;
}

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}
