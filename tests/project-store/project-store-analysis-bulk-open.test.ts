import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, test } from "vitest";

import {
  DagStateStore,
  type DagStateDocument,
  type DagStateNode,
} from "../../src/project-store/dag-state-store";
import { ProjectStore } from "../../src/project-store/project-store";

const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryRoots
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

test(
  "ProjectStore.open bulk-invalidates 10,000 historical analysis lineages with bounded DAG work",
  async () => {
    const rootPath = await mkdtemp(
      join(tmpdir(), "static-comic-analysis-bulk-open-"),
    );
    temporaryRoots.push(rootPath);
    const packagePath = join(rootPath, "万条分析历史.staticcomic");
    const setupStore = new ProjectStore();
    await setupStore.create({
      packagePath,
      title: "万条分析历史",
      primaryAspectRatio: "9:16",
    });
    await setupStore.close();

    const projectPath = join(packagePath, "project.json");
    const project = JSON.parse(await readFile(projectPath, "utf8")) as Record<
      string,
      unknown
    > & { id: string };
    const analysisConfigurationKey =
      await currentScriptAnalysisConfigurationKey(packagePath);
    const analysisCacheKey = "a".repeat(64);
    const manifestAnalysisSha256 = "b".repeat(64);
    const sources = Array.from({ length: 10_000 }, (_, index) => {
      const ordinal = String(index + 1).padStart(5, "0");
      const id = `source_historical_${ordinal}`;
      const sha256 = index.toString(16).padStart(64, "0");
      return {
        id,
        relativePath: `sources/${id}.${sha256}.txt`,
        originalFilename: `${ordinal}.txt`,
        sha256,
        importedAt: "2026-07-27T00:00:00.000Z",
        analysisPath:
          `sources/analysis/${id}.${analysisCacheKey}.` +
          `${manifestAnalysisSha256}.analysis.json`,
        analysisCacheKey,
        analysisConfigurationKey,
      };
    });
    await writeFile(
      projectPath,
      `${JSON.stringify({ ...project, sources }, null, 2)}\n`,
      "utf8",
    );

    const statePath = join(packagePath, "dag/state.json");
    const originalState = JSON.parse(
      await readFile(statePath, "utf8"),
    ) as DagStateDocument;
    const nodes = sources.flatMap(({ id: sourceId, sha256: sourceHash }) => {
      const analysisId = `node_script_analyze_${sourceId}`;
      return [
        {
          id: analysisId,
          type: "script.analyze",
          version: 1,
          scope: { projectId: project.id, sourceId },
          dependencies: [],
          status: "ready",
          executor: "agent",
          resourceClass: "agent",
          inputHashes: { source_sha256: sourceHash },
          outputs: [],
          attempts: 0,
          maxAttempts: 10_000,
        },
        {
          id: `node_characters_extract_${sourceId}`,
          type: "characters.extract",
          version: 1,
          scope: { projectId: project.id, sourceId },
          dependencies: [analysisId],
          status: "pending",
          executor: "agent",
          resourceClass: "agent",
          inputHashes: {},
          outputs: [],
          attempts: 0,
          maxAttempts: 3,
        },
        {
          id: `node_narration_synthesize_${sourceId}`,
          type: "narration.synthesize",
          version: 1,
          scope: { projectId: project.id, sourceId },
          dependencies: [analysisId],
          status: "pending",
          executor: "external",
          resourceClass: "tts",
          inputHashes: {},
          outputs: [],
          attempts: 0,
          maxAttempts: 3,
        },
      ] satisfies DagStateNode[];
    });
    await writeFile(
      statePath,
      canonicalJson({ ...originalState, revision: 1, nodes }),
      "utf8",
    );

    const operationCounts = new Map<string, number[]>();
    let reads = 0;
    const dagStateStore = new DagStateStore({
      onOperation: (operation, count) => {
        const counts = operationCounts.get(operation) ?? [];
        counts.push(count);
        operationCounts.set(operation, counts);
        if (operation === "dag.read") {
          reads += count;
          if (reads > 16) {
            throw new Error("DAG read budget exceeded");
          }
        }
      },
    });
    const store = new ProjectStore({}, dagStateStore);

    const opened = await store.open(packagePath);

    expect(opened.manifest.sources).toHaveLength(10_000);
    expect(reads).toBeLessThanOrEqual(16);
    expect(operationCounts.get("dag.node_indexed")).toEqual([
      30_000,
      30_000,
    ]);
    expect(operationCounts.get("dag.dependency_indexed")).toEqual([
      20_000,
      20_000,
    ]);
    expect(operationCounts.get("dag.source_lookup")).toEqual([
      10_000,
      10_000,
    ]);
    expect(operationCounts.get("dag.write")).toEqual([1]);

    const reconciled = JSON.parse(
      await readFile(statePath, "utf8"),
    ) as DagStateDocument;
    expect(reconciled.revision).toBe(2);
    expect(reconciled.nodes).toHaveLength(30_000);
    const analysisNodes = reconciled.nodes.filter(
      ({ type }) => type === "script.analyze",
    );
    expect(analysisNodes).toHaveLength(10_000);
    expect(analysisNodes.every(({ status }) => status === "ready")).toBe(true);
    expect(
      reconciled.nodes
        .filter(({ type }) => type !== "script.analyze")
        .every(({ status }) => status === "stale"),
    ).toBe(true);
    expect(analysisNodes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "node_script_analyze_source_historical_00001",
          inputHashes: { source_sha256: "0".repeat(64) },
          outputs: [],
        }),
        expect.objectContaining({
          id: "node_script_analyze_source_historical_10000",
          inputHashes: { source_sha256: (9_999).toString(16).padStart(64, "0") },
          outputs: [],
        }),
      ]),
    );
    await store.close();

    const changedSources = sources.map((source) => {
      const sourceSha256 = sha256(`changed-source:${source.id}`);
      return {
        ...source,
        sha256: sourceSha256,
        relativePath: `sources/${source.id}.${sourceSha256}.txt`,
      };
    });
    await writeFile(
      projectPath,
      `${JSON.stringify({ ...project, sources: changedSources }, null, 2)}\n`,
      "utf8",
    );
    const hashOperationCounts = new Map<string, number[]>();
    let hashReconciliationReads = 0;
    const hashDagStateStore = new DagStateStore({
      onOperation: (operation, count) => {
        const counts = hashOperationCounts.get(operation) ?? [];
        counts.push(count);
        hashOperationCounts.set(operation, counts);
        if (operation === "dag.read") {
          hashReconciliationReads += count;
          if (hashReconciliationReads > 16) {
            throw new Error("DAG source-hash reconciliation budget exceeded");
          }
        }
      },
    });
    const hashStore = new ProjectStore({}, hashDagStateStore);

    await hashStore.open(packagePath);

    expect(hashReconciliationReads).toBeLessThanOrEqual(16);
    expect(hashOperationCounts.get("dag.node_indexed")).toEqual([
      30_000,
      30_000,
      30_000,
    ]);
    expect(hashOperationCounts.get("dag.dependency_indexed")).toEqual([
      20_000,
      20_000,
      20_000,
    ]);
    expect(hashOperationCounts.get("dag.source_lookup")).toEqual([
      10_000,
      10_000,
      10_000,
    ]);
    expect(hashOperationCounts.get("dag.write")).toEqual([1]);
    const hashReconciled = JSON.parse(
      await readFile(statePath, "utf8"),
    ) as DagStateDocument;
    expect(hashReconciled.revision).toBe(3);
    expect(hashReconciled.nodes.every(({ status }) => status === "stale")).toBe(
      true,
    );
    const changedHashBySourceId = new Map(
      changedSources.map((source) => [source.id, source.sha256]),
    );
    for (const node of hashReconciled.nodes) {
      if (node.type === "script.analyze") {
        expect(node.inputHashes).toEqual({
          source_sha256: changedHashBySourceId.get(node.scope.sourceId!),
        });
      } else {
        expect(node.inputHashes).toEqual({});
      }
    }
    await hashStore.close();
  },
  60_000,
);

function canonicalJson(value: unknown): string {
  return `${JSON.stringify(sortKeys(value), null, 2)}\n`;
}

async function currentScriptAnalysisConfigurationKey(
  packagePath: string,
): Promise<string> {
  const profiles = JSON.parse(
    await readFile(join(packagePath, "agents/profiles.json"), "utf8"),
  ) as {
    profiles: Array<{
      id: string;
      outputSchemaPath: string;
      [key: string]: unknown;
    }>;
  };
  const profile = profiles.profiles.find(
    ({ id }) => id === "agent_profile_script_editor",
  );
  if (profile === undefined) {
    throw new Error("Missing default Script Editor profile");
  }
  const outputSchemaBytes = await readFile(
    join(packagePath, profile.outputSchemaPath),
  );
  return sha256(
    JSON.stringify({
      contract: "script-analysis-configuration/v1",
      profileSha256: sha256(JSON.stringify(profile)),
      outputSchemaSha256: sha256(outputSchemaBytes),
    }),
  );
}

function sha256(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortKeys);
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        .map(([key, child]) => [key, sortKeys(child)]),
    );
  }
  return value;
}
