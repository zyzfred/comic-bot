import {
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

import { afterEach, expect, test } from "vitest";

import { createProductionEngine } from "../../src/engine/create-production-engine";
import { DagStateStore } from "../../src/project-store/dag-state-store";
import { ProjectStore } from "../../src/project-store/project-store";

const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryRoots
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

test("one Engine command imports independent Source Scripts in picker order", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "batch-source-import-"));
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "批量导入.staticcomic");
  const firstSourcePath = join(rootPath, "第一章.txt");
  const secondSourcePath = join(rootPath, "第二章.txt");
  await Promise.all([
    writeFile(firstSourcePath, "第一章正文。\n", "utf8"),
    writeFile(secondSourcePath, "第二章正文。\n", "utf8"),
  ]);

  const engine = createProductionEngine();
  await engine.execute({
    type: "project.create",
    commandId: "command_create_batch_import_project",
    input: {
      packagePath,
      title: "批量导入",
      primaryAspectRatio: "9:16",
    },
  });
  const beforeImport = await engine.inspect({ type: "project.sources" });

  await engine.execute({
    type: "source.import_batch",
    commandId: "command_import_source_batch",
    input: {
      sourcePaths: [firstSourcePath, secondSourcePath],
      expectedProjectRevision: beforeImport.revision,
    },
  });

  const imported = await engine.inspect({ type: "project.sources" });
  expect(imported.sources).toMatchObject([
    { originalFilename: "第一章.txt", analysisStatus: "ready" },
    { originalFilename: "第二章.txt", analysisStatus: "ready" },
  ]);
  const dag = JSON.parse(
    await readFile(join(packagePath, "dag/state.json"), "utf8"),
  ) as {
    nodes: Array<{ type: string; scope: { sourceId?: string } }>;
  };
  for (const source of imported.sources) {
    expect(
      dag.nodes
        .filter(({ scope }) => scope.sourceId === source.id)
        .map(({ type }) => type),
    ).toEqual([
      "script.analyze",
      "characters.extract",
      "narration.synthesize",
    ]);
  }
  await engine.execute({
    type: "project.close",
    commandId: "command_close_batch_import_project",
  });
});

test("an invalid second Source leaves manifest and DAG authority unchanged", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "atomic-batch-import-"));
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "原子批量导入.staticcomic");
  const validSourcePath = join(rootPath, "有效.txt");
  const emptySourcePath = join(rootPath, "空白.txt");
  await Promise.all([
    writeFile(validSourcePath, "有效正文。\n", "utf8"),
    writeFile(emptySourcePath, " \n", "utf8"),
  ]);

  const engine = createProductionEngine();
  await engine.execute({
    type: "project.create",
    commandId: "command_create_atomic_batch_import_project",
    input: {
      packagePath,
      title: "原子批量导入",
      primaryAspectRatio: "9:16",
    },
  });
  const beforeImport = await engine.inspect({ type: "project.sources" });
  const [manifestBefore, dagBefore] = await Promise.all([
    readFile(join(packagePath, "project.json")),
    readFile(join(packagePath, "dag/state.json")),
  ]);

  await expect(
    engine.execute({
      type: "source.import_batch",
      commandId: "command_reject_invalid_source_batch",
      input: {
        sourcePaths: [validSourcePath, emptySourcePath],
        expectedProjectRevision: beforeImport.revision,
      },
    }),
  ).rejects.toMatchObject({ code: "source.empty" });

  await expect(engine.inspect({ type: "project.sources" })).resolves.toMatchObject({
    revision: beforeImport.revision,
    sources: [],
  });
  await expect(readFile(join(packagePath, "project.json"))).resolves.toEqual(
    manifestBefore,
  );
  await expect(readFile(join(packagePath, "dag/state.json"))).resolves.toEqual(
    dagBefore,
  );
  expect(
    (await readdir(join(packagePath, "sources"))).filter((name) =>
      name.endsWith(".txt"),
    ),
  ).toEqual([]);
  await engine.execute({
    type: "project.close",
    commandId: "command_close_atomic_batch_import_project",
  });
});

test("a batch beyond the 128-Source limit publishes neither manifest nor DAG authority", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "bounded-batch-import-"));
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "批次上限.staticcomic");
  const sourcePaths = Array.from({ length: 129 }, (_, index) =>
    join(rootPath, `剧本-${String(index + 1).padStart(3, "0")}.txt`),
  );
  await Promise.all(
    sourcePaths.map((sourcePath, index) =>
      writeFile(sourcePath, `第 ${index + 1} 个剧本。\n`, "utf8"),
    ),
  );

  const engine = createProductionEngine();
  await engine.execute({
    type: "project.create",
    commandId: "command_create_bounded_batch_import_project",
    input: {
      packagePath,
      title: "批次上限",
      primaryAspectRatio: "9:16",
    },
  });
  const beforeImport = await engine.inspect({ type: "project.sources" });
  const [manifestBefore, dagBefore] = await Promise.all([
    readFile(join(packagePath, "project.json")),
    readFile(join(packagePath, "dag/state.json")),
  ]);

  await expect(
    engine.execute({
      type: "source.import_batch",
      commandId: "command_reject_oversized_source_batch",
      input: {
        sourcePaths,
        expectedProjectRevision: beforeImport.revision,
      },
    }),
  ).rejects.toMatchObject({ code: "source.resource_limit" });

  await expect(engine.inspect({ type: "project.sources" })).resolves.toMatchObject({
    revision: beforeImport.revision,
    sources: [],
  });
  await expect(readFile(join(packagePath, "project.json"))).resolves.toEqual(
    manifestBefore,
  );
  await expect(readFile(join(packagePath, "dag/state.json"))).resolves.toEqual(
    dagBefore,
  );
  await engine.execute({
    type: "project.close",
    commandId: "command_close_bounded_batch_import_project",
  });
});

test("selecting the same Source path twice rejects the whole batch", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "duplicate-batch-import-"));
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "重复批量导入.staticcomic");
  const sourcePath = join(rootPath, "同一剧本.txt");
  await writeFile(sourcePath, "同一份正文。\n", "utf8");

  const engine = createProductionEngine();
  await engine.execute({
    type: "project.create",
    commandId: "command_create_duplicate_batch_import_project",
    input: {
      packagePath,
      title: "重复批量导入",
      primaryAspectRatio: "9:16",
    },
  });
  const beforeImport = await engine.inspect({ type: "project.sources" });
  const [manifestBefore, dagBefore] = await Promise.all([
    readFile(join(packagePath, "project.json")),
    readFile(join(packagePath, "dag/state.json")),
  ]);

  await expect(
    engine.execute({
      type: "source.import_batch",
      commandId: "command_reject_duplicate_source_batch",
      input: {
        sourcePaths: [sourcePath, sourcePath],
        expectedProjectRevision: beforeImport.revision,
      },
    }),
  ).rejects.toMatchObject({ code: "source.duplicate_selection" });

  await expect(engine.inspect({ type: "project.sources" })).resolves.toMatchObject({
    revision: beforeImport.revision,
    sources: [],
  });
  await expect(readFile(join(packagePath, "project.json"))).resolves.toEqual(
    manifestBefore,
  );
  await expect(readFile(join(packagePath, "dag/state.json"))).resolves.toEqual(
    dagBefore,
  );
  await engine.execute({
    type: "project.close",
    commandId: "command_close_duplicate_batch_import_project",
  });
});

test("an uncertain authority publication reopens as the whole batch, never a partial selection", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "recovering-batch-import-"));
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "批量恢复.staticcomic");
  const sourcePaths = [join(rootPath, "第一回.txt"), join(rootPath, "第二回.txt")];
  await Promise.all([
    writeFile(sourcePaths[0]!, "第一回正文。\n", "utf8"),
    writeFile(sourcePaths[1]!, "第二回正文。\n", "utf8"),
  ]);
  let failAfterDagPublication = false;
  const dagStateStore = new DagStateStore({
    onOperation(operation) {
      if (operation === "dag.write" && failAfterDagPublication) {
        failAfterDagPublication = false;
        throw new Error("injected failure after DAG publication");
      }
    },
  });
  const engine = createProductionEngine({
    projectStore: new ProjectStore({}, dagStateStore),
  });
  await engine.execute({
    type: "project.create",
    commandId: "command_create_recovering_batch_import_project",
    input: {
      packagePath,
      title: "批量恢复",
      primaryAspectRatio: "9:16",
    },
  });
  const beforeImport = await engine.inspect({ type: "project.sources" });
  failAfterDagPublication = true;

  await expect(
    engine.execute({
      type: "source.import_batch",
      commandId: "command_interrupt_batch_publication",
      input: {
        sourcePaths,
        expectedProjectRevision: beforeImport.revision,
      },
    }),
  ).rejects.toMatchObject({ code: "project.recovery_required" });
  await engine.execute({
    type: "project.close",
    commandId: "command_close_recovering_batch_import_project",
  });

  const reopened = createProductionEngine();
  await reopened.execute({
    type: "project.open",
    commandId: "command_reopen_recovering_batch_import_project",
    input: { packagePath },
  });
  await expect(reopened.inspect({ type: "project.sources" })).resolves.toMatchObject({
    sources: [
      { originalFilename: "第一回.txt" },
      { originalFilename: "第二回.txt" },
    ],
  });
  await reopened.execute({
    type: "project.close",
    commandId: "command_close_reopened_batch_import_project",
  });
});

test("a Sources-directory swap cannot make batch rollback path-delete a moved inode", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "swapped-batch-import-"));
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "目录换指.staticcomic");
  const firstSourcePath = join(rootPath, "第一份.txt");
  const secondSourcePath = join(rootPath, "第二份.txt");
  await Promise.all([
    writeFile(firstSourcePath, "第一份正文。\n", "utf8"),
    writeFile(secondSourcePath, "第二份正文。\n", "utf8"),
  ]);
  const detachedSourcesPath = join(rootPath, "detached-sources");
  const outsideSourcesPath = join(rootPath, "outside-sources");
  let rawWriteCount = 0;
  let sourcesSwapped = false;
  let movedFilename: string | null = null;
  const projectStore = new ProjectStore({
    beforeSourceStorageAccess: async ({ access, relativePath }) => {
      if (
        access !== "write" ||
        !/^sources\/source_[A-Za-z0-9_-]+\.[a-f0-9]{64}\.txt$/u.test(
          relativePath,
        )
      ) {
        return;
      }
      rawWriteCount += 1;
      if (rawWriteCount !== 2) return;
      const sourcesPath = join(packagePath, "sources");
      await rename(sourcesPath, detachedSourcesPath);
      await mkdir(outsideSourcesPath);
      movedFilename = (await readdir(detachedSourcesPath)).find((name) =>
        name.endsWith(".txt"),
      ) ?? null;
      if (movedFilename === null) {
        throw new Error("Expected the first staged Source artifact.");
      }
      await rename(
        join(detachedSourcesPath, movedFilename),
        join(outsideSourcesPath, movedFilename),
      );
      await symlink(outsideSourcesPath, sourcesPath, "dir");
      sourcesSwapped = true;
    },
  });
  const engine = createProductionEngine({ projectStore });
  await engine.execute({
    type: "project.create",
    commandId: "command_create_swapped_batch_import_project",
    input: {
      packagePath,
      title: "目录换指",
      primaryAspectRatio: "9:16",
    },
  });
  const beforeImport = await engine.inspect({ type: "project.sources" });
  const [manifestBefore, dagBefore] = await Promise.all([
    readFile(join(packagePath, "project.json")),
    readFile(join(packagePath, "dag/state.json")),
  ]);

  const restoreSources = async (): Promise<void> => {
    if (!sourcesSwapped) return;
    await unlink(join(packagePath, "sources"));
    await rename(detachedSourcesPath, join(packagePath, "sources"));
    sourcesSwapped = false;
  };

  try {
    await expect(
      engine.execute({
        type: "source.import_batch",
        commandId: "command_reject_swapped_source_batch",
        input: {
          sourcePaths: [firstSourcePath, secondSourcePath],
          expectedProjectRevision: beforeImport.revision,
        },
      }),
    ).rejects.toMatchObject({ code: "source.import_failed" });
    expect(movedFilename).not.toBeNull();
    await expect(
      readFile(join(outsideSourcesPath, movedFilename!)),
    ).resolves.toBeInstanceOf(Buffer);
    await restoreSources();
    await expect(engine.inspect({ type: "project.sources" })).resolves.toMatchObject({
      revision: beforeImport.revision,
      sources: [],
    });
    await expect(readFile(join(packagePath, "project.json"))).resolves.toEqual(
      manifestBefore,
    );
    await expect(readFile(join(packagePath, "dag/state.json"))).resolves.toEqual(
      dagBefore,
    );
  } finally {
    await restoreSources();
    await engine.execute({
      type: "project.close",
      commandId: "command_close_swapped_batch_import_project",
    });
  }
});
