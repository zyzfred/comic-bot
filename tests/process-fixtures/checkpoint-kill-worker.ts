import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { createProductionEngine } from "../../src/engine/create-production-engine";
import { ProjectStore } from "../../src/project-store/project-store";
import { DurableScriptAnalysisRunner } from "../support/durable-script-analysis-runner";

const packagePath = requiredEnvironment("STATIC_COMIC_CHECKPOINT_PACKAGE");
const readyPath = requiredEnvironment("STATIC_COMIC_CHECKPOINT_READY");
const metadataPath = requiredEnvironment("STATIC_COMIC_CHECKPOINT_METADATA");
const providerCallLogPath = requiredEnvironment(
  "STATIC_COMIC_CHECKPOINT_PROVIDER_CALLS",
);

let stagedAnalysisPath: string | null = null;
const projectStore = new ProjectStore({
  beforeSourceStorageAccess: async (access) => {
    if (
      access.relativePath.endsWith(".analysis.json") &&
      access.access === "write"
    ) {
      stagedAnalysisPath = access.relativePath;
      return;
    }
    if (
      access.access !== "read" ||
      access.relativePath !== stagedAnalysisPath
    ) {
      return;
    }

    await writeFile(
      readyPath,
      `${JSON.stringify({ phase: "agent_run_succeeded_before_activation" })}\n`,
      { encoding: "utf8", mode: 0o600 },
    );
    await new Promise<void>(() => {
      setInterval(() => undefined, 1_000);
    });
  },
});
const runner = new DurableScriptAnalysisRunner(providerCallLogPath);
const engine = createProductionEngine({ agentRunner: runner, projectStore });

await engine.execute({
  type: "project.create",
  commandId: "command_create_process_checkpoint_fixture",
  input: {
    packagePath,
    title: "进程级断点恢复",
    primaryAspectRatio: "9:16",
  },
});
const project = await engine.inspect({ type: "project.snapshot" });
await engine.execute({
  type: "source.import",
  commandId: "command_import_process_checkpoint_source",
  input: {
    sourcePath: join(process.cwd(), "tests/fixtures/fanren-script-sample.txt"),
    expectedProjectRevision: project.revision,
  },
});
const sources = await engine.inspect({ type: "project.sources" });
const source = sources.sources[0];
if (source === undefined) {
  throw new Error("The checkpoint worker did not import a Source Script.");
}
await writeFile(
  metadataPath,
  `${JSON.stringify({
    projectId: project.project.id,
    sourceId: source.id,
    sourceSha256: source.sha256,
  })}\n`,
  { encoding: "utf8", mode: 0o600 },
);

await engine.execute({
  type: "production.run",
  commandId: "command_run_process_checkpoint_analysis",
  input: {
    target: { kind: "script_analysis", sourceId: source.id },
    expectedSourceSha256: source.sha256,
  },
});

throw new Error("The checkpoint worker crossed its intentional kill boundary.");

function requiredEnvironment(name: string): string {
  const value = process.env[name];
  if (value === undefined || value.length === 0) {
    throw new Error(`Missing ${name}.`);
  }
  return value;
}
