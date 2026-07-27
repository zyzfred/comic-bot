import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";

import { createProductionEngine } from "../../src/engine/create-production-engine";

describe("portable Project lifecycle", () => {
  const temporaryRoots: string[] = [];

  afterEach(async () => {
    await Promise.all(
      temporaryRoots.splice(0).map((path) =>
        rm(path, { recursive: true, force: true })
      )
    );
  });

  test("a Project created through the Production Engine reopens with the same identity, ratio, and revision", async () => {
    const rootPath = await mkdtemp(join(tmpdir(), "static-comic-studio-"));
    temporaryRoots.push(rootPath);
    const packagePath = join(rootPath, "凡人静态漫.staticcomic");

    const firstProcess = createProductionEngine();
    const createReceipt = await firstProcess.execute({
      type: "project.create",
      commandId: "command_create_project",
      input: {
        packagePath,
        title: "凡人静态漫",
        primaryAspectRatio: "9:16"
      }
    });
    const created = await firstProcess.inspect({ type: "project.snapshot" });
    await firstProcess.execute({
      type: "project.close",
      commandId: "command_close_created_project"
    });

    const restartedProcess = createProductionEngine();
    const openReceipt = await restartedProcess.execute({
      type: "project.open",
      commandId: "command_open_project",
      input: { packagePath }
    });
    const reopened = await restartedProcess.inspect({ type: "project.snapshot" });

    expect(createReceipt.status).toBe("accepted");
    expect(openReceipt.status).toBe("accepted");
    expect(reopened).toEqual(created);
    expect(reopened.project).toMatchObject({
      title: "凡人静态漫",
      primaryAspectRatio: "9:16"
    });

    await restartedProcess.execute({
      type: "project.close",
      commandId: "command_close_reopened_project"
    });
  });

  test("creating at an existing Project path cannot replace its locked Primary Aspect Ratio", async () => {
    const rootPath = await mkdtemp(join(tmpdir(), "static-comic-studio-"));
    temporaryRoots.push(rootPath);
    const packagePath = join(rootPath, "不可改画幅.staticcomic");
    const engine = createProductionEngine();

    await engine.execute({
      type: "project.create",
      commandId: "command_create_vertical_project",
      input: {
        packagePath,
        title: "不可改画幅",
        primaryAspectRatio: "9:16"
      }
    });
    await engine.execute({
      type: "project.close",
      commandId: "command_close_vertical_project"
    });

    await expect(
      engine.execute({
        type: "project.create",
        commandId: "command_attempt_horizontal_replacement",
        input: {
          packagePath,
          title: "不可改画幅",
          primaryAspectRatio: "16:9"
        }
      })
    ).rejects.toMatchObject({ code: "project.already_exists" });

    await engine.execute({
      type: "project.open",
      commandId: "command_reopen_vertical_project",
      input: { packagePath }
    });
    const snapshot = await engine.inspect({ type: "project.snapshot" });
    expect(snapshot.project.primaryAspectRatio).toBe("9:16");
    await engine.execute({
      type: "project.close",
      commandId: "command_close_unchanged_project"
    });
  });

  test("opening a Project preserves a live writer lock and recovers it after the writer exits", async () => {
    const rootPath = await mkdtemp(join(tmpdir(), "static-comic-studio-"));
    temporaryRoots.push(rootPath);
    const packagePath = join(rootPath, "可恢复锁.staticcomic");
    const setupEngine = createProductionEngine();

    await setupEngine.execute({
      type: "project.create",
      commandId: "command_create_recoverable_lock_project",
      input: {
        packagePath,
        title: "可恢复锁",
        primaryAspectRatio: "16:9"
      }
    });
    await setupEngine.execute({
      type: "project.close",
      commandId: "command_close_recoverable_lock_project"
    });

    const lockPath = join(packagePath, "project.lock");
    const lockOwner = spawn(process.execPath, [
      "-e",
      [
        'const fs = require("node:fs");',
        'const lockPath = process.argv[1];',
        'const handle = fs.openSync(lockPath, "wx");',
        'fs.writeFileSync(handle, `${process.pid}\\n`);',
        'process.stdout.write("ready\\n");',
        'setInterval(() => {}, 1_000);'
      ].join("\n"),
      lockPath
    ]);
    const reopeningEngine = createProductionEngine();

    try {
      await once(lockOwner.stdout, "data");
      await expect(
        reopeningEngine.execute({
          type: "project.open",
          commandId: "command_open_while_writer_is_live",
          input: { packagePath }
        })
      ).rejects.toMatchObject({ code: "project.locked" });
    } finally {
      lockOwner.kill("SIGTERM");
      await once(lockOwner, "exit");
    }

    await expect(
      reopeningEngine.execute({
        type: "project.open",
        commandId: "command_open_after_writer_exit",
        input: { packagePath }
      })
    ).resolves.toMatchObject({ status: "accepted" });
    await reopeningEngine.execute({
      type: "project.close",
      commandId: "command_close_recovered_project"
    });
  });
});
