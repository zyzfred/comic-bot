import {
  access,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  writeFile
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { _electron as electron, expect, test } from "@playwright/test";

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

test("the packaged desktop isolates the Production Engine in a utility process", async () => {
  const electronApplication = await electron.launch({ executablePath });

  try {
    await electronApplication.firstWindow();
    const productionProcesses = await electronApplication.evaluate(({ app }) =>
      app
        .getAppMetrics()
        .filter(
          (metric) =>
            metric.type === "Utility" &&
            metric.name === "static-comic-production-engine"
        )
    );

    expect(productionProcesses).toHaveLength(1);
  } finally {
    await electronApplication.close();
  }
});

test("concurrent create requests preserve one Project writer", async () => {
  const temporaryRoot = await mkdtemp(join(tmpdir(), "static-comic-writer-"));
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
      await page.getByRole("button", { name: "选择位置" }).click();

      const results = await page.evaluate(() => {
        const desktopApi = (
          window as typeof window & { staticComic: StaticComicDesktopApi }
        ).staticComic;
        return Promise.all([
          desktopApi.createProject({
            title: "并发项目甲",
            primaryAspectRatio: "9:16"
          }),
          desktopApi.createProject({
            title: "并发项目乙",
            primaryAspectRatio: "16:9"
          })
        ]);
      });

      expect(results.filter((result) => result.ok)).toHaveLength(1);
      const packages = (await readdir(temporaryRoot)).filter((name) =>
        name.endsWith(".staticcomic")
      );
      expect(packages).toHaveLength(1);
      await expect(
        access(join(temporaryRoot, packages[0]!, "project.lock"))
      ).resolves.toBeUndefined();
    } finally {
      await electronApplication.close();
    }
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});

test("the desktop restarts a crashed Production Engine and releases its recovered Project lock", async () => {
  const temporaryRoot = await mkdtemp(join(tmpdir(), "static-comic-utility-"));
  const electronProfilePath = join(temporaryRoot, "electron-profile");
  const packagePath = join(temporaryRoot, "进程恢复.staticcomic");

  try {
    const firstApplication = await electron.launch({
      executablePath,
      args: [`--user-data-dir=${electronProfilePath}`]
    });
    try {
      await stubOpenDialog(firstApplication, temporaryRoot);
      const page = await firstApplication.firstWindow();
      await page.getByRole("button", { name: "新建项目" }).click();
      await page.getByLabel("项目名称").fill("进程恢复");
      await page.getByRole("button", { name: "选择位置" }).click();
      await page.getByRole("radio", { name: "竖屏 9:16" }).check();
      await page.getByRole("button", { name: "创建" }).click();
      await expect(page.getByRole("heading", { name: "进程恢复" })).toBeVisible();

      const projectDocumentPath = join(packagePath, "project.json");
      const originalProjectDocument = await readFile(projectDocumentPath, "utf8");
      const delayedRecoveryDocument = {
        ...(JSON.parse(originalProjectDocument) as Record<string, unknown>),
        recoveryDelay: "x".repeat(64 * 1024 * 1024)
      };
      await writeFile(projectDocumentPath, JSON.stringify(delayedRecoveryDocument));
      const restoredProjectDocumentPath = `${projectDocumentPath}.restore`;
      await writeFile(restoredProjectDocumentPath, originalProjectDocument);

      const firstProcessId = await requiredProductionProcessId(firstApplication);
      await firstApplication.evaluate((_electron, processId) => {
        process.kill(processId, "SIGKILL");
      }, firstProcessId);
      const secondProcessId = await killReplacementProcess(
        firstApplication,
        firstProcessId
      );
      await rename(restoredProjectDocumentPath, projectDocumentPath);
      await waitForReplacementProcess(firstApplication, secondProcessId);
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
      await page.getByRole("button", { name: "打开项目" }).click();
      await expect(page.getByRole("heading", { name: "进程恢复" })).toBeVisible();
    } finally {
      await restartedApplication.close();
    }
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});

test("a failed Project recovery can be retried after its package returns", async () => {
  const temporaryRoot = await mkdtemp(join(tmpdir(), "static-comic-retry-"));
  const electronProfilePath = join(temporaryRoot, "electron-profile");
  const packagePath = join(temporaryRoot, "可恢复项目.staticcomic");
  const unavailablePath = join(temporaryRoot, "暂时移开的项目.staticcomic");

  try {
    const electronApplication = await electron.launch({
      executablePath,
      args: [`--user-data-dir=${electronProfilePath}`]
    });
    try {
      await stubOpenDialog(electronApplication, temporaryRoot);
      const page = await electronApplication.firstWindow();
      await page.getByRole("button", { name: "新建项目" }).click();
      await page.getByLabel("项目名称").fill("可恢复项目");
      await page.getByRole("button", { name: "选择位置" }).click();
      await page.getByRole("radio", { name: "竖屏 9:16" }).check();
      await page.getByRole("button", { name: "创建" }).click();
      await expect(page.getByRole("heading", { name: "可恢复项目" })).toBeVisible();

      await rename(packagePath, unavailablePath);
      const processId = await requiredProductionProcessId(electronApplication);
      await electronApplication.evaluate((_electron, id) => {
        process.kill(id, "SIGKILL");
      }, processId);

      const recoveryAlert = page.getByRole("alert");
      await expect(
        recoveryAlert.getByRole("heading", { name: "无法恢复项目" })
      ).toBeVisible();

      await rename(unavailablePath, packagePath);
      await recoveryAlert.getByRole("button", { name: "再试一次" }).click();
      await expect(recoveryAlert).toBeHidden();
      await expect(page.getByRole("heading", { name: "可恢复项目" })).toBeVisible();
      await expect.poll(() => productionProcessId(electronApplication)).not.toBeNull();
    } finally {
      await electronApplication.close();
    }
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});

test("ready handshakes do not erase the bounded crash-restart budget", async () => {
  const temporaryRoot = await mkdtemp(join(tmpdir(), "static-comic-budget-"));
  const electronProfilePath = join(temporaryRoot, "electron-profile");

  try {
    const electronApplication = await electron.launch({
      executablePath,
      args: [`--user-data-dir=${electronProfilePath}`]
    });
    try {
      const page = await electronApplication.firstWindow();
      let processId = await requiredProductionProcessId(electronApplication);
      for (let attempt = 0; attempt < 3; attempt += 1) {
        await electronApplication.evaluate((_electron, id) => {
          process.kill(id, "SIGKILL");
        }, processId);
        processId = await waitForReplacementProcess(
          electronApplication,
          processId
        );
      }

      await electronApplication.evaluate((_electron, id) => {
        process.kill(id, "SIGKILL");
      }, processId);
      await page.waitForTimeout(1_000);
      expect(await productionProcessId(electronApplication)).toBeNull();
      await expect(
        page.getByRole("alert").getByRole("heading", {
          name: "生产引擎暂时不可用"
        })
      ).toBeVisible();
    } finally {
      await electronApplication.close();
    }
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});

async function productionProcessId(
  electronApplication: Awaited<ReturnType<typeof electron.launch>>
): Promise<number | null> {
  return electronApplication.evaluate(({ app }) => {
    const metric = app
      .getAppMetrics()
      .find(
        ({ type, name }) =>
          type === "Utility" && name === "static-comic-production-engine"
      );
    return metric?.pid ?? null;
  });
}

async function requiredProductionProcessId(
  electronApplication: Awaited<ReturnType<typeof electron.launch>>
): Promise<number> {
  const processId = await productionProcessId(electronApplication);
  expect(processId).not.toBeNull();
  return processId!;
}

async function waitForReplacementProcess(
  electronApplication: Awaited<ReturnType<typeof electron.launch>>,
  previousProcessId: number
): Promise<number> {
  let replacementProcessId: number | null = null;
  await expect
    .poll(async () => {
      const processId = await productionProcessId(electronApplication);
      if (processId !== null && processId !== previousProcessId) {
        replacementProcessId = processId;
      }
      return replacementProcessId;
    }, { intervals: [5, 10, 20, 50], timeout: 5_000 })
    .not.toBeNull();
  return replacementProcessId!;
}

async function killReplacementProcess(
  electronApplication: Awaited<ReturnType<typeof electron.launch>>,
  previousProcessId: number
): Promise<number> {
  let killedProcessId: number | null = null;
  await expect
    .poll(async () => {
      const processId = await electronApplication.evaluate(
        ({ app }, previousId) => {
          const replacement = app
            .getAppMetrics()
            .find(
              ({ type, name, pid }) =>
                type === "Utility" &&
                name === "static-comic-production-engine" &&
                pid !== previousId
            );
          if (replacement === undefined) {
            return null;
          }
          try {
            process.kill(replacement.pid, "SIGKILL");
            return replacement.pid;
          } catch {
            return null;
          }
        },
        previousProcessId
      );
      if (processId !== null) {
        killedProcessId = processId;
      }
      return killedProcessId;
    }, { intervals: [5, 10, 20, 50], timeout: 5_000 })
    .not.toBeNull();
  return killedProcessId!;
}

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
