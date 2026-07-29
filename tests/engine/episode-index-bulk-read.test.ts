import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "vitest";

import { createProductionEngine } from "../../src/engine/create-production-engine";
import { DagStateStore } from "../../src/project-store/dag-state-store";
import { ProjectStore } from "../../src/project-store/project-store";

test("Episode index reads one DAG snapshot and skips artifacts for empty Sources", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-episode-index-"));
  const packagePath = join(rootPath, "分集索引批量读取.staticcomic");
  const dagOperations: string[] = [];
  const sourceStorageReads: string[] = [];
  const episodeStorageReads: string[] = [];
  const projectStore = new ProjectStore(
    {
      beforeSourceStorageAccess(access) {
        if (access.access === "read") {
          sourceStorageReads.push(access.relativePath);
        }
      },
      beforeEpisodeStorageAccess(access) {
        if (access.operation === "read") {
          episodeStorageReads.push(access.relativePath);
        }
      },
    },
    new DagStateStore({
      onOperation(operation) {
        dagOperations.push(operation);
      },
    }),
  );
  const engine = createProductionEngine({ projectStore });

  try {
    await engine.execute({
      type: "project.create",
      commandId: "command_create_bulk_episode_index",
      input: {
        packagePath,
        title: "分集索引批量读取",
        primaryAspectRatio: "9:16",
      },
    });
    for (const ordinal of [1, 2]) {
      const sourcePath = join(rootPath, `${ordinal}.txt`);
      await writeFile(sourcePath, `第 ${ordinal} 个来源。`, "utf8");
      const project = await engine.inspect({ type: "project.snapshot" });
      await engine.execute({
        type: "source.import",
        commandId: `command_import_bulk_episode_index_${ordinal}`,
        input: { sourcePath, expectedProjectRevision: project.revision },
      });
    }
    dagOperations.length = 0;
    sourceStorageReads.length = 0;
    episodeStorageReads.length = 0;

    const index = await engine.inspect({ type: "project.episode_index" });

    expect(index.sources).toHaveLength(2);
    expect(index.sources.map(({ status }) => status)).toEqual([
      "not_ready",
      "not_ready",
    ]);
    expect(dagOperations.filter((operation) => operation === "dag.read")).toEqual([
      "dag.read",
    ]);
    expect(sourceStorageReads).toEqual([]);
    expect(episodeStorageReads).toEqual([]);
  } finally {
    await engine.execute({
      type: "project.close",
      commandId: "command_close_bulk_episode_index",
    });
    await rm(rootPath, { recursive: true, force: true });
  }
});
