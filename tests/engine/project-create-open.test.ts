import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";

import { createProductionEngine } from "../../src/engine/create-production-engine";
import { ProductionProblem } from "../../src/engine/production-engine";
import type { NarrationAdapter } from "../../src/narration/narration-adapter";
import { ProjectStore } from "../../src/project-store/project-store";

describe("portable Project lifecycle", () => {
  const temporaryRoots: string[] = [];

  afterEach(async () => {
    await Promise.all(
      temporaryRoots
        .splice(0)
        .map((path) => rm(path, { recursive: true, force: true })),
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
        primaryAspectRatio: "9:16",
        stylePrefix: "水墨二次元仙侠世界",
      },
    });
    const created = await firstProcess.inspect({ type: "project.snapshot" });
    const createdRuntimeIdentity = await firstProcess.inspect({
      type: "project.runtime_identity",
    });
    const packageMetadata = await lstat(packagePath, { bigint: true });
    await firstProcess.execute({
      type: "project.close",
      commandId: "command_close_created_project",
    });
    const orphanDeliveryStage = join(
      packagePath,
      "delivery/.delivery-bundle-stage-00000000-0000-4000-8000-000000000013",
    );
    await mkdir(join(orphanDeliveryStage, "partial"), { recursive: true });
    await writeFile(join(orphanDeliveryStage, "partial/material.bin"), "partial");

    const restartedProcess = createProductionEngine();
    const openReceipt = await restartedProcess.execute({
      type: "project.open",
      commandId: "command_open_project",
      input: { packagePath },
    });
    const reopened = await restartedProcess.inspect({
      type: "project.snapshot",
    });
    const reopenedRuntimeIdentity = await restartedProcess.inspect({
      type: "project.runtime_identity",
    });

    expect(createReceipt.status).toBe("accepted");
    expect(openReceipt.status).toBe("accepted");
    expect(reopened).toEqual({
      ...created,
      eventCursor: reopened.eventCursor,
    });
    expect(reopened.eventCursor).toBeGreaterThan(created.eventCursor);
    expect(createdRuntimeIdentity).toEqual({
      schemaVersion: 2,
      projectId: created.project.id,
      packagePath: created.project.packagePath,
      device: packageMetadata.dev.toString(),
      inode: packageMetadata.ino.toString(),
    });
    expect(reopenedRuntimeIdentity).toEqual(createdRuntimeIdentity);
    await expect(lstat(orphanDeliveryStage)).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect(reopened.project).toMatchObject({
      title: "凡人静态漫",
      primaryAspectRatio: "9:16",
    });
    const projectDocument = JSON.parse(
      await readFile(join(packagePath, "project.json"), "utf8"),
    ) as { imageGeneration: Record<string, unknown> };
    expect(projectDocument.imageGeneration).not.toHaveProperty("stylePrefix");
    await expect(
      readFile(join(packagePath, "config/image-generation.json"), "utf8"),
    ).resolves.toContain('"stylePrefix": "水墨二次元仙侠世界"');

    await restartedProcess.execute({
      type: "project.close",
      commandId: "command_close_reopened_project",
    });
  });

  test("an expected Project ID mismatch is rejected before the recorded package opens", async () => {
    const rootPath = await mkdtemp(join(tmpdir(), "static-comic-catalog-id-"));
    temporaryRoots.push(rootPath);
    const packagePath = join(rootPath, "已替换.staticcomic");
    const creatingEngine = createProductionEngine();
    await creatingEngine.execute({
      type: "project.create",
      commandId: "command_create_catalog_project",
      input: {
        packagePath,
        title: "实际项目",
        primaryAspectRatio: "9:16",
      },
    });
    await creatingEngine.execute({
      type: "project.close",
      commandId: "command_close_catalog_project",
    });

    const openingEngine = createProductionEngine();
    await expect(
      openingEngine.execute({
        type: "project.open",
        commandId: "command_open_catalog_project",
        input: {
          packagePath,
          expectedProjectId: "project_expected_catalog_entry",
        },
      }),
    ).rejects.toMatchObject({ code: "project.catalog_entry_mismatch" });
    await expect(
      openingEngine.inspect({ type: "project.snapshot" }),
    ).rejects.toMatchObject({ code: "project.not_open" });
  });

  test("a new Project defaults to JiMeng 5.0 Lite at the fixed 2K quality", async () => {
    const rootPath = await mkdtemp(
      join(tmpdir(), "static-comic-jimeng-5-lite-"),
    );
    temporaryRoots.push(rootPath);
    const packagePath = join(rootPath, "即梦5-Lite.staticcomic");
    const creatingEngine = createProductionEngine();

    await creatingEngine.execute({
      type: "project.create",
      commandId: "command_create_jimeng_5_lite_project",
      input: {
        packagePath,
        title: "即梦 5.0 Lite",
        primaryAspectRatio: "16:9",
      },
    });
    await creatingEngine.execute({
      type: "project.close",
      commandId: "command_close_jimeng_5_lite_project",
    });

    const reopenedEngine = createProductionEngine();
    await reopenedEngine.execute({
      type: "project.open",
      commandId: "command_reopen_jimeng_5_lite_project",
      input: { packagePath },
    });
    const reopenedDocument = JSON.parse(
      await readFile(join(packagePath, "project.json"), "utf8"),
    ) as { imageGeneration: Record<string, unknown> };
    expect(reopenedDocument.imageGeneration).toMatchObject({
      model: "jimeng-5.0-lite",
      quality: "2k",
    });
    await reopenedEngine.execute({
      type: "project.close",
      commandId: "command_close_reopened_jimeng_5_lite_project",
    });
  });

  test("a future Project clears prior event replay without ending existing subscriptions", async () => {
    const rootPath = await mkdtemp(join(tmpdir(), "static-comic-event-isolation-"));
    temporaryRoots.push(rootPath);
    const priorPackagePath = join(rootPath, "先前项目.staticcomic");
    const futurePackagePath = join(rootPath, "未来项目.staticcomic");
    const nextPackagePath = join(rootPath, "后续项目.staticcomic");
    const engine = createProductionEngine();
    const existingEvents = engine.events({})[Symbol.asyncIterator]();

    await engine.execute({
      type: "project.create",
      commandId: "command_create_prior_event_project",
      input: {
        packagePath: priorPackagePath,
        title: "先前项目",
        primaryAspectRatio: "9:16",
      },
    });
    await engine.execute({
      type: "project.close",
      commandId: "command_close_prior_event_project",
    });
    await mkdir(futurePackagePath);
    await writeFile(
      join(futurePackagePath, "project.json"),
      `${JSON.stringify(
        {
          schemaVersion: 3,
          id: "project_future_event_isolation",
          title: "未来项目",
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    await engine.execute({
      type: "project.open",
      commandId: "command_open_future_event_project",
      input: { packagePath: futurePackagePath },
    });

    const newEvents = engine.events({})[Symbol.asyncIterator]();
    const existingNext = existingEvents.next();
    const newNext = newEvents.next();
    await engine.execute({
      type: "project.close",
      commandId: "command_close_future_event_project",
    });
    await engine.execute({
      type: "project.create",
      commandId: "command_create_next_event_project",
      input: {
        packagePath: nextPackagePath,
        title: "后续项目",
        primaryAspectRatio: "16:9",
      },
    });
    const nextProject = await engine.inspect({ type: "project.snapshot" });

    await expect(Promise.all([existingNext, newNext])).resolves.toEqual([
      {
        done: false,
        value: expect.objectContaining({
          cursor: 1,
          projectId: nextProject.project.id,
          type: "project.created",
        }),
      },
      {
        done: false,
        value: expect.objectContaining({
          cursor: 1,
          projectId: nextProject.project.id,
          type: "project.created",
        }),
      },
    ]);

    await existingEvents.return?.();
    await newEvents.return?.();
    await engine.execute({
      type: "project.close",
      commandId: "command_close_next_event_project",
    });
  });

  test("a narration resume failure rolls back the newly opened Project and permits retry", async () => {
    const rootPath = await mkdtemp(join(tmpdir(), "static-comic-open-rollback-"));
    temporaryRoots.push(rootPath);
    const packagePath = join(rootPath, "打开回滚.staticcomic");
    const creatingEngine = createProductionEngine();
    await creatingEngine.execute({
      type: "project.create",
      commandId: "command_create_open_rollback",
      input: {
        packagePath,
        title: "打开回滚",
        primaryAspectRatio: "9:16",
      },
    });
    await creatingEngine.execute({
      type: "project.close",
      commandId: "command_close_open_rollback_fixture",
    });
    const projectStore = new ResumeFailOnceProjectStore();
    const engine = createProductionEngine({
      projectStore,
      narrationAdapter: {} as NarrationAdapter,
    });

    await expect(
      engine.execute({
        type: "project.open",
        commandId: "command_open_resume_fails",
        input: { packagePath },
      }),
    ).rejects.toMatchObject({ code: "narration.resume_fixture" });
    await expect(
      engine.execute({
        type: "project.open",
        commandId: "command_open_after_resume_failure",
        input: { packagePath },
      }),
    ).resolves.toMatchObject({ status: "accepted" });
    await engine.execute({
      type: "project.close",
      commandId: "command_close_after_resume_retry",
    });
  });

  test("a coordinator stop failure still releases the Project lock for another engine", async () => {
    const rootPath = await mkdtemp(join(tmpdir(), "static-comic-close-finally-"));
    temporaryRoots.push(rootPath);
    const packagePath = join(rootPath, "关闭释放.staticcomic");
    const engine = createProductionEngine();
    await engine.execute({
      type: "project.create",
      commandId: "command_create_close_finally",
      input: {
        packagePath,
        title: "关闭释放",
        primaryAspectRatio: "9:16",
      },
    });
    const internal = engine as unknown as {
      narrationCoordinator: { stop(): Promise<void> };
    };
    internal.narrationCoordinator.stop = vi.fn().mockRejectedValue(
      new ProductionProblem(
        "narration.stop_fixture",
        "Fixture coordinator stop failure.",
      ),
    );

    await expect(
      engine.execute({
        type: "project.close",
        commandId: "command_close_with_stop_failure",
      }),
    ).rejects.toMatchObject({ code: "narration.stop_fixture" });

    const nextEngine = createProductionEngine();
    await expect(
      nextEngine.execute({
        type: "project.open",
        commandId: "command_open_after_stop_failure",
        input: { packagePath },
      }),
    ).resolves.toMatchObject({ status: "accepted" });
    await nextEngine.execute({
      type: "project.close",
      commandId: "command_close_next_engine",
    });
  });

  test("a created Project references portable Agent Profile identifiers", async () => {
    const rootPath = await mkdtemp(join(tmpdir(), "static-comic-studio-"));
    temporaryRoots.push(rootPath);
    const packagePath = join(rootPath, "Agent 配置契约.staticcomic");
    const engine = createProductionEngine();

    await engine.execute({
      type: "project.create",
      commandId: "command_create_agent_profile_contract_project",
      input: {
        packagePath,
        title: "Agent 配置契约",
        primaryAspectRatio: "9:16",
      },
    });
    await engine.execute({
      type: "project.close",
      commandId: "command_close_agent_profile_contract_project",
    });

    const manifest = JSON.parse(
      await readFile(join(packagePath, "project.json"), "utf8"),
    ) as { agentProfileRefs: Record<string, string> };

    expect(manifest.agentProfileRefs).toEqual({
      scriptEditor: "agent_profile_script_editor",
      characterDesigner: "agent_profile_character_designer",
      storyboardDirector: "agent_profile_storyboard_director",
      promptWriter: "agent_profile_prompt_writer",
      timelineReviewer: "agent_profile_timeline_reviewer",
    });
  });

  test("opening a legacy Project creates its missing production DAG state", async () => {
    const rootPath = await mkdtemp(join(tmpdir(), "static-comic-studio-"));
    temporaryRoots.push(rootPath);
    const packagePath = join(rootPath, "旧项目 DAG.staticcomic");
    const engine = createProductionEngine();

    await engine.execute({
      type: "project.create",
      commandId: "command_create_legacy_dag_project",
      input: {
        packagePath,
        title: "旧项目 DAG",
        primaryAspectRatio: "9:16",
      },
    });
    const created = await engine.inspect({ type: "project.snapshot" });
    await engine.execute({
      type: "project.close",
      commandId: "command_close_legacy_dag_project",
    });
    await unlink(join(packagePath, "dag/state.json"));

    await engine.execute({
      type: "project.open",
      commandId: "command_open_legacy_dag_project",
      input: { packagePath },
    });
    await expect(
      readFile(join(packagePath, "dag/state.json"), "utf8").then(
        (serialized) => JSON.parse(serialized) as unknown,
      ),
    ).resolves.toMatchObject({
      projectId: created.project.id,
      graphVersion: "static-comic-production-v1",
      nodes: [],
    });
    await expect(
      engine.inspect({ type: "project.sources" }),
    ).resolves.toMatchObject({
      stageStates: {
        "stage.script": "notStarted",
        "stage.voice": "notStarted",
      },
    });
    await engine.execute({
      type: "project.close",
      commandId: "command_close_repaired_legacy_dag_project",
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
        primaryAspectRatio: "9:16",
      },
    });
    await engine.execute({
      type: "project.close",
      commandId: "command_close_vertical_project",
    });

    await expect(
      engine.execute({
        type: "project.create",
        commandId: "command_attempt_horizontal_replacement",
        input: {
          packagePath,
          title: "不可改画幅",
          primaryAspectRatio: "16:9",
        },
      }),
    ).rejects.toMatchObject({ code: "project.already_exists" });

    await engine.execute({
      type: "project.open",
      commandId: "command_reopen_vertical_project",
      input: { packagePath },
    });
    const snapshot = await engine.inspect({ type: "project.snapshot" });
    if (snapshot.access !== undefined) {
      throw new Error("Expected a writable Project snapshot.");
    }
    expect(snapshot.project.primaryAspectRatio).toBe("9:16");
    await engine.execute({
      type: "project.close",
      commandId: "command_close_unchanged_project",
    });
  });

  test("opening a malformed Project document reports invalid content before missing layout", async () => {
    const rootPath = await mkdtemp(join(tmpdir(), "static-comic-invalid-"));
    temporaryRoots.push(rootPath);
    const packagePath = join(rootPath, "损坏项目.staticcomic");
    await mkdir(packagePath);
    await writeFile(join(packagePath, "project.json"), "{}\n", "utf8");

    const engine = createProductionEngine();
    await expect(
      engine.execute({
        type: "project.open",
        commandId: "command_open_malformed_project_document",
        input: { packagePath },
      }),
    ).rejects.toMatchObject({ code: "project.document_invalid" });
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
        primaryAspectRatio: "16:9",
      },
    });
    await setupEngine.execute({
      type: "project.close",
      commandId: "command_close_recoverable_lock_project",
    });

    const lockPath = join(packagePath, "project.lock");
    const lockOwner = spawn(process.execPath, [
      "-e",
      [
        'const fs = require("node:fs");',
        "const lockPath = process.argv[1];",
        'const handle = fs.openSync(lockPath, "wx");',
        "fs.writeFileSync(handle, `${process.pid}\\n`);",
        'process.stdout.write("ready\\n");',
        "setInterval(() => {}, 1_000);",
      ].join("\n"),
      lockPath,
    ]);
    const reopeningEngine = createProductionEngine();

    try {
      await once(lockOwner.stdout, "data");
      await expect(
        reopeningEngine.execute({
          type: "project.open",
          commandId: "command_open_while_writer_is_live",
          input: { packagePath },
        }),
      ).rejects.toMatchObject({ code: "project.locked" });
    } finally {
      lockOwner.kill("SIGTERM");
      await once(lockOwner, "exit");
    }

    await expect(
      reopeningEngine.execute({
        type: "project.open",
        commandId: "command_open_after_writer_exit",
        input: { packagePath },
      }),
    ).resolves.toMatchObject({ status: "accepted" });
    await reopeningEngine.execute({
      type: "project.close",
      commandId: "command_close_recovered_project",
    });
  });

  test("opening through a parent symlink keeps later writes bound to the original Project", async () => {
    const rootPath = await mkdtemp(
      join(tmpdir(), "static-comic-root-binding-"),
    );
    temporaryRoots.push(rootPath);
    const firstParentPath = join(rootPath, "first-parent");
    const secondParentPath = join(rootPath, "second-parent");
    const linkedParentPath = join(rootPath, "selected-parent");
    const packageName = "固定根目录.staticcomic";
    const firstPackagePath = join(firstParentPath, packageName);
    const secondPackagePath = join(secondParentPath, packageName);
    await Promise.all([mkdir(firstParentPath), mkdir(secondParentPath)]);

    const setupEngine = createProductionEngine();
    await setupEngine.execute({
      type: "project.create",
      commandId: "command_create_first_root_binding_project",
      input: {
        packagePath: firstPackagePath,
        title: "原项目",
        primaryAspectRatio: "9:16",
      },
    });
    await setupEngine.execute({
      type: "project.close",
      commandId: "command_close_first_root_binding_project",
    });
    await setupEngine.execute({
      type: "project.create",
      commandId: "command_create_second_root_binding_project",
      input: {
        packagePath: secondPackagePath,
        title: "另一项目",
        primaryAspectRatio: "9:16",
      },
    });
    await setupEngine.execute({
      type: "project.close",
      commandId: "command_close_second_root_binding_project",
    });

    await symlink(firstParentPath, linkedParentPath, "dir");
    const engine = createProductionEngine();
    await engine.execute({
      type: "project.open",
      commandId: "command_open_project_through_parent_symlink",
      input: { packagePath: join(linkedParentPath, packageName) },
    });
    const openedSources = await engine.inspect({ type: "project.sources" });

    await unlink(linkedParentPath);
    await symlink(secondParentPath, linkedParentPath, "dir");
    const sourcePath = join(rootPath, "source.txt");
    await writeFile(sourcePath, "换指后仍应写入原项目。\n", "utf8");
    await engine.execute({
      type: "source.import",
      commandId: "command_import_after_parent_symlink_swap",
      input: {
        sourcePath,
        expectedProjectRevision: openedSources.revision,
      },
    });
    await engine.execute({
      type: "project.close",
      commandId: "command_close_project_after_parent_symlink_swap",
    });

    const verificationEngine = createProductionEngine();
    await verificationEngine.execute({
      type: "project.open",
      commandId: "command_reopen_original_root_binding_project",
      input: { packagePath: firstPackagePath },
    });
    await expect(
      verificationEngine.inspect({ type: "project.sources" }),
    ).resolves.toMatchObject({ sources: [{ originalFilename: "source.txt" }] });
    await verificationEngine.execute({
      type: "project.close",
      commandId: "command_close_verified_original_project",
    });

    await verificationEngine.execute({
      type: "project.open",
      commandId: "command_reopen_untouched_other_project",
      input: { packagePath: secondPackagePath },
    });
    const otherSnapshot = await verificationEngine.inspect({
      type: "project.snapshot",
    });
    if (otherSnapshot.access !== undefined) {
      throw new Error("Expected a writable Project snapshot.");
    }
    const otherSources = await verificationEngine.inspect({
      type: "project.sources",
    });
    expect(otherSnapshot.project.title).toBe("另一项目");
    expect(otherSources.sources).toEqual([]);
    await verificationEngine.execute({
      type: "project.close",
      commandId: "command_close_verified_other_project",
    });
  });

  test("replacing the canonical Project root makes later writes fail closed", async () => {
    const rootPath = await mkdtemp(
      join(tmpdir(), "static-comic-root-identity-"),
    );
    temporaryRoots.push(rootPath);
    const packageName = "根身份.staticcomic";
    const packagePath = join(rootPath, packageName);
    const replacementParentPath = join(rootPath, "replacement-parent");
    const replacementPackagePath = join(replacementParentPath, packageName);
    const detachedOriginalPath = join(
      rootPath,
      "detached-original.staticcomic",
    );
    await mkdir(replacementParentPath);

    const setupEngine = createProductionEngine();
    await setupEngine.execute({
      type: "project.create",
      commandId: "command_create_root_identity_project",
      input: {
        packagePath,
        title: "原项目",
        primaryAspectRatio: "9:16",
      },
    });
    await setupEngine.execute({
      type: "project.close",
      commandId: "command_close_root_identity_project",
    });
    await setupEngine.execute({
      type: "project.create",
      commandId: "command_create_root_identity_replacement",
      input: {
        packagePath: replacementPackagePath,
        title: "替换项目",
        primaryAspectRatio: "9:16",
      },
    });
    await setupEngine.execute({
      type: "project.close",
      commandId: "command_close_root_identity_replacement",
    });

    const engine = createProductionEngine();
    await engine.execute({
      type: "project.open",
      commandId: "command_open_root_identity_project",
      input: { packagePath },
    });
    const openedSources = await engine.inspect({ type: "project.sources" });
    await rename(packagePath, detachedOriginalPath);
    await rename(replacementPackagePath, packagePath);
    const sourcePath = join(rootPath, "source.txt");
    await writeFile(sourcePath, "不应跨越 Project 根身份写入。\n", "utf8");

    await expect(
      engine.execute({
        type: "source.import",
        commandId: "command_reject_import_after_root_replacement",
        input: {
          sourcePath,
          expectedProjectRevision: openedSources.revision,
        },
      }),
    ).rejects.toMatchObject({ code: "project.root_changed" });
    await engine.execute({
      type: "project.close",
      commandId: "command_close_replaced_root_project",
    });

    const verificationEngine = createProductionEngine();
    await verificationEngine.execute({
      type: "project.open",
      commandId: "command_open_untouched_root_replacement",
      input: { packagePath },
    });
    const replacementSnapshot = await verificationEngine.inspect({
      type: "project.snapshot",
    });
    const replacementSources = await verificationEngine.inspect({
      type: "project.sources",
    });
    expect(replacementSnapshot.project.title).toBe("替换项目");
    expect(replacementSources.sources).toEqual([]);
    await verificationEngine.execute({
      type: "project.close",
      commandId: "command_close_verified_root_replacement",
    });
  });

  test("recovery identity rejects a replacement before Project migrations can write", async () => {
    const rootPath = await mkdtemp(
      join(tmpdir(), "static-comic-recovery-bind-"),
    );
    temporaryRoots.push(rootPath);
    const packageName = "恢复绑定.staticcomic";
    const packagePath = join(rootPath, packageName);
    const replacementPath = join(rootPath, `replacement-${packageName}`);
    const detachedPath = join(rootPath, `detached-${packageName}`);
    const setupEngine = createProductionEngine();
    await setupEngine.execute({
      type: "project.create",
      commandId: "command_create_recovery_identity_original",
      input: {
        packagePath,
        title: "恢复原项目",
        primaryAspectRatio: "9:16",
      },
    });
    const expectedRuntimeIdentity = await setupEngine.inspect({
      type: "project.runtime_identity",
    });
    await setupEngine.execute({
      type: "project.close",
      commandId: "command_close_recovery_identity_original",
    });
    await setupEngine.execute({
      type: "project.create",
      commandId: "command_create_recovery_identity_replacement",
      input: {
        packagePath: replacementPath,
        title: "恢复替换项目",
        primaryAspectRatio: "9:16",
      },
    });
    await setupEngine.execute({
      type: "project.close",
      commandId: "command_close_recovery_identity_replacement",
    });

    const replacementSchemaPath = join(
      replacementPath,
      "agents/schemas/script-analysis.schema.json",
    );
    const legacySchema = await readFile(
      join(
        process.cwd(),
        "tests/fixtures/ticket-02-script-analysis.schema.json",
      ),
      "utf8",
    );
    await writeFile(replacementSchemaPath, legacySchema, "utf8");
    await rename(packagePath, detachedPath);
    await rename(replacementPath, packagePath);
    const schemasPath = join(packagePath, "agents/schemas");
    const schemaEntriesBefore = await readdir(schemasPath);

    const recoveryEngine = createProductionEngine();
    await expect(
      recoveryEngine.execute({
        type: "project.open",
        commandId: "command_reject_replaced_recovery_project",
        input: { packagePath, expectedRuntimeIdentity },
      }),
    ).rejects.toMatchObject({ code: "project.root_changed" });
    await expect(
      readFile(join(schemasPath, "script-analysis.schema.json"), "utf8"),
    ).resolves.toBe(legacySchema);
    await expect(readdir(schemasPath)).resolves.toEqual(schemaEntriesBefore);
  });

  test("closing a Project does not remove a replacement writer lock", async () => {
    const rootPath = await mkdtemp(
      join(tmpdir(), "static-comic-lock-identity-"),
    );
    temporaryRoots.push(rootPath);
    const packagePath = join(rootPath, "锁身份.staticcomic");
    const engine = createProductionEngine();
    await engine.execute({
      type: "project.create",
      commandId: "command_create_lock_identity_project",
      input: {
        packagePath,
        title: "锁身份",
        primaryAspectRatio: "9:16",
      },
    });

    const lockPath = join(packagePath, "project.lock");
    await unlink(lockPath);
    await writeFile(lockPath, `${process.pid}\n`, "utf8");
    await engine.execute({
      type: "project.close",
      commandId: "command_close_after_lock_replacement",
    });

    const reopeningEngine = createProductionEngine();
    await expect(
      reopeningEngine.execute({
        type: "project.open",
        commandId: "command_reject_open_with_replacement_lock",
        input: { packagePath },
      }),
    ).rejects.toMatchObject({ code: "project.locked" });
  });
});

class ResumeFailOnceProjectStore extends ProjectStore {
  private shouldFailResume = true;

  override async inspectResumableNarrationTasks() {
    if (this.shouldFailResume) {
      this.shouldFailResume = false;
      throw new ProductionProblem(
        "narration.resume_fixture",
        "Fixture narration recovery failure.",
      );
    }
    return super.inspectResumableNarrationTasks();
  }
}
