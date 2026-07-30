import type {
  DesktopResult,
  ImportSourceScriptRequest,
} from "../shared/desktop-api";
import type { ProjectSourcesSnapshot } from "../shared/script-analysis-contract";

export type ScriptSourceImportOutcome =
  | { kind: "not_started" }
  | { kind: "cancelled" }
  | { kind: "failed"; problemCode: string }
  | {
      kind: "imported";
      snapshot: ProjectSourcesSnapshot;
      selectedSourceId: string | null;
    };

export async function runSourceScriptImport(
  refreshSources: () => Promise<ProjectSourcesSnapshot | null>,
  chooseAndImport: (
    request: ImportSourceScriptRequest,
  ) => Promise<DesktopResult<ProjectSourcesSnapshot | null>>,
): Promise<ScriptSourceImportOutcome> {
  const latestSources = await refreshSources();
  if (latestSources === null) {
    return { kind: "not_started" };
  }
  const result = await chooseAndImport({
    expectedProjectRevision: latestSources.revision,
  });
  if (!result.ok) {
    return { kind: "failed", problemCode: result.problem.code };
  }
  if (result.value === null) {
    return { kind: "cancelled" };
  }
  return {
    kind: "imported",
    snapshot: result.value,
    selectedSourceId: result.value.sources.at(-1)?.id ?? null,
  };
}
