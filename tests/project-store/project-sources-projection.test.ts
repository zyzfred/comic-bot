import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, test } from "vitest";

import { createProductionEngine } from "../../src/engine/create-production-engine";
import {
  DagStateStore,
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
  "the public project.sources query reads one indexed DAG projection for 10,000 historical sources",
  async () => {
    const fixture = await createAnalyzedProjectFixture(10_000, "stale");
    let trackProjection = false;
    let dagReads = 0;
    const projectionWork: Array<{ operation: string; count: number }> = [];
    const dagStateStore = new DagStateStore({
      onOperation: (operation, count) => {
        if (!trackProjection || operation !== "dag.read") return;
        dagReads += count;
        if (dagReads > 4) {
          throw new Error("project.sources exceeded its bounded DAG-read budget");
        }
      },
    });
    const projectStore = new ProjectStore(
      {
        onProjectSourcesProjectionWork: (operation, count) => {
          if (trackProjection) projectionWork.push({ operation, count });
        },
      },
      dagStateStore,
    );
    const engine = createProductionEngine({ projectStore });
    await engine.execute({
      type: "project.open",
      commandId: "command_open_historical_sources_projection",
      input: { packagePath: fixture.packagePath },
    });

    trackProjection = true;
    const projection = await engine.inspect({ type: "project.sources" });

    expect(projection.sources).toHaveLength(10_000);
    expect(projection.sources.at(0)).toMatchObject({
      id: "source_historical_00001",
      analysisStatus: "stale",
    });
    expect(projection.sources.at(-1)).toMatchObject({
      id: "source_historical_10000",
      analysisStatus: "stale",
    });
    expect(Object.keys(projection).sort()).toEqual([
      "revision",
      "sources",
      "stageStates",
    ]);
    expect("analysisRevalidation" in projection).toBe(false);
    expect(dagReads).toBeLessThanOrEqual(4);
    expect(projectionWork).toEqual([
      { operation: "dag.node_indexed", count: 30_000 },
      { operation: "dag.source_node_lookup", count: 30_000 },
      { operation: "dag.episode_node_lookup", count: 0 },
    ]);

    await engine.execute({
      type: "project.close",
      commandId: "command_close_historical_sources_projection",
    });
  },
  60_000,
);

test(
  "ProjectStore bounds concurrent analysis artifact reads for historical sources",
  async () => {
    const fixture = await createAnalyzedProjectFixture(64, "current");
    let trackProjection = false;
    let activeReads = 0;
    let peakActiveReads = 0;
    const store = new ProjectStore({
      beforeSourceStorageAccess: async ({ access, relativePath }) => {
        if (
          !trackProjection ||
          access !== "read" ||
          !relativePath.startsWith("sources/analysis/")
        ) {
          return;
        }
        activeReads += 1;
        peakActiveReads = Math.max(peakActiveReads, activeReads);
        await new Promise<void>((resolve) => setTimeout(resolve, 10));
        activeReads -= 1;
      },
    });
    await store.open(fixture.packagePath);

    trackProjection = true;
    const projection = await store.inspectSources();

    expect(projection.sources).toHaveLength(64);
    expect(
      projection.sources.every(({ analysisStatus }) => analysisStatus === "failed"),
    ).toBe(true);
    expect(peakActiveReads).toBeGreaterThan(1);
    expect(peakActiveReads).toBeLessThanOrEqual(8);
    await store.close();
  },
  30_000,
);

async function createAnalyzedProjectFixture(
  sourceCount: number,
  configuration: "current" | "stale",
): Promise<{ packagePath: string }> {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-sources-projection-"),
  );
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "高基数来源投影.staticcomic");
  const projectPath = join(packagePath, "project.json");
  const setupStore = new ProjectStore();
  await setupStore.create({
    packagePath,
    title: "高基数来源投影",
    primaryAspectRatio: "9:16",
  });
  await setupStore.close();

  const project = JSON.parse(await readFile(projectPath, "utf8")) as {
    id: string;
    sources: SeedSource[];
    [key: string]: unknown;
  };
  const baseSources = Array.from({ length: sourceCount }, (_, index) => {
    const ordinal = String(index + 1).padStart(5, "0");
    const id = `source_historical_${ordinal}`;
    const sourceSha256 = sha256(`source:${ordinal}`);
    return {
      id,
      relativePath: `sources/${id}.${sourceSha256}.txt`,
      originalFilename: `${ordinal}.txt`,
      sha256: sourceSha256,
      importedAt: "2026-07-29T00:00:00.000Z",
    };
  });
  await writeJson(projectPath, { ...project, sources: baseSources });

  const registrationStore = new ProjectStore();
  await registrationStore.open(packagePath);
  await registrationStore.close();

  const currentConfigurationKey = await scriptEditorConfigurationKey(
    packagePath,
    project,
  );
  const analysisSources: SeedSource[] = baseSources.map((source) => {
    const analysisCacheKey = sha256(`cache:${source.id}`);
    const analysisSha256 = sha256(`analysis:${source.id}`);
    return {
      ...source,
      analysisPath:
        `sources/analysis/${source.id}.${analysisCacheKey}.` +
        `${analysisSha256}.analysis.json`,
      analysisCacheKey,
      analysisConfigurationKey:
        configuration === "current"
          ? currentConfigurationKey
          : sha256(`stale-configuration:${source.id}`),
    };
  });
  await writeJson(projectPath, { ...project, sources: analysisSources });

  const dagPath = join(packagePath, "dag/state.json");
  const dag = JSON.parse(await readFile(dagPath, "utf8")) as {
    nodes: DagStateNode[];
    [key: string]: unknown;
  };
  const sourceById = new Map(
    analysisSources.map((source) => [source.id, source]),
  );
  const nodes = dag.nodes.map((node): DagStateNode => {
    const sourceId = node.scope.sourceId;
    const source = sourceId === undefined ? undefined : sourceById.get(sourceId);
    if (source === undefined || source.analysisPath === undefined) return node;
    const analysisSha256 = analysisContentSha256(source.analysisPath);
    if (node.type === "script.analyze") {
      const inputHashes = {
        agent_profile_sha256: sha256("profile"),
        contract_version: sha256("script-analysis/v2"),
        output_schema_sha256: sha256("schema"),
        runtime_execution_fingerprint: sha256("runtime"),
        source_sha256: source.sha256,
      };
      return {
        ...node,
        status: "succeeded",
        inputHashes,
        cacheKey: sha256(JSON.stringify(inputHashes)),
        outputs: [
          {
            name: "script_analysis",
            artifactId: `artifact_script_analysis_${source.id}`,
            sha256: analysisSha256,
          },
        ],
        attempts: 1,
        finishedAt: "2026-07-29T00:00:01.000Z",
      };
    }
    if (node.dependencies.includes(`node_script_analyze_${source.id}`)) {
      return {
        ...node,
        status: "ready",
        inputHashes: { analysis: analysisSha256 },
        outputs: [],
      };
    }
    return node;
  });
  await writeCanonicalJson(dagPath, { ...dag, nodes });
  return { packagePath };
}

interface SeedSource {
  id: string;
  relativePath: string;
  originalFilename: string;
  sha256: string;
  importedAt: string;
  analysisPath?: string;
  analysisCacheKey?: string;
  analysisConfigurationKey?: string;
}

async function scriptEditorConfigurationKey(
  packagePath: string,
  project: { [key: string]: unknown },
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
  const refs = project.agentProfileRefs as { scriptEditor: string };
  const profile = profiles.profiles.find(({ id }) => id === refs.scriptEditor);
  if (profile === undefined) throw new Error("fixture profile is unavailable");
  const outputSchema = await readFile(join(packagePath, profile.outputSchemaPath));
  return sha256(
    JSON.stringify({
      contract: "script-analysis-configuration/v1",
      profileSha256: sha256(JSON.stringify(profile)),
      outputSchemaSha256: sha256(outputSchema),
    }),
  );
}

function analysisContentSha256(analysisPath: string): string {
  const suffix = ".analysis.json";
  const withoutSuffix = analysisPath.slice(0, -suffix.length);
  return withoutSuffix.slice(withoutSuffix.lastIndexOf(".") + 1);
}

function sha256(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

async function writeJson(path: string, value: unknown): Promise<void> {
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

async function writeCanonicalJson(path: string, value: unknown): Promise<void> {
  await writeFile(path, `${JSON.stringify(sortKeys(value), null, 2)}\n`, "utf8");
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        .map(([key, child]) => [key, sortKeys(child)]),
    );
  }
  return value;
}
