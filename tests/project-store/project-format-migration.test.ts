import { createHash } from "node:crypto";
import {
  link,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

import { afterEach, expect, test } from "vitest";

import { createProductionEngine } from "../../src/engine/create-production-engine";
import { ProjectStore } from "../../src/project-store/project-store";

const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryRoots
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

test("a new Project freezes project.json at v2 without changing the production DAG version", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-format-v2-"));
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "格式冻结.staticcomic");
  const store = new ProjectStore();

  await store.create({
    packagePath,
    title: "格式冻结",
    primaryAspectRatio: "9:16",
  });
  await store.close();

  const project = JSON.parse(
    await readFile(join(packagePath, "project.json"), "utf8"),
  ) as { schemaVersion: number };
  const dag = JSON.parse(
    await readFile(join(packagePath, "dag/state.json"), "utf8"),
  ) as { schemaVersion: number; graphVersion: string };

  expect(project.schemaVersion).toBe(2);
  expect(dag).toMatchObject({
    schemaVersion: 1,
    graphVersion: "static-comic-production-v1",
  });
});

test("opening a final-shape v1 Project preserves an exact backup and migrates it to v2 exactly once", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-format-v1-"));
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "兼容迁移.staticcomic");
  const projectPath = join(packagePath, "project.json");
  const setupStore = new ProjectStore();
  await setupStore.create({
    packagePath,
    title: "兼容迁移",
    primaryAspectRatio: "16:9",
  });
  await setupStore.close();

  const v2 = JSON.parse(await readFile(projectPath, "utf8")) as Record<
    string,
    unknown
  >;
  const v1Bytes = `${JSON.stringify({ ...v2, schemaVersion: 1 }, null, 2)}\n`;
  await writeFile(projectPath, v1Bytes, "utf8");
  const legacyIdentity = await lstat(projectPath, { bigint: true });

  const firstOpen = new ProjectStore();
  const migrated = await firstOpen.open(packagePath);
  expect(migrated.manifest.schemaVersion).toBe(2);
  await firstOpen.close();

  const migratedBytes = await readFile(projectPath, "utf8");
  expect(JSON.parse(migratedBytes)).toMatchObject({
    schemaVersion: 2,
    id: v2.id,
  });
  const backupNames = (await readdir(packagePath)).filter((name) =>
    name.startsWith("project.json.backup-v1-"),
  );
  expect(backupNames).toHaveLength(1);
  await expect(
    readFile(join(packagePath, backupNames[0]!), "utf8"),
  ).resolves.toBe(v1Bytes);
  const backupIdentity = await lstat(join(packagePath, backupNames[0]!), {
    bigint: true,
  });
  expect({ device: backupIdentity.dev, inode: backupIdentity.ino }).not.toEqual({
    device: legacyIdentity.dev,
    inode: legacyIdentity.ino,
  });
  const evidenceNames = await migrationStageNames(packagePath);
  expectMigrationEvidenceNames(evidenceNames);
  expect(evidenceNames).toHaveLength(3);
  const authorityEvidenceNames = evidenceNames.filter(
    (name) => !name.includes("-committed-"),
  );
  expect(authorityEvidenceNames).toHaveLength(2);
  expect(
    (
      await Promise.all(
        authorityEvidenceNames.map(async (name) =>
          JSON.parse(await readFile(join(packagePath, name), "utf8")),
        ),
      )
    )
      .map((value: { schemaVersion: number }) => value.schemaVersion)
      .sort(),
  ).toEqual([1, 1]);

  const sourcePath = join(rootPath, "post-migration-source.txt");
  await writeFile(sourcePath, "迁移后仍可正常编辑。", "utf8");
  const secondOpen = new ProjectStore();
  const editable = await secondOpen.open(packagePath);
  await secondOpen.importSourceScript({
    sourcePath,
    expectedProjectRevision: editable.revision,
  });
  await secondOpen.close();
  const editedBytes = await readFile(projectPath, "utf8");
  expect(editedBytes).not.toBe(migratedBytes);
  expect(JSON.parse(editedBytes)).toMatchObject({
    schemaVersion: 2,
    sources: [expect.objectContaining({ originalFilename: "post-migration-source.txt" })],
  });
  const thirdOpen = new ProjectStore();
  await thirdOpen.open(packagePath);
  await thirdOpen.close();
  expect(await readFile(projectPath, "utf8")).toBe(editedBytes);
  expect(
    (await readdir(packagePath)).filter((name) =>
      name.startsWith("project.json.backup-v1-"),
    ),
  ).toEqual(backupNames);
  expect(await migrationStageNames(packagePath)).toEqual(evidenceNames);
});

test("a current v2 Project with uncommitted or tampered migration evidence cannot enter a writer session", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-marker-gate-"));
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "提交证明.staticcomic");
  const projectPath = join(packagePath, "project.json");
  const setupStore = new ProjectStore();
  await setupStore.create({
    packagePath,
    title: "提交证明",
    primaryAspectRatio: "16:9",
  });
  await setupStore.close();
  const current = JSON.parse(await readFile(projectPath, "utf8")) as Record<
    string,
    unknown
  >;
  await writeFile(
    projectPath,
    `${JSON.stringify({ ...current, schemaVersion: 1 }, null, 2)}\n`,
    "utf8",
  );
  const migrationStore = new ProjectStore();
  await migrationStore.open(packagePath);
  await migrationStore.close();
  const committedName = (await migrationStageNames(packagePath)).find((name) =>
    name.includes("-committed-"),
  );
  expect(committedName).toBeDefined();
  await writeFile(
    join(packagePath, committedName!),
    "tampered migration commit marker\n",
    "utf8",
  );

  const store = new ProjectStore();
  await expect(store.openSession(packagePath)).rejects.toMatchObject({
    code: "project.recovery_required",
  });
  await expect(lstat(join(packagePath, "project.lock"))).rejects.toMatchObject({
    code: "ENOENT",
  });
});

test("a Ticket 01 Project maps its five historical Profile IDs only after the v2 backup is durable", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-ticket-01-v1-"));
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "最早项目.staticcomic");
  const projectPath = join(packagePath, "project.json");
  const setupStore = new ProjectStore();
  await setupStore.create({
    packagePath,
    title: "最早项目",
    primaryAspectRatio: "9:16",
  });
  await setupStore.close();

  const current = JSON.parse(await readFile(projectPath, "utf8")) as Record<
    string,
    unknown
  >;
  const v1Bytes = `${JSON.stringify(
    {
      ...current,
      schemaVersion: 1,
      agentProfileRefs: {
        scriptEditor: "profile_script_editor",
        characterDesigner: "profile_character_designer",
        storyboardDirector: "profile_storyboard_director",
        promptWriter: "profile_prompt_writer",
        timelineReviewer: "profile_timeline_reviewer",
      },
    },
    null,
    2,
  )}\n`;
  await writeFile(projectPath, v1Bytes, "utf8");
  await rm(join(packagePath, "sources/narration"), {
    recursive: true,
    force: true,
  });
  await rm(join(packagePath, "agents/profiles.json"), { force: true });
  await rm(join(packagePath, "agents/schemas"), {
    recursive: true,
    force: true,
  });
  await rm(join(packagePath, "agents/skills"), {
    recursive: true,
    force: true,
  });
  await rm(join(packagePath, "agents/outputs"), {
    recursive: true,
    force: true,
  });

  const store = new ProjectStore();
  const opened = await store.open(packagePath);
  expect(opened.manifest).toMatchObject({
    schemaVersion: 2,
    agentProfileRefs: {
      scriptEditor: "agent_profile_script_editor",
      characterDesigner: "agent_profile_character_designer",
      storyboardDirector: "agent_profile_storyboard_director",
      promptWriter: "agent_profile_prompt_writer",
      timelineReviewer: "agent_profile_timeline_reviewer",
    },
  });
  await store.close();

  const backupName = (await readdir(packagePath)).find((name) =>
    name.startsWith("project.json.backup-v1-"),
  );
  expect(backupName).toBeDefined();
  await expect(readFile(join(packagePath, backupName!), "utf8")).resolves.toBe(
    v1Bytes,
  );
  await expect(readFile(join(packagePath, "agents/profiles.json"), "utf8"))
    .resolves.toContain("agent_profile_script_editor");
});

test("a future Project opens as a zero-write compatibility session without taking a writer lock", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-future-v3-"));
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "未来项目.staticcomic");
  const projectPath = join(packagePath, "project.json");
  const setupStore = new ProjectStore();
  await setupStore.create({
    packagePath,
    title: "未来项目",
    primaryAspectRatio: "9:16",
  });
  await setupStore.close();
  const current = JSON.parse(await readFile(projectPath, "utf8")) as Record<
    string,
    unknown
  >;
  const futureBytes = `${JSON.stringify(
    {
      ...current,
      schemaVersion: 3,
      futureAuthority: { kind: "unknown-to-v2" },
    },
    null,
    2,
  )}\n`;
  await writeFile(projectPath, futureBytes, "utf8");
  const orphanStage = join(
    packagePath,
    "delivery/.delivery-bundle-stage-00000000-0000-4000-8000-000000000013",
  );
  await mkdir(join(orphanStage, "partial"), { recursive: true });
  await writeFile(join(orphanStage, "partial/evidence.txt"), "保留", "utf8");
  await rm(join(packagePath, "dag/state.json"));
  await rm(join(packagePath, "agents/profiles.json"));
  const treeBefore = await snapshotTree(packagePath);

  const store = new ProjectStore();
  const session = await (
    store as unknown as {
      openSession(path: string): Promise<{
        access: {
          mode: string;
          schemaVersion: number;
          supportedSchemaVersion: number;
        };
        header: { id: string; title: string };
      }>;
    }
  ).openSession(packagePath);

  expect(session).toMatchObject({
    access: {
      mode: "read_only_compatibility",
      schemaVersion: 3,
      supportedSchemaVersion: 2,
    },
    header: { id: current.id, title: "未来项目" },
  });
  await expect(lstat(join(packagePath, "project.lock"))).rejects.toMatchObject({
    code: "ENOENT",
  });
  await expect(
    readFile(join(orphanStage, "partial/evidence.txt"), "utf8"),
  ).resolves.toBe("保留");
  await expect(readFile(join(packagePath, "dag/state.json"))).rejects.toMatchObject({
    code: "ENOENT",
  });
  await expect(
    readFile(join(packagePath, "agents/profiles.json")),
  ).rejects.toMatchObject({ code: "ENOENT" });
  await expect(readFile(projectPath, "utf8")).resolves.toBe(futureBytes);
  expect(() => store.inspect()).toThrowError(
    expect.objectContaining({ code: "project.read_only" }),
  );
  await store.close();
  expect(await snapshotTree(packagePath)).toEqual(treeBefore);
});

test("the Production Engine exposes only snapshot, identity, and close for a future Project", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-future-engine-"));
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "未来引擎.staticcomic");
  const projectPath = join(packagePath, "project.json");
  const setupStore = new ProjectStore();
  await setupStore.create({
    packagePath,
    title: "未来引擎",
    primaryAspectRatio: "16:9",
  });
  await setupStore.close();
  const current = JSON.parse(await readFile(projectPath, "utf8")) as Record<
    string,
    unknown
  >;
  await writeFile(
    projectPath,
    `${JSON.stringify({ ...current, schemaVersion: 4, future: true }, null, 2)}\n`,
    "utf8",
  );
  const logsBefore = await readdir(join(packagePath, "logs"));
  const canonicalPackagePath = await realpath(packagePath);
  const sourcePath = join(rootPath, "source.txt");
  await writeFile(sourcePath, "不应导入。", "utf8");

  const engine = createProductionEngine();
  await expect(
    engine.execute({
      type: "project.open",
      commandId: "command_open_future_project",
      input: { packagePath },
    }),
  ).resolves.toMatchObject({ status: "accepted" });
  const snapshot = await engine.inspect({ type: "project.snapshot" });
  expect(snapshot).toMatchObject({
    revision: expect.stringMatching(/^[a-f0-9]{64}$/u),
    access: {
      mode: "read_only_compatibility",
      schemaVersion: 4,
      supportedSchemaVersion: 2,
      reason: "newer_project_version",
    },
    project: {
      id: current.id,
      title: "未来引擎",
      packagePath: canonicalPackagePath,
    },
  });
  await expect(
    engine.execute({
      type: "source.import",
      commandId: "command_reject_future_mutation",
      input: {
        sourcePath,
        expectedProjectRevision: snapshot.revision,
      },
    }),
  ).rejects.toMatchObject({ code: "project.read_only" });
  await expect(
    engine.inspect({ type: "project.runtime_identity" }),
  ).resolves.toMatchObject({
    projectId: current.id,
    packagePath: canonicalPackagePath,
  });
  await expect(
    engine.inspect({ type: "project.sources" }),
  ).rejects.toMatchObject({ code: "project.read_only" });
  await engine.execute({
    type: "project.close",
    commandId: "command_close_future_project",
  });
  expect(await readdir(join(packagePath, "logs"))).toEqual(logsBefore);
  await expect(lstat(join(packagePath, "project.lock"))).rejects.toMatchObject({
    code: "ENOENT",
  });
});

test("a future Project rejects an ID beyond the canonical 160-character boundary before locking", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-future-id-"));
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "未来标识.staticcomic");
  const projectPath = join(packagePath, "project.json");
  const setupStore = new ProjectStore();
  await setupStore.create({
    packagePath,
    title: "未来标识",
    primaryAspectRatio: "16:9",
  });
  await setupStore.close();
  const current = JSON.parse(await readFile(projectPath, "utf8")) as Record<
    string,
    unknown
  >;
  await writeFile(
    projectPath,
    `${JSON.stringify(
      {
        ...current,
        schemaVersion: 3,
        id: `project_${"a".repeat(153)}`,
      },
      null,
      2,
    )}\n`,
    "utf8",
  );

  const store = new ProjectStore();
  await expect(store.openSession(packagePath)).rejects.toMatchObject({
    code: "project.document_invalid",
  });
  await expect(lstat(join(packagePath, "project.lock"))).rejects.toMatchObject({
    code: "ENOENT",
  });
});

test("a recovered future session rejects a same-root replacement with Project v2 before locking", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-future-swap-"));
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "格式替换.staticcomic");
  const projectPath = join(packagePath, "project.json");
  const setupStore = new ProjectStore();
  await setupStore.create({
    packagePath,
    title: "格式替换",
    primaryAspectRatio: "9:16",
  });
  await setupStore.close();
  const v2Bytes = await readFile(projectPath, "utf8");
  const current = JSON.parse(v2Bytes) as Record<string, unknown>;
  await writeFile(
    projectPath,
    `${JSON.stringify({ ...current, schemaVersion: 3 }, null, 2)}\n`,
    "utf8",
  );

  const futureStore = new ProjectStore();
  await futureStore.openSession(packagePath);
  const expectedIdentity = await futureStore.inspectRuntimeIdentity();
  expect(expectedIdentity.schemaVersion).toBe(3);
  await futureStore.close();
  await writeFile(projectPath, v2Bytes, "utf8");

  const recoveringStore = new ProjectStore();
  await expect(
    recoveringStore.openSession(packagePath, expectedIdentity),
  ).rejects.toMatchObject({ code: "project.root_changed" });
  await expect(lstat(join(packagePath, "project.lock"))).rejects.toMatchObject({
    code: "ENOENT",
  });
  await expect(readFile(projectPath, "utf8")).resolves.toBe(v2Bytes);
});

test("a 129-source v1 Project migrates while new imports stay capped at 128", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-writer-cap-"));
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "导入上限.staticcomic");
  const projectPath = join(packagePath, "project.json");
  const setupStore = new ProjectStore();
  await setupStore.create({
    packagePath,
    title: "导入上限",
    primaryAspectRatio: "9:16",
  });
  await setupStore.close();
  const project = JSON.parse(await readFile(projectPath, "utf8")) as Record<
    string,
    unknown
  >;
  const sources = Array.from({ length: 129 }, (_, index) => {
    const id = `source_writer_cap_${String(index + 1).padStart(3, "0")}`;
    const sha256 = index.toString(16).padStart(64, "0");
    return {
      id,
      relativePath: `sources/${id}.${sha256}.txt`,
      originalFilename: `${index + 1}.txt`,
      sha256,
      importedAt: "2026-07-27T00:00:00.000Z",
    };
  });
  await writeFile(
    projectPath,
    `${JSON.stringify({ ...project, schemaVersion: 1, sources }, null, 2)}\n`,
    "utf8",
  );

  const store = new ProjectStore();
  const opened = await store.open(packagePath);
  const sourcePath = join(rootPath, "source-130.txt");
  await writeFile(sourcePath, "不应再导入。", "utf8");
  await expect(
    store.importSourceScript({
      sourcePath,
      expectedProjectRevision: opened.revision,
    }),
  ).rejects.toMatchObject({ code: "source.resource_limit" });
  const persisted = JSON.parse(await readFile(projectPath, "utf8")) as {
    schemaVersion: number;
    sources: unknown[];
  };
  expect(persisted.schemaVersion).toBe(2);
  expect(persisted.sources).toHaveLength(129);
  await store.close();
});

test.each(["backup", "stage", "validation", "publish"] as const)(
  "a %s-phase migration failure preserves every existing authority byte",
  async (failedPhase) => {
    const fixture = await createFaultInjectionV1Project(failedPhase);
    const authorityBefore = await readProtectedAuthorityBytes(
      fixture.packagePath,
    );
    const store = new ProjectStore({
      beforeProjectFormatMigration(phase) {
        if (phase === failedPhase) {
          throw new Error(`injected ${phase} failure`);
        }
      },
    });

    await expect(store.open(fixture.packagePath)).rejects.toMatchObject({
      code:
        failedPhase === "validation" || failedPhase === "publish"
          ? "project.recovery_required"
          : "project.migration_failed",
    });

    expect(await readProtectedAuthorityBytes(fixture.packagePath)).toEqual(
      authorityBefore,
    );
    const evidenceNames = await migrationStageNames(fixture.packagePath);
    const expectsStageEvidence =
      failedPhase === "validation" || failedPhase === "publish";
    expect(evidenceNames).toHaveLength(expectsStageEvidence ? 1 : 0);
    expectMigrationEvidenceNames(evidenceNames);
    if (expectsStageEvidence) {
      const evidence = JSON.parse(
        await readFile(join(fixture.packagePath, evidenceNames[0]!), "utf8"),
      ) as { schemaVersion: number };
      expect(evidence.schemaVersion).toBe(2);
    }
    await expect(
      lstat(join(fixture.packagePath, "project.lock")),
    ).rejects.toMatchObject({ code: "ENOENT" });
  },
);

test("retained migration evidence blocks a v1 retry without allocating more files", async () => {
  const fixture = await createFaultInjectionV1Project("evidence-retry");
  const firstStore = new ProjectStore({
    beforeProjectFormatMigration(phase) {
      if (phase === "validation") {
        throw new Error("injected validation failure");
      }
    },
  });

  await expect(firstStore.open(fixture.packagePath)).rejects.toMatchObject({
    code: "project.recovery_required",
  });
  const namesBeforeRetry = (await readdir(fixture.packagePath)).sort();
  const evidenceBeforeRetry = await migrationStageNames(fixture.packagePath);
  expectMigrationEvidenceNames(evidenceBeforeRetry);
  expect(evidenceBeforeRetry).toHaveLength(1);

  const retryStore = new ProjectStore();
  await expect(retryStore.open(fixture.packagePath)).rejects.toMatchObject({
    code: "project.recovery_required",
  });

  expect((await readdir(fixture.packagePath)).sort()).toEqual(namesBeforeRetry);
  expect(await migrationStageNames(fixture.packagePath)).toEqual(
    evidenceBeforeRetry,
  );
  await expect(
    readFile(join(fixture.packagePath, "project.json"), "utf8"),
  ).resolves.toBe(fixture.v1Bytes);
});

test("a failure after atomic replacement rolls project.json back to its exact v1 bytes", async () => {
  const fixture = await createFaultInjectionV1Project("after-publish");
  const authorityBefore = await readProtectedAuthorityBytes(fixture.packagePath);
  const store = new ProjectStore({
    injectProjectFormatMigrationFailureAfterAtomicReplace() {
      return true;
    },
  });

  await expect(store.open(fixture.packagePath)).rejects.toMatchObject({
    code: "project.recovery_required",
  });

  expect(await readProtectedAuthorityBytes(fixture.packagePath)).toEqual(
    authorityBefore,
  );
  const evidenceNames = await migrationStageNames(fixture.packagePath);
  expectMigrationEvidenceNames(evidenceNames);
  expect(evidenceNames).toHaveLength(2);
  expect(
    (
      await Promise.all(
        evidenceNames.map(async (name) =>
          JSON.parse(
            await readFile(join(fixture.packagePath, name), "utf8"),
          ),
        ),
      )
    )
      .map((value: { schemaVersion: number }) => value.schemaVersion)
      .sort(),
  ).toEqual([1, 2]);
  const backupNames = (await readdir(fixture.packagePath)).filter((name) =>
    name.startsWith("project.json.backup-v1-"),
  );
  expect(backupNames).toHaveLength(1);
  await expect(
    readFile(join(fixture.packagePath, backupNames[0]!), "utf8"),
  ).resolves.toBe(fixture.v1Bytes);
});

test("an unprovable native rollback enters recovery-required instead of claiming an unchanged Project", async () => {
  const fixture = await createFaultInjectionV1Project("rollback-failure");
  const store = new ProjectStore({
    injectProjectFormatMigrationFailureAfterAtomicReplace() {
      return true;
    },
    injectProjectFormatMigrationRollbackFailure() {
      return true;
    },
  });

  await expect(store.open(fixture.packagePath)).rejects.toMatchObject({
    code: "project.recovery_required",
  });
  const active = JSON.parse(
    await readFile(join(fixture.packagePath, "project.json"), "utf8"),
  ) as { schemaVersion: number };
  expect(active.schemaVersion).toBe(2);
  const evidenceBeforeRetry = await migrationStageNames(fixture.packagePath);
  const retryStore = new ProjectStore();
  await expect(retryStore.openSession(fixture.packagePath)).rejects.toMatchObject({
    code: "project.recovery_required",
  });
  expect(await migrationStageNames(fixture.packagePath)).toEqual(
    evidenceBeforeRetry,
  );
});

test("an existing conflicting migration backup is never overwritten", async () => {
  const fixture = await createFaultInjectionV1Project("backup-conflict");
  const authorityBefore = await readProtectedAuthorityBytes(fixture.packagePath);
  const sourceHash = createHash("sha256")
    .update(fixture.v1Bytes)
    .digest("hex");
  const backupPath = join(
    fixture.packagePath,
    `project.json.backup-v1-${sourceHash}`,
  );
  await writeFile(backupPath, "conflicting backup", "utf8");
  const store = new ProjectStore();

  await expect(store.open(fixture.packagePath)).rejects.toMatchObject({
    code: "project.migration_backup_conflict",
  });

  expect(await readProtectedAuthorityBytes(fixture.packagePath)).toEqual(
    authorityBefore,
  );
  await expect(readFile(backupPath, "utf8")).resolves.toBe(
    "conflicting backup",
  );
  expect(await migrationStageNames(fixture.packagePath)).toEqual([]);
});

test("a publish hook cannot replace the validated stage inode", async () => {
  const fixture = await createFaultInjectionV1Project("stage-replacement");
  const authorityBefore = await readProtectedAuthorityBytes(fixture.packagePath);
  const migratedBytes = `${JSON.stringify(
    {
      ...(JSON.parse(fixture.v1Bytes) as Record<string, unknown>),
      schemaVersion: 2,
    },
    null,
    2,
  )}\n`;
  const store = new ProjectStore({
    async beforeProjectFormatMigration(phase) {
      if (phase !== "publish") {
        return;
      }
      const [stageName] = await migrationStageNames(fixture.packagePath);
      expect(stageName).toBeDefined();
      const stagePath = join(fixture.packagePath, stageName!);
      await unlink(stagePath);
      await writeFile(stagePath, migratedBytes, "utf8");
    },
  });

  await expect(store.open(fixture.packagePath)).rejects.toMatchObject({
    code: "project.recovery_required",
  });
  expect(await readProtectedAuthorityBytes(fixture.packagePath)).toEqual(
    authorityBefore,
  );
  expect(await migrationStageNames(fixture.packagePath)).toHaveLength(1);
});

test("a publish hook cannot replace the verified migration backup inode", async () => {
  const fixture = await createFaultInjectionV1Project("backup-replacement");
  const authorityBefore = await readProtectedAuthorityBytes(fixture.packagePath);
  const store = new ProjectStore({
    async beforeProjectFormatMigration(phase) {
      if (phase !== "publish") {
        return;
      }
      const backupName = (await readdir(fixture.packagePath)).find((name) =>
        name.startsWith("project.json.backup-v1-"),
      );
      expect(backupName).toBeDefined();
      const backupPath = join(fixture.packagePath, backupName!);
      await unlink(backupPath);
      await writeFile(backupPath, fixture.v1Bytes, "utf8");
    },
  });

  await expect(store.open(fixture.packagePath)).rejects.toMatchObject({
    code: "project.recovery_required",
  });
  expect(await readProtectedAuthorityBytes(fixture.packagePath)).toEqual(
    authorityBefore,
  );
  const evidenceNames = await migrationStageNames(fixture.packagePath);
  expectMigrationEvidenceNames(evidenceNames);
  expect(evidenceNames).toHaveLength(1);
  const evidence = JSON.parse(
    await readFile(join(fixture.packagePath, evidenceNames[0]!), "utf8"),
  ) as { schemaVersion: number };
  expect(evidence.schemaVersion).toBe(2);
});

test("a parent-directory swap during migration is rejected before writing into the replacement root", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-root-swap-"));
  temporaryRoots.push(rootPath);
  const projectsParent = join(rootPath, "projects");
  await mkdir(projectsParent);
  const packagePath = join(projectsParent, "根目录绑定.staticcomic");
  const projectPath = join(packagePath, "project.json");
  const setupStore = new ProjectStore();
  await setupStore.create({
    packagePath,
    title: "根目录绑定",
    primaryAspectRatio: "9:16",
  });
  await setupStore.close();
  const current = JSON.parse(await readFile(projectPath, "utf8")) as Record<
    string,
    unknown
  >;
  const v1Bytes = `${JSON.stringify({ ...current, schemaVersion: 1 }, null, 2)}\n`;
  await writeFile(projectPath, v1Bytes, "utf8");

  const attackerParent = join(rootPath, "attacker-projects");
  const attackerPackage = join(attackerParent, basename(packagePath));
  await mkdir(attackerPackage, { recursive: true });
  const attackerProjectPath = join(attackerPackage, "project.json");
  await writeFile(attackerProjectPath, v1Bytes, "utf8");
  const movedProjectsParent = join(rootPath, "projects-original");
  const store = new ProjectStore({
    async beforeProjectFormatMigration(phase) {
      if (phase !== "backup") {
        return;
      }
      await rename(projectsParent, movedProjectsParent);
      await symlink(attackerParent, projectsParent);
    },
  });

  await expect(store.open(packagePath)).rejects.toMatchObject({
    code: "project.root_changed",
  });
  expect(await readdir(attackerPackage)).toEqual(["project.json"]);
  await expect(readFile(attackerProjectPath, "utf8")).resolves.toBe(v1Bytes);
  const originalPackage = join(
    movedProjectsParent,
    basename(packagePath),
  );
  await expect(readFile(join(originalPackage, "project.json"), "utf8"))
    .resolves.toBe(v1Bytes);
  expect(
    (await readdir(originalPackage)).filter((name) =>
      name.startsWith("project.json.backup-v1-"),
    ),
  ).toEqual([]);
});

test.each(["malformed", "symlink", "hardlink"] as const)(
  "a %s project.json is rejected before a writer lock exists",
  async (variant) => {
    const rootPath = await mkdtemp(
      join(tmpdir(), `static-comic-format-${variant}-`),
    );
    temporaryRoots.push(rootPath);
    const packagePath = join(rootPath, "不可信项目.staticcomic");
    const projectPath = join(packagePath, "project.json");
    const setupStore = new ProjectStore();
    await setupStore.create({
      packagePath,
      title: "不可信项目",
      primaryAspectRatio: "9:16",
    });
    await setupStore.close();

    if (variant === "malformed") {
      await writeFile(projectPath, "{", "utf8");
    } else if (variant === "symlink") {
      const targetPath = join(rootPath, "project-target.json");
      await writeFile(targetPath, await readFile(projectPath));
      await unlink(projectPath);
      await symlink(targetPath, projectPath);
    } else {
      await link(projectPath, join(rootPath, "project-hardlink.json"));
    }

    const store = new ProjectStore();
    await expect(store.openSession(packagePath)).rejects.toMatchObject({
      code: "project.document_invalid",
    });
    await expect(lstat(join(packagePath, "project.lock"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  },
);

async function createFaultInjectionV1Project(
  suffix: string,
): Promise<{ packagePath: string; v1Bytes: string }> {
  const rootPath = await mkdtemp(
    join(tmpdir(), `static-comic-format-fault-${suffix}-`),
  );
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "迁移故障.staticcomic");
  const projectPath = join(packagePath, "project.json");
  const setupStore = new ProjectStore();
  await setupStore.create({
    packagePath,
    title: "迁移故障",
    primaryAspectRatio: "16:9",
  });
  await setupStore.close();
  const current = JSON.parse(await readFile(projectPath, "utf8")) as Record<
    string,
    unknown
  >;
  const v1Bytes = `${JSON.stringify({ ...current, schemaVersion: 1 }, null, 2)}\n`;
  await writeFile(projectPath, v1Bytes, "utf8");
  await mkdir(join(packagePath, "agents/runs"), { recursive: true });
  await mkdir(join(packagePath, "artifacts"), { recursive: true });
  await writeFile(
    join(packagePath, "agents/runs/migration-probe.json"),
    "agent run authority",
    "utf8",
  );
  await writeFile(
    join(packagePath, "artifacts/migration-probe.bin"),
    "artifact authority",
    "utf8",
  );
  return { packagePath, v1Bytes };
}

const protectedAuthorityPaths = [
  "project.json",
  "dag/state.json",
  "agents/profiles.json",
  "agents/runs/migration-probe.json",
  "artifacts/migration-probe.bin",
] as const;

async function readProtectedAuthorityBytes(
  packagePath: string,
): Promise<Record<string, string>> {
  return Object.fromEntries(
    await Promise.all(
      protectedAuthorityPaths.map(async (relativePath) => [
        relativePath,
        (await readFile(join(packagePath, relativePath))).toString("base64"),
      ]),
    ),
  );
}

async function migrationStageNames(packagePath: string): Promise<string[]> {
  return (await readdir(packagePath))
    .filter((name) => name.startsWith(".project.json.migration-v1-v2-"))
    .sort();
}

function expectMigrationEvidenceNames(names: readonly string[]): void {
  for (const name of names) {
    expect(name).toMatch(
      /^\.project\.json\.migration-v1-v2-(?:(?:rollback|committed)-)?[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
    );
  }
}

async function snapshotTree(packagePath: string): Promise<unknown[]> {
  const entries: unknown[] = [];
  async function visit(absolutePath: string, relativePath: string): Promise<void> {
    const metadata = await lstat(absolutePath, { bigint: true });
    const kind = metadata.isDirectory()
      ? "directory"
      : metadata.isFile()
        ? "file"
        : metadata.isSymbolicLink()
          ? "symlink"
          : "other";
    entries.push({
      relativePath,
      kind,
      device: metadata.dev.toString(),
      inode: metadata.ino.toString(),
      hardLinkCount: metadata.nlink.toString(),
      size: metadata.size.toString(),
      mode: metadata.mode.toString(),
      modifiedAtNanoseconds: metadata.mtimeNs.toString(),
      changedAtNanoseconds: metadata.ctimeNs.toString(),
      bytes:
        kind === "file"
          ? (await readFile(absolutePath)).toString("base64")
          : undefined,
    });
    if (kind !== "directory") {
      return;
    }
    const children = (await readdir(absolutePath)).sort();
    for (const child of children) {
      await visit(
        join(absolutePath, child),
        relativePath.length === 0 ? child : `${relativePath}/${child}`,
      );
    }
  }
  await visit(packagePath, "");
  return entries;
}
