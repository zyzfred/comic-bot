import { expect, test, vi } from "vitest";

import type { ProjectSourcesSnapshot } from "../shared/script-analysis-contract";
import { runSourceScriptImport } from "./script-workspace-controller";

test("one Renderer import action selects the last Source from the published batch", async () => {
  const before: ProjectSourcesSnapshot = {
    revision: "a".repeat(64),
    sources: [],
  };
  const imported: ProjectSourcesSnapshot = {
    revision: "b".repeat(64),
    sources: [
      source("source_existing", "已有.txt"),
      source("source_new_first", "新增一.txt"),
      source("source_new_last", "新增二.txt"),
    ],
  };
  const refreshSources = vi.fn().mockResolvedValue(before);
  const chooseAndImport = vi.fn().mockResolvedValue({
    ok: true,
    value: imported,
  });

  await expect(
    runSourceScriptImport(refreshSources, chooseAndImport),
  ).resolves.toEqual({
    kind: "imported",
    snapshot: imported,
    selectedSourceId: "source_new_last",
  });
  expect(chooseAndImport).toHaveBeenCalledWith({
    expectedProjectRevision: before.revision,
  });
});

function source(id: string, originalFilename: string) {
  return {
    id,
    relativePath: `sources/${id}.txt`,
    originalFilename,
    sha256: "c".repeat(64),
    importedAt: "2026-07-30T00:00:00.000Z",
    analysisStatus: "ready" as const,
  };
}
