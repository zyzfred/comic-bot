import { createHash } from "node:crypto";
import {
  chmod,
  mkdtemp,
  readFile,
  rename,
  rm,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, test } from "vitest";

import { ProjectStore } from "../../src/project-store/project-store";

const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryRoots
      .splice(0)
      .map((rootPath) => rm(rootPath, { recursive: true, force: true })),
  );
});

test.each(["package", "sources", "analysis"] as const)(
  "opening rejects a %s directory symlink in Source storage",
  async (symlinkedDirectory) => {
    const fixture = await createSourceFixture();
    await fixture.store.close();
    await replaceDirectoryWithSymlink(
      fixture.rootPath,
      fixture.packagePath,
      symlinkedDirectory,
    );
    const reopeningStore = new ProjectStore();

    try {
      await expect(
        reopeningStore.open(fixture.packagePath),
      ).rejects.toMatchObject({
        code: "agent.project_symlink_forbidden",
      });
    } finally {
      await reopeningStore.close();
    }
  },
);

test("analysis artifacts are immutable and addressed by their cache key", async () => {
  const fixture = await createSourceFixture();
  const firstCacheKey = "b".repeat(64);
  const secondCacheKey = "c".repeat(64);
  await fixture.store.persistSourceAnalysis(
    fixture.source.id,
    fixture.source.sha256,
    "a".repeat(64),
    firstCacheKey,
    { sourceSha256: fixture.source.sha256, marker: "first-analysis" },
  );
  const firstAnalysisPath = await manifestAnalysisPath(fixture.packagePath);
  const firstBytes = await readFile(
    join(fixture.packagePath, firstAnalysisPath),
  );

  await fixture.store.persistSourceAnalysis(
    fixture.source.id,
    fixture.source.sha256,
    "a".repeat(64),
    secondCacheKey,
    { sourceSha256: fixture.source.sha256, marker: "second-analysis" },
  );
  const secondAnalysisPath = await manifestAnalysisPath(fixture.packagePath);

  expect(firstAnalysisPath).toContain(fixture.source.id);
  expect(firstAnalysisPath).toContain(firstCacheKey);
  expect(secondAnalysisPath).toContain(secondCacheKey);
  expect(secondAnalysisPath).not.toBe(firstAnalysisPath);
  await expect(
    readFile(join(fixture.packagePath, firstAnalysisPath)),
  ).resolves.toEqual(firstBytes);
  await expect(
    readFile(join(fixture.packagePath, secondAnalysisPath), "utf8"),
  ).resolves.toContain("second-analysis");
  await expect(
    fixture.store.readSourceAnalysis(fixture.source.id),
  ).resolves.toMatchObject({
    marker: "second-analysis",
  });

  await fixture.store.close();
});

test("a conflicting pre-existing content-addressed analysis is never overwritten", async () => {
  const fixture = await createSourceFixture();
  const cacheKey = "e".repeat(64);
  const analysis = {
    sourceSha256: fixture.source.sha256,
    marker: "expected-analysis",
  };
  const serialized = `${JSON.stringify(analysis, null, 2)}\n`;
  const analysisSha256 = createHash("sha256").update(serialized).digest("hex");
  const relativePath =
    `sources/analysis/${fixture.source.id}.${cacheKey}.` +
    `${analysisSha256}.analysis.json`;
  const conflictingBytes = "conflicting immutable bytes\n";
  await writeFile(
    join(fixture.packagePath, relativePath),
    conflictingBytes,
    "utf8",
  );

  await expect(
    fixture.store.stageSourceAnalysis(
      fixture.source.id,
      fixture.source.sha256,
      cacheKey,
      analysis,
    ),
  ).rejects.toMatchObject({ code: "source.analysis_save_failed" });
  await expect(
    readFile(join(fixture.packagePath, relativePath), "utf8"),
  ).resolves.toBe(conflictingBytes);

  await fixture.store.close();
});

test("replacing a Source with identical bytes is a semantic no-op", async () => {
  const fixture = await createSourceFixture({ withAnalysis: true });
  await fixture.store.saveSourceNarration({
    sourceId: fixture.source.id,
    narrationText: "人工确认后的旁白。",
    expectedProjectRevision: fixture.store.inspect().revision,
    expectedSourceSha256: fixture.source.sha256,
  });
  const candidatePath = join(fixture.rootPath, "renamed-identical-source.txt");
  await writeFile(candidatePath, "第一段正文。\n", "utf8");
  const manifestPath = join(fixture.packagePath, "project.json");
  const dagPath = join(fixture.packagePath, "dag/state.json");
  const [manifestBefore, dagBefore] = await Promise.all([
    readFile(manifestPath),
    readFile(dagPath),
  ]);

  await expect(
    fixture.store.replaceSourceScript({
      sourceId: fixture.source.id,
      sourcePath: candidatePath,
      expectedSourceSha256: fixture.source.sha256,
    }),
  ).resolves.toMatchObject({
    id: fixture.source.id,
    sha256: fixture.source.sha256,
    analysisPath: expect.any(String),
  });

  await expect(readFile(manifestPath)).resolves.toEqual(manifestBefore);
  await expect(readFile(dagPath)).resolves.toEqual(dagBefore);
  await expect(
    fixture.store.readSourceNarrationOverride(fixture.source.id),
  ).resolves.toBe("人工确认后的旁白。");
  await fixture.store.close();
});

test("a conflicting retained content-addressed Source is never overwritten", async () => {
  const fixture = await createSourceFixture();
  const originalCandidatePath = join(fixture.rootPath, "original-again.txt");
  const replacementPath = join(fixture.rootPath, "replacement.txt");
  await writeFile(originalCandidatePath, "第一段正文。\n", "utf8");
  await writeFile(replacementPath, "第二段正文。\n", "utf8");
  const replacement = await fixture.store.replaceSourceScript({
    sourceId: fixture.source.id,
    sourcePath: replacementPath,
    expectedSourceSha256: fixture.source.sha256,
  });
  const retainedPath = join(
    fixture.packagePath,
    fixture.source.relativePath,
  );
  await writeFile(retainedPath, "冲突的保留工件。\n", "utf8");
  const manifestPath = join(fixture.packagePath, "project.json");
  const manifestBefore = await readFile(manifestPath);

  await expect(
    fixture.store.replaceSourceScript({
      sourceId: fixture.source.id,
      sourcePath: originalCandidatePath,
      expectedSourceSha256: replacement.sha256,
    }),
  ).rejects.toMatchObject({ code: "source.replace_failed" });
  await expect(readFile(manifestPath)).resolves.toEqual(manifestBefore);
  await expect(readFile(retainedPath, "utf8")).resolves.toBe(
    "冲突的保留工件。\n",
  );
  await fixture.store.close();
});

test.each(["import", "replace"] as const)(
  "a DAG update failure compensates the committed Source %s manifest",
  async (operation) => {
    const fixture = await createSourceFixture();
    const candidatePath = join(fixture.rootPath, `${operation}-candidate.txt`);
    await writeFile(candidatePath, `${operation} candidate bytes\n`, "utf8");
    const manifestPath = join(fixture.packagePath, "project.json");
    const manifestBefore = await readFile(manifestPath);
    const restore = await replaceDirectoryWithSymlink(
      fixture.rootPath,
      fixture.packagePath,
      "dag",
    );

    try {
      const request =
        operation === "import"
          ? fixture.store.importSourceScript({
              sourcePath: candidatePath,
              expectedProjectRevision: fixture.store.inspect().revision,
            })
          : fixture.store.replaceSourceScript({
              sourceId: fixture.source.id,
              sourcePath: candidatePath,
              expectedSourceSha256: fixture.source.sha256,
            });
      await expect(request).rejects.toMatchObject({
        code:
          operation === "import"
            ? "source.import_failed"
            : "source.replace_failed",
      });
      await expect(readFile(manifestPath)).resolves.toEqual(manifestBefore);
      expect(fixture.store.inspect().revision).toBe(
        createHash("sha256").update(manifestBefore).digest("hex"),
      );
    } finally {
      await restore();
      await fixture.store.close();
    }
  },
);

test("a DAG invalidation failure rolls back a Script Editor Profile update", async () => {
  const fixture = await createSourceFixture();
  const profilesPath = join(fixture.packagePath, "agents/profiles.json");
  const profilesBefore = await readFile(profilesPath);
  const snapshot = await fixture.store.inspectAgentProfiles();
  const scriptEditor = snapshot.profiles.find(
    ({ role }) => role === "script_editor",
  )!;
  const restore = await replaceDirectoryWithSymlink(
    fixture.rootPath,
    fixture.packagePath,
    "dag",
  );

  try {
    await expect(
      fixture.store.updateAgentProfile(
        {
          ...scriptEditor,
          promptTemplate: `${scriptEditor.promptTemplate}\n保持说话节奏。`,
        },
        snapshot.revision,
      ),
    ).rejects.toMatchObject({ code: "agent.profiles_update_failed" });
    await expect(readFile(profilesPath)).resolves.toEqual(profilesBefore);
  } finally {
    await restore();
    await fixture.store.close();
  }
});

test("a Script Editor Profile update invalidates every Source in one DAG revision", async () => {
  const fixture = await createSourceFixture();
  const secondSourcePath = join(fixture.rootPath, "second-source.txt");
  await writeFile(secondSourcePath, "第二个剧本。\n", "utf8");
  const secondSource = await fixture.store.importSourceScript({
    sourcePath: secondSourcePath,
    expectedProjectRevision: fixture.store.inspect().revision,
  });
  const dagPath = join(fixture.packagePath, "dag/state.json");
  const dagBefore = JSON.parse(await readFile(dagPath, "utf8")) as {
    revision: number;
  };
  const snapshot = await fixture.store.inspectAgentProfiles();
  const scriptEditor = snapshot.profiles.find(
    ({ role }) => role === "script_editor",
  )!;

  await fixture.store.updateAgentProfile(
    {
      ...scriptEditor,
      promptTemplate: `${scriptEditor.promptTemplate}\n保持叙事节奏。`,
    },
    snapshot.revision,
  );

  const dagAfter = JSON.parse(await readFile(dagPath, "utf8")) as {
    revision: number;
    nodes: Array<{ scope: { sourceId?: string }; status: string }>;
  };
  expect(dagAfter.revision).toBe(dagBefore.revision + 1);
  for (const sourceId of [fixture.source.id, secondSource.id]) {
    expect(
      dagAfter.nodes.filter((node) => node.scope.sourceId === sourceId),
    ).toHaveLength(3);
    expect(
      dagAfter.nodes
        .filter((node) => node.scope.sourceId === sourceId)
        .every(({ status }) => status === "stale"),
    ).toBe(true);
  }
  await fixture.store.close();
});

test("opening repairs a Profile-first crash before exposing the Project", async () => {
  const fixture = await createSourceFixture({ withAnalysis: true });
  const dagPath = join(fixture.packagePath, "dag/state.json");
  const dagBefore = JSON.parse(await readFile(dagPath, "utf8")) as {
    revision: number;
    nodes: Array<{ status: string }>;
  };
  expect(dagBefore.nodes[0]?.status).toBe("succeeded");
  await fixture.store.close();

  const profilesPath = join(fixture.packagePath, "agents/profiles.json");
  const profiles = JSON.parse(await readFile(profilesPath, "utf8")) as {
    profiles: Array<{ role: string; promptTemplate: string }>;
  };
  const scriptEditor = profiles.profiles.find(
    ({ role }) => role === "script_editor",
  )!;
  scriptEditor.promptTemplate += "\n这是进程中断前已经提交的新配置。";
  await writeFile(profilesPath, `${JSON.stringify(profiles, null, 2)}\n`, "utf8");

  const reopened = new ProjectStore();
  await reopened.open(fixture.packagePath);
  const repairedDag = JSON.parse(await readFile(dagPath, "utf8")) as {
    revision: number;
    nodes: Array<{ status: string }>;
  };
  expect(repairedDag.revision).toBe(dagBefore.revision + 1);
  expect(repairedDag.nodes.every(({ status }) => status === "stale")).toBe(
    true,
  );
  await reopened.close();
});

test("a manifest write failure leaves the previously referenced analysis unchanged", async () => {
  const fixture = await createSourceFixture({ withAnalysis: true });
  const manifestPath = join(fixture.packagePath, "project.json");
  const manifestBefore = await readFile(manifestPath);
  const analysisPathBefore = await manifestAnalysisPath(fixture.packagePath);
  const analysisBefore = await readFile(
    join(fixture.packagePath, analysisPathBefore),
  );

  await chmod(fixture.packagePath, 0o555);
  try {
    await expect(
      fixture.store.persistSourceAnalysis(
        fixture.source.id,
        fixture.source.sha256,
        "a".repeat(64),
        "d".repeat(64),
        { sourceSha256: fixture.source.sha256, marker: "uncommitted-analysis" },
      ),
    ).rejects.toMatchObject({ code: "source.analysis_save_failed" });
  } finally {
    await chmod(fixture.packagePath, 0o755);
  }

  await expect(readFile(manifestPath)).resolves.toEqual(manifestBefore);
  await expect(
    readFile(join(fixture.packagePath, analysisPathBefore)),
  ).resolves.toEqual(analysisBefore);
  await expect(
    fixture.store.readSourceAnalysis(fixture.source.id),
  ).resolves.toMatchObject({
    marker: "original-analysis",
  });

  await fixture.store.close();
});

test("a malformed cached analysis becomes a miss and a valid rerun can replace it", async () => {
  const fixture = await createSourceFixture({ withAnalysis: true });
  const malformedPath = await manifestAnalysisPath(fixture.packagePath);
  await writeFile(
    join(fixture.packagePath, malformedPath),
    "{ malformed cached analysis",
    "utf8",
  );

  await expect(
    fixture.store.readSourceAnalysis(fixture.source.id),
  ).resolves.toBeNull();

  await fixture.store.persistSourceAnalysis(
    fixture.source.id,
    fixture.source.sha256,
    "a".repeat(64),
    "b".repeat(64),
    { sourceSha256: fixture.source.sha256, marker: "recovered-analysis" },
  );
  const recoveredPath = await manifestAnalysisPath(fixture.packagePath);

  expect(recoveredPath).not.toBe(malformedPath);
  await expect(
    readFile(join(fixture.packagePath, malformedPath), "utf8"),
  ).resolves.toBe("{ malformed cached analysis");
  await expect(
    fixture.store.readSourceAnalysis(fixture.source.id),
  ).resolves.toMatchObject({
    marker: "recovered-analysis",
  });

  await fixture.store.close();
});

test("narration override writes and reads reject a symlinked storage directory", async () => {
  const fixture = await createSourceFixture({ withAnalysis: true });
  let restore = await replaceDirectoryWithSymlink(
    fixture.rootPath,
    fixture.packagePath,
    "narration",
  );
  try {
    await expect(
      fixture.store.saveSourceNarration({
        sourceId: fixture.source.id,
        narrationText: "不应写入链接目录。",
        expectedProjectRevision: fixture.store.inspect().revision,
        expectedSourceSha256: fixture.source.sha256,
      }),
    ).rejects.toMatchObject({ code: "agent.project_symlink_forbidden" });
  } finally {
    await restore();
  }

  await fixture.store.saveSourceNarration({
    sourceId: fixture.source.id,
    narrationText: "保存后的可朗读内容。",
    expectedProjectRevision: fixture.store.inspect().revision,
    expectedSourceSha256: fixture.source.sha256,
  });
  restore = await replaceDirectoryWithSymlink(
    fixture.rootPath,
    fixture.packagePath,
    "narration",
  );
  try {
    await expect(
      fixture.store.readSourceNarrationOverride(fixture.source.id),
    ).rejects.toMatchObject({ code: "agent.project_symlink_forbidden" });
  } finally {
    await restore();
    await fixture.store.close();
  }
});

test("a narration DAG invalidation failure rolls back its manifest update", async () => {
  const fixture = await createSourceFixture({ withAnalysis: true });
  const manifestPath = join(fixture.packagePath, "project.json");
  const manifestBefore = await readFile(manifestPath);
  const restore = await replaceDirectoryWithSymlink(
    fixture.rootPath,
    fixture.packagePath,
    "dag",
  );

  try {
    await expect(
      fixture.store.saveSourceNarration({
        sourceId: fixture.source.id,
        narrationText: "不会部分提交的旁白。",
        expectedProjectRevision: fixture.store.inspect().revision,
        expectedSourceSha256: fixture.source.sha256,
      }),
    ).rejects.toMatchObject({ code: "source.narration_save_failed" });
    await expect(readFile(manifestPath)).resolves.toEqual(manifestBefore);
  } finally {
    await restore();
    await fixture.store.close();
  }
});

test("a narration override whose bytes no longer match its recorded checksum is rejected", async () => {
  const fixture = await createSourceFixture({ withAnalysis: true });
  await fixture.store.saveSourceNarration({
    sourceId: fixture.source.id,
    narrationText: "保存后的可朗读内容。",
    expectedProjectRevision: fixture.store.inspect().revision,
    expectedSourceSha256: fixture.source.sha256,
  });
  const manifest = JSON.parse(
    await readFile(join(fixture.packagePath, "project.json"), "utf8"),
  ) as {
    sources: Array<{ narrationOverridePath?: string }>;
  };
  const overridePath = manifest.sources[0]!.narrationOverridePath!;
  await writeFile(
    join(fixture.packagePath, overridePath),
    "被替换但未更新校验和的内容。",
    "utf8",
  );

  await expect(
    fixture.store.readSourceNarrationOverride(fixture.source.id),
  ).rejects.toMatchObject({ code: "source.narration_invalid" });

  await fixture.store.close();
});

test("a conflicting content-addressed narration override is never overwritten", async () => {
  const fixture = await createSourceFixture({ withAnalysis: true });
  const narrationText = "保存后的可朗读内容。";
  await fixture.store.saveSourceNarration({
    sourceId: fixture.source.id,
    narrationText,
    expectedProjectRevision: fixture.store.inspect().revision,
    expectedSourceSha256: fixture.source.sha256,
  });
  const manifestPath = join(fixture.packagePath, "project.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as {
    sources: Array<{ narrationOverridePath?: string }>;
  };
  const overridePath = join(
    fixture.packagePath,
    manifest.sources[0]!.narrationOverridePath!,
  );
  await writeFile(overridePath, "冲突的旁白工件。", "utf8");
  const manifestBefore = await readFile(manifestPath);

  await expect(
    fixture.store.saveSourceNarration({
      sourceId: fixture.source.id,
      narrationText,
      expectedProjectRevision: fixture.store.inspect().revision,
      expectedSourceSha256: fixture.source.sha256,
    }),
  ).rejects.toMatchObject({ code: "source.narration_save_failed" });
  await expect(readFile(manifestPath)).resolves.toEqual(manifestBefore);
  await expect(readFile(overridePath, "utf8")).resolves.toBe(
    "冲突的旁白工件。",
  );
  await fixture.store.close();
});

test("a valid-looking analysis whose bytes no longer match its path is rejected", async () => {
  const fixture = await createSourceFixture({ withAnalysis: true });
  const analysisPath = await manifestAnalysisPath(fixture.packagePath);
  await writeFile(
    join(fixture.packagePath, analysisPath),
    JSON.stringify({
      sourceSha256: fixture.source.sha256,
      marker: "tampered-but-valid-json",
    }),
    "utf8",
  );

  await expect(
    fixture.store.readSourceAnalysis(fixture.source.id),
  ).resolves.toBeNull();
  await expect(fixture.store.inspectSources()).resolves.toMatchObject({
    sources: [{ id: fixture.source.id, analysisStatus: "failed" }],
  });

  await fixture.store.close();
});

test("analysis persistence revalidates the immutable Source bytes before commit", async () => {
  const fixture = await createSourceFixture();
  try {
    const manifestBefore = await readFile(
      join(fixture.packagePath, "project.json"),
      "utf8",
    );
    await writeFile(
      join(fixture.packagePath, fixture.source.relativePath),
      "外部原位改写后的内容。\n",
      "utf8",
    );

    await expect(
      fixture.store.persistSourceAnalysis(
        fixture.source.id,
        fixture.source.sha256,
        "a".repeat(64),
        "b".repeat(64),
        { sourceSha256: fixture.source.sha256, marker: "must-not-commit" },
      ),
    ).rejects.toMatchObject({ code: "source.changed" });

    await expect(
      readFile(join(fixture.packagePath, "project.json"), "utf8"),
    ).resolves.toBe(manifestBefore);
  } finally {
    await fixture.store.close();
  }
});

test.each([
  ["load", "package"],
  ["load", "sources"],
  ["load", "analysis"],
  ["read", "package"],
  ["read", "sources"],
  ["read", "analysis"],
  ["status", "package"],
  ["status", "sources"],
  ["status", "analysis"],
  ["persist", "package"],
  ["persist", "sources"],
  ["persist", "analysis"],
] as const)(
  "%s rejects a %s directory symlink in Source storage",
  async (operation, symlinkedDirectory) => {
    const fixture = await createSourceFixture({ withAnalysis: true });
    const restore = await replaceDirectoryWithSymlink(
      fixture.rootPath,
      fixture.packagePath,
      symlinkedDirectory,
    );

    try {
      const request =
        operation === "load"
          ? fixture.store.loadSourceScript(fixture.source.id)
          : operation === "read"
            ? fixture.store.readSourceAnalysis(fixture.source.id)
            : operation === "status"
              ? fixture.store.inspectSources()
              : fixture.store.persistSourceAnalysis(
                  fixture.source.id,
                  fixture.source.sha256,
                  "a".repeat(64),
                  "c".repeat(64),
                  {
                    sourceSha256: fixture.source.sha256,
                    marker: "must-not-cross-symlink",
                  },
                );
      await expect(request).rejects.toMatchObject({
        code: "agent.project_symlink_forbidden",
      });
    } finally {
      await restore();
      await fixture.store.close();
    }
  },
);

async function createSourceFixture(
  options: { withAnalysis?: boolean } = {},
): Promise<{
  rootPath: string;
  packagePath: string;
  store: ProjectStore;
  source: Awaited<ReturnType<ProjectStore["importSourceScript"]>>;
}> {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-store-safety-"));
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "安全边界.staticcomic");
  const sourcePath = join(rootPath, "source.txt");
  await writeFile(sourcePath, "第一段正文。\n", "utf8");
  const store = new ProjectStore();
  const project = await store.create({
    packagePath,
    title: "安全边界",
    primaryAspectRatio: "9:16",
  });
  const source = await store.importSourceScript({
    sourcePath,
    expectedProjectRevision: project.revision,
  });
  if (options.withAnalysis) {
    const configuration = await store.inspectScriptEditorExecutionProfile();
    const artifact = await store.persistSourceAnalysis(
      source.id,
      source.sha256,
      configuration.configurationKey,
      "b".repeat(64),
      { sourceSha256: source.sha256, marker: "original-analysis" },
    );
    await store.markSourceAnalysisSucceeded(
      source.id,
      {
        source_sha256: source.sha256,
        agent_profile_sha256: "1".repeat(64),
        output_schema_sha256: "2".repeat(64),
        runtime_execution_fingerprint: "3".repeat(64),
        contract_version: "4".repeat(64),
      },
      artifact,
    );
  }
  return { rootPath, packagePath, store, source };
}

async function replaceDirectoryWithSymlink(
  rootPath: string,
  packagePath: string,
  target: "package" | "sources" | "analysis" | "narration" | "dag",
): Promise<() => Promise<void>> {
  const originalPath =
    target === "package"
      ? packagePath
      : target === "sources"
        ? join(packagePath, "sources")
        : target === "analysis"
          ? join(packagePath, "sources/analysis")
          : target === "narration"
            ? join(packagePath, "sources/narration")
            : join(packagePath, "dag");
  const backingPath = join(rootPath, `symlink-backing-${target}`);
  await rename(originalPath, backingPath);
  await symlink(backingPath, originalPath, "dir");
  return async () => {
    await unlink(originalPath);
    await rename(backingPath, originalPath);
  };
}

async function manifestAnalysisPath(packagePath: string): Promise<string> {
  const manifest = JSON.parse(
    await readFile(join(packagePath, "project.json"), "utf8"),
  ) as { sources: Array<{ analysisPath?: string }> };
  const analysisPath = manifest.sources[0]?.analysisPath;
  if (analysisPath === undefined) {
    throw new Error("fixture manifest has no analysis path");
  }
  return analysisPath;
}
