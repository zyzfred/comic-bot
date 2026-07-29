import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  truncate,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, test } from "vitest";

import {
  DagStateStore,
  maximumDagStateBytes,
} from "../../src/project-store/dag-state-store";
import { inspectDeliverySourceFile } from "../../src/project-store/delivery-bundle-store";
import { ProjectStore } from "../../src/project-store/project-store";
import { maximumReadableProjectSources } from "../../src/shared/project-limits";

const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryRoots
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

test(
  "ProjectStore.open migrates and reconciles a historical 10,000-source Project in one DAG revision",
  async () => {
    const rootPath = await mkdtemp(
      join(tmpdir(), "static-comic-bulk-reconcile-"),
    );
    temporaryRoots.push(rootPath);
    const packagePath = join(rootPath, "万条历史来源.staticcomic");
    const projectPath = join(packagePath, "project.json");
    const setupStore = new ProjectStore();
    await setupStore.create({
      packagePath,
      title: "万条历史来源",
      primaryAspectRatio: "9:16",
    });
    await setupStore.close();
    const project = JSON.parse(await readFile(projectPath, "utf8")) as Record<
      string,
      unknown
    >;
    const sources = Array.from(
      { length: maximumReadableProjectSources },
      (_, index) => {
      const ordinal = String(index + 1).padStart(5, "0");
      const id = `source_historical_${ordinal}`;
      const sha256 = index.toString(16).padStart(64, "0");
      return {
        id,
        relativePath: `sources/${id}.${sha256}.txt`,
        originalFilename: `${ordinal}.txt`,
        sha256,
        importedAt: "2026-07-27T00:00:00.000Z",
      };
      },
    );
    await writeFile(
      projectPath,
      `${JSON.stringify({ ...project, schemaVersion: 1, sources }, null, 2)}\n`,
      "utf8",
    );
    await mkdir(join(packagePath, "sources"), { recursive: true });

    const dagOperations: string[] = [];
    const sourceArtifactReads: string[] = [];
    const episodeArtifactReads: string[] = [];
    const store = new ProjectStore(
      {
        beforeSourceStorageAccess(access) {
          if (access.access === "read") {
            sourceArtifactReads.push(access.relativePath);
          }
        },
        beforeEpisodeStorageAccess(access) {
          if (access.operation === "read") {
            episodeArtifactReads.push(access.relativePath);
          }
        },
      },
      new DagStateStore({
        onOperation(operation) {
          dagOperations.push(operation);
        },
      }),
    );
    const opened = await store.open(packagePath);

    expect(opened.manifest).toMatchObject({
      schemaVersion: 2,
      sources: expect.arrayContaining([
        expect.objectContaining({ id: "source_historical_00001" }),
        expect.objectContaining({ id: "source_historical_10000" }),
      ]),
    });
    expect(opened.manifest.sources).toHaveLength(10_000);
    const dag = JSON.parse(
      await readFile(join(packagePath, "dag/state.json"), "utf8"),
    ) as { revision: number; nodes: Array<{ id: string }> };
    expect(dag.revision).toBe(2);
    expect(dag.nodes).toHaveLength(30_000);
    expect(new Set(dag.nodes.map(({ id }) => id)).size).toBe(30_000);
    await writeFile(
      join(packagePath, "logs/production.jsonl"),
      '{"type":"project.bulk_fixture"}\n',
      "utf8",
    );
    const deliveryAuditEntries = await store.inspectDeliveryAuditEntries();
    const deliveryAudit = deliveryAuditEntries.find(
      ({ file }) => file.role === "dag_snapshot",
    );
    expect(deliveryAudit).toMatchObject({
      sourceRelativePath: "dag/state.json",
      file: {
        relativePath: "audit/dag-state.json",
        mediaType: "application/json",
      },
    });
    expect(deliveryAudit!.file.bytes).toBeGreaterThan(4 * 1024 * 1024);
    expect(deliveryAudit!.file.bytes).toBeLessThan(maximumDagStateBytes);

    dagOperations.length = 0;
    sourceArtifactReads.length = 0;
    episodeArtifactReads.length = 0;
    const episodeIndex = await store.inspectEpisodeTimelineIndex();
    expect(episodeIndex.sources).toHaveLength(maximumReadableProjectSources);
    expect(episodeIndex.sources.at(0)).toMatchObject({
      sourceId: "source_historical_00001",
      status: "not_ready",
      episodes: [],
    });
    expect(episodeIndex.sources.at(-1)).toMatchObject({
      sourceId: "source_historical_10000",
      status: "not_ready",
      episodes: [],
    });
    expect(dagOperations.filter((operation) => operation === "dag.read")).toEqual([
      "dag.read",
    ]);
    expect(sourceArtifactReads).toEqual([]);
    expect(episodeArtifactReads).toEqual([]);

    const oversizedAuditPath = join(packagePath, "dag/oversized-audit.json");
    await writeFile(oversizedAuditPath, "", { mode: 0o600 });
    await truncate(oversizedAuditPath, maximumDagStateBytes + 1);
    await expect(
      inspectDeliverySourceFile({
        packagePath,
        sourceRelativePath: "dag/oversized-audit.json",
        maximumBytes: maximumDagStateBytes,
      }),
    ).rejects.toMatchObject({ code: "delivery_bundle.source_invalid" });
    await store.close();
  },
  60_000,
);
