import { createHash } from "node:crypto";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join } from "node:path";

import { afterEach, expect, test } from "vitest";

import { ProjectBatchAgentRuntimeResolver } from "../../src/main/project-batch-agent-runtime-resolver";
import { ProjectStore } from "../../src/project-store/project-store";
import type { BatchAgentProjectIdentity } from "../../src/agents/batch-agent-runner";
import { LocalBatchAgentRunner } from "../../src/agents/local-batch-agent-runner";

const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryRoots
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

test("the Project batch resolver produces an allowlisted local runtime without persisting host authority", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-batch-resolver-"),
  );
  temporaryRoots.push(rootPath);
  const requestedProjectPath = join(rootPath, "resolver.staticcomic");
  const projectStore = new ProjectStore();
  const openProject = await projectStore.create({
    packagePath: requestedProjectPath,
    title: "批处理解析",
    primaryAspectRatio: "9:16",
  });
  const projectPath = openProject.packagePath;
  const expectedProjectIdentity = await readProjectIdentity(projectPath);

  let synchronized = 0;
  let executablePath = process.execPath;
  const resolver = new ProjectBatchAgentRuntimeResolver({
    homePath: rootPath,
    pathValue: "/usr/bin:/bin",
    synchronizeCliInstallations: async () => {
      synchronized += 1;
    },
    installationStore: {
      async list() {
        return [
          {
            installationId: "cli_installation_codex_default",
            kind: "codex" as const,
            executablePath,
            version: "1.2.3",
            capabilities: [
              "production_batch_v1" as const,
              "batch_jsonl" as const,
              "output_schema" as const,
              "model_selection" as const,
            ],
          },
        ];
      },
    },
  });

  const runtime = await resolver.resolve({
    profileId: "agent_profile_script_editor",
    projectPath,
    expectedProjectIdentity,
  });

  expect(synchronized).toBe(1);
  expect(runtime).toMatchObject({
    protocol: "codex",
    executablePath: process.execPath,
    identity: {
      kind: "codex",
      installationId: "cli_installation_codex_default",
      version: "1.2.3",
      model: "provider_default",
      adapterVersion: "staticcomic-batch/v8",
      legacyArtifactResume: {
        priorAdapterVersions: ["staticcomic-batch/v7"],
      },
    },
    filesystem: "stage_workspace_write",
    secretValues: [],
    timeoutMs: 600_000,
  });
  expect(runtime.identity.executionFingerprint).toMatch(/^[a-f0-9]{64}$/u);
  expect(runtime.outputSchemaPath).toBe(
    join(projectPath, "agents/schemas/script-analysis.schema.json"),
  );
  expect(runtime.skillDirectories).toEqual([
    join(projectPath, "agents/skills/staticcomic-script-editor"),
  ]);
  expect(runtime.skillBindings).toEqual([
    {
      id: "staticcomic-script-editor",
      sha256: expect.stringMatching(/^[a-f0-9]{64}$/u),
      invocation: "explicit",
    },
  ]);
  expect(runtime.skillBindings?.map(({ id }) => id)).toEqual(
    runtime.skillDirectories?.map((path) => basename(path)),
  );
  expect(runtime.environment).toEqual({
    HOME: rootPath,
    LANG: "C.UTF-8",
    LC_ALL: "C.UTF-8",
    NO_COLOR: "1",
    PATH: [
      dirname(process.execPath),
      "/usr/bin",
      "/bin",
      "/opt/homebrew/bin",
      "/usr/local/bin",
      "/usr/sbin",
      "/sbin",
    ].join(delimiter),
  });
  expect(JSON.stringify(runtime)).not.toContain("secret_slot");

  const replacementExecutablePath = join(rootPath, "replacement-codex");
  await writeFile(replacementExecutablePath, "#!/bin/sh\nexit 0\n", "utf8");
  await chmod(replacementExecutablePath, 0o700);
  executablePath = replacementExecutablePath;
  const changedExecutableRuntime = await resolver.resolve({
    profileId: "agent_profile_script_editor",
    projectPath,
    expectedProjectIdentity,
  });
  expect(changedExecutableRuntime.identity.executionFingerprint).not.toBe(
    runtime.identity.executionFingerprint,
  );

  const profileSnapshot = await projectStore.inspectAgentProfiles();
  const scriptEditor = profileSnapshot.profiles.find(
    ({ id }) => id === "agent_profile_script_editor",
  )!;
  await projectStore.updateAgentProfile(
    {
      ...scriptEditor,
      promptTemplate: `${scriptEditor.promptTemplate}\n只保留可朗读正文。`,
    },
    profileSnapshot.revision,
  );
  const changedRuntime = await resolver.resolve({
    profileId: "agent_profile_script_editor",
    projectPath,
    expectedProjectIdentity,
  });
  expect(changedRuntime.identity.executionFingerprint).not.toBe(
    runtime.identity.executionFingerprint,
  );
  expect(synchronized).toBe(3);

  await projectStore.close();
});

test("a provider-default runtime keeps its identity across application restarts", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-provider-default-reopen-"),
  );
  temporaryRoots.push(rootPath);
  const projectStore = new ProjectStore();
  const openProject = await projectStore.create({
    packagePath: join(rootPath, "provider-default-reopen.staticcomic"),
    title: "默认模型重开",
    primaryAspectRatio: "9:16",
  });
  const request = {
    profileId: "agent_profile_script_editor",
    projectPath: openProject.packagePath,
    expectedProjectIdentity: await readProjectIdentity(openProject.packagePath),
  };

  const beforeRestart = await productionResolver(
    rootPath,
    process.execPath,
  ).resolve(request);
  const afterRestart = await productionResolver(
    rootPath,
    process.execPath,
  ).resolve(request);

  expect(afterRestart).toMatchObject({
    identity: {
      kind: "codex",
      model: "provider_default",
      executionFingerprint: beforeRestart.identity.executionFingerprint,
    },
  });

  await projectStore.close();
});

test("the production batch runner starts an env-node Codex entry with a GUI system PATH", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-gui-codex-path-"),
  );
  temporaryRoots.push(rootPath);
  const executablePath = join(rootPath, "fake-codex");
  await writeFile(
    executablePath,
    [
      "#!/usr/bin/env node",
      'const { writeFileSync } = require("node:fs");',
      'const outputIndex = process.argv.indexOf("--output-last-message");',
      "if (outputIndex < 0 || process.argv[outputIndex + 1] === undefined) process.exit(2);",
      'process.stdout.write(`${JSON.stringify({ type: "turn.completed" })}\\n`);',
      'writeFileSync(process.argv[outputIndex + 1], JSON.stringify({}), "utf8");',
      "",
    ].join("\n"),
    "utf8",
  );
  await chmod(executablePath, 0o700);

  const projectStore = new ProjectStore();
  const openProject = await projectStore.create({
    packagePath: join(rootPath, "gui-path.staticcomic"),
    title: "图形启动环境",
    primaryAspectRatio: "9:16",
  });
  const projectPath = openProject.packagePath;
  const expectedProjectIdentity = await readProjectIdentity(projectPath);
  const runner = new LocalBatchAgentRunner(
    productionResolver(rootPath, executablePath),
  );
  const expectedRuntimeIdentity = await runner.resolve({
    profileId: "agent_profile_script_editor",
    projectPath,
    expectedProjectIdentity,
  });
  const outputSchemaBytes = await readFile(
    join(projectPath, "agents/schemas/script-analysis.schema.json"),
  );

  await expect(
    runner.run({
      runId: "agent_run_gui_path_fixture",
      expectedOutputSchemaSha256: createHash("sha256")
        .update(outputSchemaBytes)
        .digest("hex"),
      expectedRuntimeIdentity,
      profileId: "agent_profile_script_editor",
      projectPath,
      expectedProjectIdentity,
      source: {
        id: "source_gui_path_fixture",
        relativePath: "sources/source_gui_path_fixture.txt",
        originalFilename: "source.txt",
        sha256: "a".repeat(64),
        importedAt: "2026-07-31T00:00:00.000Z",
        analysisStatus: "ready",
      },
      sourceText: "他走进了雨里。",
      structure: {
        sections: [
          {
            id: "section_1",
            kind: "body",
            heading: "",
            headingNarrated: false,
            content: "他走进了雨里。",
            sourceSpan: { startCharacter: 0, endCharacter: 7 },
          },
        ],
        narrationText: "他走进了雨里。",
      },
    }),
  ).resolves.toEqual({ structuredOutput: {} });

  await projectStore.close();
});

test("the production batch runner resolves the default Character Designer Profile", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-character-resolver-"),
  );
  temporaryRoots.push(rootPath);
  const requestedProjectPath = join(rootPath, "characters.staticcomic");
  const projectStore = new ProjectStore();
  const openProject = await projectStore.create({
    packagePath: requestedProjectPath,
    title: "主角设计",
    primaryAspectRatio: "9:16",
  });
  const projectPath = openProject.packagePath;
  const expectedProjectIdentity = await readProjectIdentity(projectPath);
  const runner = new LocalBatchAgentRunner(
    productionResolver(rootPath, process.execPath),
  );

  const runtime = await runner.resolve({
    profileId: "agent_profile_character_designer",
    projectPath,
    expectedProjectIdentity,
  });

  expect(runtime).toMatchObject({
    kind: "codex",
    installationId: "cli_installation_codex_default",
    model: "provider_default",
  });
  expect(runtime.executionFingerprint).toMatch(/^[a-f0-9]{64}$/u);

  await projectStore.close();
});

test("the production batch runner resolves the default Storyboard production Profiles", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-storyboard-roles-"),
  );
  temporaryRoots.push(rootPath);
  const projectStore = new ProjectStore();
  const openProject = await projectStore.create({
    packagePath: join(rootPath, "storyboard-roles.staticcomic"),
    title: "分镜角色",
    primaryAspectRatio: "9:16",
  });
  const runner = new LocalBatchAgentRunner(
    productionResolver(rootPath, process.execPath),
  );

  const expectedProjectIdentity = await readProjectIdentity(
    openProject.packagePath,
  );

  for (const profileId of [
    "agent_profile_storyboard_director",
    "agent_profile_prompt_writer",
  ]) {
    await expect(
      runner.resolve({
        profileId,
        projectPath: openProject.packagePath,
        expectedProjectIdentity,
      }),
    ).resolves.toMatchObject({
      kind: "codex",
      installationId: "cli_installation_codex_default",
      model: "provider_default",
    });
  }

  await projectStore.close();
});

test("the production batch runner rejects an interactive Character Designer Profile", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-character-mode-"),
  );
  temporaryRoots.push(rootPath);
  const projectStore = new ProjectStore();
  const openProject = await projectStore.create({
    packagePath: join(rootPath, "interactive-character.staticcomic"),
    title: "交互角色",
    primaryAspectRatio: "9:16",
  });
  const profiles = await projectStore.inspectAgentProfiles();
  const characterDesigner = profiles.profiles.find(
    ({ id }) => id === "agent_profile_character_designer",
  )!;
  await projectStore.updateAgentProfile(
    {
      ...characterDesigner,
      runner: {
        ...characterDesigner.runner,
        mode: "interactive",
      },
    },
    profiles.revision,
  );
  const runner = new LocalBatchAgentRunner(
    productionResolver(rootPath, process.execPath),
  );

  await expect(
    runner.resolve({
      profileId: "agent_profile_character_designer",
      projectPath: openProject.packagePath,
      expectedProjectIdentity: await readProjectIdentity(
        openProject.packagePath,
      ),
    }),
  ).rejects.toMatchObject({
    code: "agent.batch_configuration_invalid",
    retryable: false,
  });

  await projectStore.close();
});

test("a console-only Kimi installation fails with the production-admission problem", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-kimi-sandbox-"));
  temporaryRoots.push(rootPath);
  const requestedProjectPath = join(rootPath, "kimi.staticcomic");
  const projectStore = new ProjectStore();
  const openProject = await projectStore.create({
    packagePath: requestedProjectPath,
    title: "Kimi 隔离",
    primaryAspectRatio: "9:16",
  });
  const projectPath = openProject.packagePath;
  const expectedProjectIdentity = await readProjectIdentity(projectPath);
  const snapshot = await projectStore.inspectAgentProfiles();
  const scriptEditor = snapshot.profiles.find(
    ({ id }) => id === "agent_profile_script_editor",
  )!;
  await projectStore.updateAgentProfile(
    {
      ...scriptEditor,
      runner: {
        ...scriptEditor.runner,
        kind: "kimi",
        installationId: "cli_installation_kimi_default",
        structuredOutput: "stream_json",
      },
    },
    snapshot.revision,
  );
  const resolver = new ProjectBatchAgentRuntimeResolver({
    homePath: rootPath,
    pathValue: "/usr/bin:/bin",
    synchronizeCliInstallations: async () => undefined,
    installationStore: {
      async list() {
        return [
          {
            installationId: "cli_installation_kimi_default",
            kind: "kimi" as const,
            executablePath: process.execPath,
            version: "1.2.3",
            capabilities: [
              "stream_json" as const,
              "model_selection" as const,
              "skill_directories" as const,
            ],
          },
        ];
      },
    },
  });

  await expect(
    resolver.resolve({
      profileId: "agent_profile_script_editor",
      projectPath,
      expectedProjectIdentity,
    }),
  ).rejects.toMatchObject({
    code: "agent.cli_production_unavailable",
    retryable: false,
  });

  await projectStore.close();
});

test("an imported legacy custom Profile fails with the production-admission problem before batch configuration", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-custom-profile-"),
  );
  temporaryRoots.push(rootPath);
  const projectStore = new ProjectStore();
  const openProject = await projectStore.create({
    packagePath: join(rootPath, "custom-profile.staticcomic"),
    title: "旧版自定义 Agent",
    primaryAspectRatio: "9:16",
  });
  const snapshot = await projectStore.inspectAgentProfiles();
  const scriptEditor = snapshot.profiles.find(
    ({ id }) => id === "agent_profile_script_editor",
  )!;
  await projectStore.updateAgentProfile(
    {
      ...scriptEditor,
      runner: {
        kind: "custom",
        installationId: "cli_installation_custom_legacy",
        mode: "interactive",
        workingDirectoryPolicy: "project_root",
        structuredOutput: "none",
        sessionResume: false,
      },
    },
    snapshot.revision,
  );
  const resolver = new ProjectBatchAgentRuntimeResolver({
    homePath: rootPath,
    pathValue: "/usr/bin:/bin",
    synchronizeCliInstallations: async () => undefined,
    installationStore: {
      async list() {
        return [
          {
            installationId: "cli_installation_custom_legacy",
            kind: "custom" as const,
            executablePath: process.execPath,
            version: "1.0.0",
            capabilities: ["interactive" as const],
          },
        ];
      },
    },
  });

  await expect(
    resolver.resolve({
      profileId: "agent_profile_script_editor",
      projectPath: openProject.packagePath,
      expectedProjectIdentity: await readProjectIdentity(
        openProject.packagePath,
      ),
    }),
  ).rejects.toMatchObject({
    code: "agent.cli_production_unavailable",
    retryable: false,
  });

  await projectStore.close();
});

test("production admission is refreshed before every batch resolve", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-admission-refresh-"),
  );
  temporaryRoots.push(rootPath);
  const projectStore = new ProjectStore();
  const openProject = await projectStore.create({
    packagePath: join(rootPath, "admission-refresh.staticcomic"),
    title: "刷新生产准入",
    primaryAspectRatio: "9:16",
  });
  const expectedProjectIdentity = await readProjectIdentity(
    openProject.packagePath,
  );
  await projectStore.close();

  let probeAllowsProduction = true;
  let registryAllowsProduction = false;
  let synchronized = 0;
  const resolver = new ProjectBatchAgentRuntimeResolver({
    homePath: rootPath,
    pathValue: "/usr/bin:/bin",
    synchronizeCliInstallations: async () => {
      synchronized += 1;
      registryAllowsProduction = probeAllowsProduction;
    },
    installationStore: {
      async list() {
        return [
          {
            installationId: "cli_installation_codex_default",
            kind: "codex" as const,
            executablePath: process.execPath,
            version: "1.2.3",
            capabilities: registryAllowsProduction
              ? [
                  "production_batch_v1" as const,
                  "batch_jsonl" as const,
                  "output_schema" as const,
                  "model_selection" as const,
                ]
              : [
                  "batch_jsonl" as const,
                  "output_schema" as const,
                  "model_selection" as const,
                ],
          },
        ];
      },
    },
  });

  await expect(
    resolver.resolve({
      profileId: "agent_profile_script_editor",
      projectPath: openProject.packagePath,
      expectedProjectIdentity,
    }),
  ).resolves.toMatchObject({ protocol: "codex" });

  probeAllowsProduction = false;
  await expect(
    resolver.resolve({
      profileId: "agent_profile_script_editor",
      projectPath: openProject.packagePath,
      expectedProjectIdentity,
    }),
  ).rejects.toMatchObject({
    code: "agent.cli_production_unavailable",
    retryable: false,
  });
  expect(synchronized).toBe(2);
});

test("a portable Profile whose local installation is missing fails with the production-admission problem", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-missing-cli-"));
  temporaryRoots.push(rootPath);
  const projectStore = new ProjectStore();
  const openProject = await projectStore.create({
    packagePath: join(rootPath, "missing-cli.staticcomic"),
    title: "缺少生产 Agent",
    primaryAspectRatio: "9:16",
  });

  await expect(
    identityCheckingResolver(rootPath).resolve({
      profileId: "agent_profile_script_editor",
      projectPath: openProject.packagePath,
      expectedProjectIdentity: await readProjectIdentity(
        openProject.packagePath,
      ),
    }),
  ).rejects.toMatchObject({
    code: "agent.cli_production_unavailable",
    retryable: false,
  });

  await projectStore.close();
});

test("the Project batch resolver rejects a Project root replaced at the same path", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-root-identity-"));
  temporaryRoots.push(rootPath);
  const requestedProjectPath = join(rootPath, "replaced.staticcomic");
  const movedProjectPath = join(rootPath, "original.staticcomic");
  const projectStore = new ProjectStore();
  const openProject = await projectStore.create({
    packagePath: requestedProjectPath,
    title: "物理身份",
    primaryAspectRatio: "9:16",
  });
  const projectPath = openProject.packagePath;
  const expectedProjectIdentity = await readProjectIdentity(projectPath);
  await projectStore.close();
  await rename(projectPath, movedProjectPath);
  await mkdir(projectPath);

  await expect(
    identityCheckingResolver(rootPath).resolve({
      profileId: "agent_profile_script_editor",
      projectPath,
      expectedProjectIdentity,
    }),
  ).rejects.toMatchObject({
    code: "agent.batch_configuration_invalid",
    retryable: false,
  });
});

test("the Project batch resolver rejects a changed Project ID at the same physical root", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-id-identity-"));
  temporaryRoots.push(rootPath);
  const requestedProjectPath = join(rootPath, "changed-id.staticcomic");
  const projectStore = new ProjectStore();
  const openProject = await projectStore.create({
    packagePath: requestedProjectPath,
    title: "Project ID",
    primaryAspectRatio: "9:16",
  });
  const projectPath = openProject.packagePath;
  const expectedProjectIdentity = await readProjectIdentity(projectPath);
  await projectStore.close();
  const projectDocumentPath = join(projectPath, "project.json");
  const projectDocument = JSON.parse(
    await readFile(projectDocumentPath, "utf8"),
  ) as Record<string, unknown>;
  projectDocument.id = "project_replaced_identity";
  await writeFile(projectDocumentPath, JSON.stringify(projectDocument), "utf8");

  await expect(
    identityCheckingResolver(rootPath).resolve({
      profileId: "agent_profile_script_editor",
      projectPath,
      expectedProjectIdentity,
    }),
  ).rejects.toMatchObject({
    code: "agent.batch_configuration_invalid",
    retryable: false,
  });
});

test("the Project batch resolver rejects a newer format before synchronizing Providers", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-read-only-provider-"),
  );
  temporaryRoots.push(rootPath);
  const projectStore = new ProjectStore();
  const openProject = await projectStore.create({
    packagePath: join(rootPath, "future.staticcomic"),
    title: "只读 Provider",
    primaryAspectRatio: "9:16",
  });
  const expectedProjectIdentity = {
    ...(await readProjectIdentity(openProject.packagePath)),
    schemaVersion: 3,
  };
  let synchronized = 0;
  let listed = 0;
  const resolver = new ProjectBatchAgentRuntimeResolver({
    homePath: rootPath,
    pathValue: "/usr/bin:/bin",
    synchronizeCliInstallations: async () => {
      synchronized += 1;
    },
    installationStore: {
      async list() {
        listed += 1;
        return [];
      },
    },
  });

  await expect(
    resolver.resolve({
      profileId: "agent_profile_script_editor",
      projectPath: openProject.packagePath,
      expectedProjectIdentity,
    }),
  ).rejects.toMatchObject({
    code: "agent.batch_configuration_invalid",
    retryable: false,
  });
  expect(synchronized).toBe(0);
  expect(listed).toBe(0);

  await projectStore.close();
});

async function readProjectIdentity(
  packagePath: string,
): Promise<BatchAgentProjectIdentity> {
  const [metadata, projectText] = await Promise.all([
    lstat(packagePath, { bigint: true }),
    readFile(join(packagePath, "project.json"), "utf8"),
  ]);
  const project = JSON.parse(projectText) as { id: string };
  return {
    schemaVersion: 2,
    projectId: project.id,
    packagePath,
    device: metadata.dev.toString(),
    inode: metadata.ino.toString(),
  };
}

function identityCheckingResolver(rootPath: string) {
  return new ProjectBatchAgentRuntimeResolver({
    homePath: rootPath,
    pathValue: "/usr/bin:/bin",
    synchronizeCliInstallations: async () => undefined,
    installationStore: {
      async list() {
        return [];
      },
    },
  });
}

function productionResolver(rootPath: string, executablePath: string) {
  return new ProjectBatchAgentRuntimeResolver({
    homePath: rootPath,
    pathValue: "/usr/bin:/bin",
    synchronizeCliInstallations: async () => undefined,
    installationStore: {
      async list() {
        return [
          {
            installationId: "cli_installation_codex_default",
            kind: "codex" as const,
            executablePath,
            version: "1.2.3",
            capabilities: [
              "production_batch_v1" as const,
              "batch_jsonl" as const,
              "output_schema" as const,
              "model_selection" as const,
            ],
          },
        ];
      },
    },
  });
}
