import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  writeFile
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import type { StaticComicDesktopApi } from "../../src/shared/desktop-api";
import { productionUtilityProtocolVersion } from "../../src/engine/utility-transport";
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
  "静态漫工作台"
);

test("the packaged desktop isolates the Production Engine in a utility process", async () => {
  const { electronApplication, close } =
    await launchIsolatedPackagedApp(executablePath);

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
    await close();
  }
});

test("the real Production Utility acknowledges shutdown after cancelling tool discovery", async () => {
  const temporaryRoot = await mkdtemp(join(tmpdir(), "static-comic-bgm-utility-"));
  const toolDirectory = join(temporaryRoot, "bin");
  await mkdir(toolDirectory);
  const processPaths = [
    join(temporaryRoot, "ffmpeg.pid"),
    join(temporaryRoot, "ffmpeg-descendant.pid"),
    join(temporaryRoot, "ffprobe.pid"),
    join(temporaryRoot, "ffprobe-descendant.pid")
  ];
  await installHangingAudioTool(
    join(toolDirectory, "ffmpeg"),
    "ffmpeg",
    processPaths[0]!,
    processPaths[1]!
  );
  await installHangingAudioTool(
    join(toolDirectory, "ffprobe"),
    "ffprobe",
    processPaths[2]!,
    processPaths[3]!
  );
  const { electronApplication, close } =
    await launchIsolatedPackagedApp(executablePath);

  try {
    await electronApplication.firstWindow();
    await electronApplication.evaluate(
      ({ app, utilityProcess }, options) => {
        const modulePath = `${app.getAppPath()}/.vite/build/production-utility.js`;
        const child = utilityProcess.fork(modulePath, [], {
          env: { PATH: options.toolDirectory },
          serviceName: "static-comic-bgm-lifecycle-test",
          stdio: "pipe"
        });
        const seenKinds: string[] = [];
        child.on("message", (message: unknown) => {
          if (
            typeof message === "object" &&
            message !== null &&
            "kind" in message
          ) {
            seenKinds.push(String(message.kind));
          }
        });
        const state = globalThis as typeof globalThis & {
          staticComicBgmLifecycleTest?: { child: typeof child; seenKinds: string[] };
        };
        state.staticComicBgmLifecycleTest = { child, seenKinds };
      },
      { toolDirectory }
    );
    await expect.poll(
      async () => {
        try {
          await Promise.all(processPaths.map((path) => access(path)));
          return true;
        } catch {
          return false;
        }
      },
      { timeout: 2_000 }
    ).toBe(true);
    const result = await electronApplication.evaluate(async (
      _electron,
      protocolVersion,
    ) => {
      const state = globalThis as typeof globalThis & {
        staticComicBgmLifecycleTest?: {
          child: {
            kill(): boolean;
            postMessage(message: unknown): void;
            on(event: "message", listener: (message: unknown) => void): void;
          };
          seenKinds: string[];
        };
      };
      const lifecycle = state.staticComicBgmLifecycleTest;
      if (lifecycle === undefined) {
        throw new Error("BGM lifecycle Utility is unavailable");
      }
      const shutdownId = "shutdown_packaged_discovery";
      const startedAt = Date.now();
      return new Promise<{ elapsedMs: number; seenKinds: string[] }>(
        (resolve, reject) => {
          const timeout = setTimeout(() => {
            lifecycle.child.kill();
            reject(
              new Error(
                `Utility shutdown timed out after ${lifecycle.seenKinds.join(",")}`
              )
            );
          }, 4_000);
          lifecycle.child.on("message", (message: unknown) => {
            if (
              typeof message === "object" &&
              message !== null &&
              "kind" in message &&
              message.kind === "shutdown-complete" &&
              "id" in message &&
              message.id === shutdownId
            ) {
              clearTimeout(timeout);
              lifecycle.child.kill();
              resolve({
                elapsedMs: Date.now() - startedAt,
                seenKinds: lifecycle.seenKinds
              });
            }
          });
          lifecycle.child.postMessage({
            kind: "shutdown",
            protocolVersion,
            id: shutdownId
          });
        }
      );
    }, productionUtilityProtocolVersion);

    expect(result.seenKinds).toContain("shutdown-complete");
    expect(result.seenKinds).not.toContain("ready");
    expect(result.elapsedMs).toBeLessThan(3_000);
    await expect.poll(
      async () => {
        const pids = await Promise.all(
          processPaths.map(async (path) => Number(await readFile(path, "utf8")))
        );
        return pids.every((pid) => !processIsAlive(pid));
      },
      { timeout: 2_000 }
    ).toBe(true);
  } finally {
    await electronApplication.evaluate(() => {
      const state = globalThis as typeof globalThis & {
        staticComicBgmLifecycleTest?: { child: { kill(): boolean } };
      };
      state.staticComicBgmLifecycleTest?.child.kill();
      delete state.staticComicBgmLifecycleTest;
    }).catch(() => undefined);
    await close();
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});

test("the real Production Utility acknowledges shutdown with a pending batch Agent request", async () => {
  const temporaryRoot = await mkdtemp(join(tmpdir(), "static-comic-batch-utility-"));
  const packagePath = join(temporaryRoot, "Pending Batch.staticcomic");
  const sourcePath = join(temporaryRoot, "source.txt");
  await writeFile(sourcePath, "第一章\n这是用于关闭协议验证的测试脚本。", "utf8");
  const { electronApplication, close } =
    await launchIsolatedPackagedApp(executablePath);

  try {
    await electronApplication.firstWindow();
    const result = await electronApplication.evaluate(async (
      { app, utilityProcess },
      options,
    ) => {
      const modulePath = `${app.getAppPath()}/.vite/build/production-utility.js`;
      const child = utilityProcess.fork(modulePath, [], {
        serviceName: "static-comic-pending-batch-lifecycle-test",
        stdio: "pipe",
      });
      const seenKinds: string[] = [];
      const messages: unknown[] = [];
      child.on("message", (message: unknown) => {
        messages.push(message);
        if (
          typeof message === "object" &&
          message !== null &&
          "kind" in message
        ) {
          seenKinds.push(String(message.kind));
        }
      });

      const waitForMessage = <T,>(
        predicate: (message: unknown) => message is T,
        timeoutMs = 8_000,
      ): Promise<T> => {
        const existing = messages.find(predicate);
        if (existing !== undefined) {
          return Promise.resolve(existing);
        }
        return new Promise<T>((resolve, reject) => {
          const timeout = setTimeout(() => {
            child.off("message", listener);
            reject(new Error(`Utility message timed out after ${seenKinds.join(",")}`));
          }, timeoutMs);
          const listener = (message: unknown): void => {
            if (!predicate(message)) {
              return;
            }
            clearTimeout(timeout);
            child.off("message", listener);
            resolve(message);
          };
          child.on("message", listener);
        });
      };
      const isMessage = (
        message: unknown,
        kind: string,
      ): message is Record<string, unknown> =>
        typeof message === "object" &&
        message !== null &&
        "kind" in message &&
        message.kind === kind;
      const request = async (
        id: string,
        operation: "execute" | "inspect",
        payload: unknown,
      ): Promise<Record<string, unknown>> => {
        child.postMessage({
          kind: "request",
          protocolVersion: options.protocolVersion,
          id,
          operation,
          payload,
        });
        const response = await waitForMessage(
          (message): message is Record<string, unknown> =>
            isMessage(message, "response") && message.id === id,
        );
        if (response.ok !== true) {
          throw new Error(`Utility request ${id} failed`);
        }
        return response;
      };

      try {
        await waitForMessage(
          (message): message is Record<string, unknown> =>
            isMessage(message, "ready"),
        );
        await request("create_pending_batch", "execute", {
          type: "project.create",
          commandId: "command_create_pending_batch",
          input: {
            packagePath: options.packagePath,
            title: "关闭协议验证",
            primaryAspectRatio: "9:16",
          },
        });
        const snapshot = await request("inspect_pending_batch", "inspect", {
          type: "project.snapshot",
        });
        const revision = (snapshot.value as { revision: string }).revision;
        await request("import_pending_batch", "execute", {
          type: "source.import",
          commandId: "command_import_pending_batch",
          input: {
            sourcePath: options.sourcePath,
            expectedProjectRevision: revision,
          },
        });
        const sources = await request("sources_pending_batch", "inspect", {
          type: "project.sources",
        });
        const source = (sources.value as {
          sources: Array<{ id: string; sha256: string }>;
        }).sources[0];
        if (source === undefined) {
          throw new Error("Imported source is unavailable");
        }

        child.postMessage({
          kind: "request",
          protocolVersion: options.protocolVersion,
          id: "run_pending_batch",
          operation: "execute",
          payload: {
            type: "production.run",
            commandId: "command_run_pending_batch",
            input: {
              target: { kind: "script_analysis", sourceId: source.id },
              expectedSourceSha256: source.sha256,
            },
          },
        });
        const pending = await waitForMessage(
          (message): message is Record<string, unknown> =>
            isMessage(message, "batch-agent-request") &&
            typeof message.id === "string",
        );
        const shutdownId = "shutdown_pending_batch";
        child.postMessage({
          kind: "shutdown",
          protocolVersion: options.protocolVersion,
          id: shutdownId,
        });
        await waitForMessage(
          (message): message is Record<string, unknown> =>
            isMessage(message, "batch-agent-cancel") &&
            message.id === pending.id,
        );
        await waitForMessage(
          (message): message is Record<string, unknown> =>
            isMessage(message, "shutdown-complete") &&
            message.id === shutdownId,
        );
        return { seenKinds, pendingId: pending.id };
      } finally {
        child.kill();
      }
    }, {
      packagePath,
      sourcePath,
      protocolVersion: productionUtilityProtocolVersion,
    });

    expect(result.seenKinds).toContain("batch-agent-request");
    expect(result.seenKinds).toContain("batch-agent-cancel");
    expect(result.seenKinds).toContain("shutdown-complete");
    expect(result.pendingId).toEqual(expect.any(String));
  } finally {
    await close();
    await rm(temporaryRoot, { recursive: true, force: true });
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

      const recoveryAlert = page
        .getByRole("alert")
        .filter({ has: page.getByRole("heading", { name: "无法恢复项目" }) });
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

async function installHangingAudioTool(
  path: string,
  name: "ffmpeg" | "ffprobe",
  processPath: string,
  descendantProcessPath: string
): Promise<void> {
  await writeFile(
    path,
    `#!${process.execPath}\n` +
      `const { spawn } = require("node:child_process");\n` +
      `const { writeFileSync } = require("node:fs");\n` +
      `writeFileSync(${JSON.stringify(processPath)}, String(process.pid));\n` +
      `process.stdout.write(${JSON.stringify(`${name} version hanging-fixture\\n`)});\n` +
      `spawn(process.execPath, ["-e", ${JSON.stringify(
        `require("node:fs").writeFileSync(${JSON.stringify(descendantProcessPath)}, String(process.pid)); setInterval(() => {}, 1000);`
      )}], { stdio: "ignore" });\n` +
      `setInterval(() => {}, 1000);\n`,
    { mode: 0o700 }
  );
}

function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
