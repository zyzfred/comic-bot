import {
  access,
  chmod,
  copyFile,
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rm,
  stat,
  symlink,
  writeFile
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, test } from "vitest";

import {
  CliInstallationStore,
  type CliInstallationRecord
} from "../../src/agents/cli-installation-store";
import type { DiscoveredCliCapability } from "../../src/agents/cli-discovery";

const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryRoots.splice(0).map((path) =>
      rm(path, { recursive: true, force: true })
    )
  );
});

test("built-in CLI Installations persist only in Application Support with private permissions", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-cli-store-"));
  temporaryRoots.push(rootPath);
  const applicationSupportPath = join(rootPath, "Application Support");
  const store = new CliInstallationStore(applicationSupportPath);
  const discoveries: DiscoveredCliCapability[] = [
    {
      kind: "codex",
      status: "available",
      executable: "/opt/homebrew/bin/codex",
      version: "0.144.1"
    },
    {
      kind: "kimi",
      status: "available",
      executable: "/Users/creator/.kimi-code/bin/kimi",
      version: "0.21.1"
    }
  ];

  const installations = await store.syncBuiltIn(discoveries);

  expect(installations.map(withoutInstallationId)).toEqual([
    {
      kind: "codex",
      executablePath: "/opt/homebrew/bin/codex",
      version: "0.144.1",
      capabilities: [
        "production_batch_v1",
        "batch_jsonl",
        "output_schema",
        "model_selection",
        "interactive"
      ]
    },
    {
      kind: "kimi",
      executablePath: "/Users/creator/.kimi-code/bin/kimi",
      version: "0.21.1",
      capabilities: [
        "stream_json",
        "model_selection",
        "skill_directories",
        "interactive"
      ]
    }
  ]);
  expect(installations.map(({ installationId }) => installationId)).toEqual([
    "cli_installation_codex_default",
    "cli_installation_kimi_default"
  ]);

  const registryDirectory = join(applicationSupportPath, "cli-installations");
  const registryPath = join(registryDirectory, "registry.json");
  const persisted = JSON.parse(await readFile(registryPath, "utf8")) as {
    schemaVersion: number;
    installations: CliInstallationRecord[];
  };
  expect(persisted).toEqual({ schemaVersion: 1, installations });
  expect((await stat(registryDirectory)).mode & 0o777).toBe(0o700);
  expect((await stat(registryPath)).mode & 0o777).toBe(0o600);
  expect(await new CliInstallationStore(applicationSupportPath).list()).toEqual(
    installations
  );
});

test("rediscovering the same built-in executable preserves its Installation ID", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-cli-store-"));
  temporaryRoots.push(rootPath);
  const store = new CliInstallationStore(join(rootPath, "Application Support"));
  const initial = await store.syncBuiltIn([
    {
      kind: "codex",
      status: "available",
      executable: "/opt/homebrew/bin/codex",
      version: "0.144.1"
    }
  ]);

  const refreshed = await store.syncBuiltIn([
    {
      kind: "codex",
      status: "available",
      executable: "/opt/homebrew/bin/codex",
      version: "0.145.0"
    }
  ]);

  expect(refreshed).toEqual([
    {
      ...initial[0],
      version: "0.145.0"
    }
  ]);
});

test("unavailable built-ins remain projections outside the registry", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-cli-store-"));
  temporaryRoots.push(rootPath);
  const store = new CliInstallationStore(join(rootPath, "Application Support"));
  await store.syncBuiltIn([
    {
      kind: "codex",
      status: "available",
      executable: "/opt/homebrew/bin/codex",
      version: "0.144.1"
    }
  ]);

  const installations = await store.syncBuiltIn([
    {
      kind: "codex",
      status: "needs_check",
      executable: "/opt/homebrew/bin/codex",
      version: "0.144.1"
    },
    {
      kind: "kimi",
      status: "not_found",
      executable: null,
      version: null
    }
  ]);

  expect(installations).toEqual([]);
  expect(await store.list()).toEqual([]);
});

test("a chosen custom executable is probed and stored outside the Project", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-cli-store-"));
  temporaryRoots.push(rootPath);
  const applicationSupportPath = join(rootPath, "Application Support");
  const projectPath = join(rootPath, "Portable Project");
  const executableDirectory = join(rootPath, "custom cli; no shell");
  await Promise.all([mkdir(projectPath), mkdir(executableDirectory)]);
  const executablePath = await installFixture(executableDirectory, "assistant");
  const store = new CliInstallationStore(applicationSupportPath);

  const installation = await store.addCustom({
    executablePath,
    capabilities: ["model_selection", "interactive"]
  });

  expect(installation).toEqual({
    installationId: expect.stringMatching(
      /^cli_installation_[A-Za-z0-9_-]+$/u
    ),
    kind: "custom",
    executablePath,
    version: "1.2.3",
    capabilities: ["model_selection", "interactive"]
  });
  expect(await store.list()).toEqual([installation]);
  expect(await readdir(projectPath)).toEqual([]);
});

test("a custom CLI cannot self-assert production batch admission", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-cli-store-"));
  temporaryRoots.push(rootPath);
  const store = new CliInstallationStore(join(rootPath, "Application Support"));

  await expect(
    store.addCustom({
      executablePath: join(rootPath, "missing-custom-cli"),
      capabilities: ["interactive", "production_batch_v1"]
    })
  ).rejects.toMatchObject({
    code: "cli.installation_capabilities_invalid"
  });
});

test("replacing a custom CLI cannot self-assert production batch admission", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-cli-store-"));
  temporaryRoots.push(rootPath);
  const executableDirectory = join(rootPath, "custom-cli");
  await mkdir(executableDirectory);
  const executablePath = await installFixture(
    executableDirectory,
    "assistant",
  );
  const store = new CliInstallationStore(join(rootPath, "Application Support"));
  const original = await store.addCustom({
    executablePath,
    capabilities: ["interactive"],
  });

  await expect(
    store.replaceCustom(original.installationId, {
      executablePath: join(rootPath, "missing-custom-cli"),
      capabilities: ["interactive", "production_batch_v1"],
    }),
  ).rejects.toMatchObject({
    code: "cli.installation_capabilities_invalid",
  });
  await expect(store.list()).resolves.toEqual([original]);
});

test("custom executable selection rejects relative, directory, and non-executable paths", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-cli-store-"));
  temporaryRoots.push(rootPath);
  const applicationSupportPath = join(rootPath, "Application Support");
  const directoryPath = join(rootPath, "not-a-file");
  const fixtureDirectory = join(rootPath, "not-executable");
  await Promise.all([mkdir(directoryPath), mkdir(fixtureDirectory)]);
  const nonExecutablePath = await installFixture(
    fixtureDirectory,
    "assistant"
  );
  await chmod(nonExecutablePath, 0o600);
  const store = new CliInstallationStore(applicationSupportPath);

  for (const executablePath of [
    "relative/assistant",
    directoryPath,
    nonExecutablePath
  ]) {
    await expect(
      store.addCustom({ executablePath, capabilities: [] })
    ).rejects.toMatchObject({
      code: "cli.installation_executable_invalid"
    });
  }
  expect(await store.list()).toEqual([]);
});

test("custom version probes discard failed and excessive output", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-cli-store-"));
  temporaryRoots.push(rootPath);
  const store = new CliInstallationStore(join(rootPath, "Application Support"));

  for (const mode of ["failed-version", "combined-output-limit"]) {
    const executableDirectory = join(rootPath, mode);
    await mkdir(executableDirectory);
    const executablePath = await installFixture(
      executableDirectory,
      "assistant"
    );
    const startedAt = Date.now();
    let problem: unknown;
    try {
      await store.addCustom({ executablePath, capabilities: [] });
    } catch (error) {
      problem = error;
    }
    expect(problem).toMatchObject({ code: "cli.installation_probe_failed" });
    expect(Date.now() - startedAt).toBeLessThan(3_000);
    expect(String(problem)).not.toContain("PRIVATE_DIAGNOSTIC");
    if (mode === "combined-output-limit") {
      await expectProbeDescendantGone(executableDirectory);
    }
  }
  expect(await store.list()).toEqual([]);
});

test(
  "a hanging custom version probe is killed at the time bound",
  async () => {
    const rootPath = await mkdtemp(join(tmpdir(), "static-comic-cli-store-"));
    temporaryRoots.push(rootPath);
    const executableDirectory = join(rootPath, "version-timeout");
    await mkdir(executableDirectory);
    const executablePath = await installFixture(
      executableDirectory,
      "assistant"
    );
    const store = new CliInstallationStore(
      join(rootPath, "Application Support")
    );
    const startedAt = Date.now();
    let problem: unknown;

    try {
      await store.addCustom({ executablePath, capabilities: [] });
    } catch (error) {
      problem = error;
    }

    expect(problem).toMatchObject({ code: "cli.installation_probe_failed" });
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(4_500);
    expect(Date.now() - startedAt).toBeLessThan(7_000);
    expect(String(problem)).not.toContain("TIMEOUT_PRIVATE_DIAGNOSTIC");
    await expectProbeDescendantGone(executableDirectory);
    expect(await store.list()).toEqual([]);
  },
  10_000
);

test("replacing a custom executable revokes the old Installation ID", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-cli-store-"));
  temporaryRoots.push(rootPath);
  const firstDirectory = join(rootPath, "first-custom-cli");
  const replacementDirectory = join(rootPath, "replacement-custom-cli");
  await Promise.all([mkdir(firstDirectory), mkdir(replacementDirectory)]);
  const firstExecutablePath = await installFixture(
    firstDirectory,
    "assistant"
  );
  const replacementExecutablePath = await installFixture(
    replacementDirectory,
    "assistant"
  );
  const store = new CliInstallationStore(join(rootPath, "Application Support"));
  const original = await store.addCustom({
    executablePath: firstExecutablePath,
    capabilities: []
  });

  const replacement = await store.replaceCustom(original.installationId, {
    executablePath: replacementExecutablePath,
    capabilities: ["skill_directories"]
  });

  expect(replacement).toEqual({
    installationId: expect.stringMatching(
      /^cli_installation_[A-Za-z0-9_-]+$/u
    ),
    kind: "custom",
    executablePath: replacementExecutablePath,
    version: "1.2.3",
    capabilities: ["skill_directories"]
  });
  expect(replacement.installationId).not.toBe(original.installationId);
  expect(await store.list()).toEqual([replacement]);
});

test("concurrent mutations are serialized without losing installations", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-cli-store-"));
  temporaryRoots.push(rootPath);
  const executableDirectory = join(rootPath, "concurrent-custom-cli");
  await mkdir(executableDirectory);
  const executablePath = await installFixture(
    executableDirectory,
    "assistant"
  );
  const applicationSupportPath = join(rootPath, "Application Support");
  const store = new CliInstallationStore(applicationSupportPath);

  const created = await Promise.all(
    Array.from({ length: 12 }, () =>
      store.addCustom({ executablePath, capabilities: ["interactive"] })
    )
  );
  const persisted = await new CliInstallationStore(
    applicationSupportPath
  ).list();

  expect(new Set(created.map(({ installationId }) => installationId)).size).toBe(
    12
  );
  expect(
    persisted.map(({ installationId }) => installationId).sort()
  ).toEqual(created.map(({ installationId }) => installationId).sort());
  expect(
    JSON.parse(
      await readFile(
        join(applicationSupportPath, "cli-installations", "registry.json"),
        "utf8"
      )
    )
  ).toEqual({ schemaVersion: 1, installations: persisted });
});

test("invalid or unversioned registry data is rejected before use", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-cli-store-"));
  temporaryRoots.push(rootPath);
  const applicationSupportPath = join(rootPath, "Application Support");
  const registryDirectory = join(applicationSupportPath, "cli-installations");
  const registryPath = join(registryDirectory, "registry.json");
  await mkdir(registryDirectory, { recursive: true });
  await writeFile(
    registryPath,
    JSON.stringify({
      schemaVersion: 1,
      installations: [
        {
          installationId: "cli_installation_codex_default",
          kind: "codex",
          executablePath: "relative/codex",
          version: "0.144.1",
          capabilities: ["interactive"]
        }
      ]
    })
  );

  await expect(
    new CliInstallationStore(applicationSupportPath).list()
  ).rejects.toMatchObject({ code: "cli.installation_registry_invalid" });

  await writeFile(registryPath, "not-json\n");
  await expect(
    new CliInstallationStore(applicationSupportPath).list()
  ).rejects.toMatchObject({ code: "cli.installation_registry_invalid" });
});

test.each([
  ["Kimi", "kimi", "cli_installation_kimi_default"],
  ["custom", "custom", "cli_installation_custom_fixture"]
] as const)(
  "a %s registry record cannot claim application-issued production admission",
  async (_label, kind, installationId) => {
    const rootPath = await mkdtemp(join(tmpdir(), "static-comic-cli-store-"));
    temporaryRoots.push(rootPath);
    const applicationSupportPath = join(rootPath, "Application Support");
    const registryDirectory = join(applicationSupportPath, "cli-installations");
    await mkdir(registryDirectory, { recursive: true });
    await writeFile(
      join(registryDirectory, "registry.json"),
      JSON.stringify({
        schemaVersion: 1,
        installations: [
          {
            installationId,
            kind,
            executablePath: `/usr/local/bin/${kind}`,
            version: "1.2.3",
            capabilities: ["interactive", "production_batch_v1"]
          }
        ]
      })
    );

    await expect(
      new CliInstallationStore(applicationSupportPath).list()
    ).rejects.toMatchObject({ code: "cli.installation_registry_invalid" });
  }
);

test("a valid CLI registry over one MiB is rejected before use", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-cli-store-"));
  temporaryRoots.push(rootPath);
  const applicationSupportPath = join(rootPath, "Application Support");
  const registryDirectory = join(applicationSupportPath, "cli-installations");
  const registryPath = join(registryDirectory, "registry.json");
  await mkdir(registryDirectory, { recursive: true });
  await writeFile(
    registryPath,
    `${JSON.stringify({ schemaVersion: 1, installations: [] })}${" ".repeat(1024 * 1024)}`
  );

  await expect(
    new CliInstallationStore(applicationSupportPath).list()
  ).rejects.toMatchObject({ code: "cli.installation_registry_invalid" });
});

test.each([
  [
    "Installation ID",
    { installationId: `cli_installation_${"a".repeat(129)}` }
  ],
  ["executable path", { executablePath: `/${"a".repeat(4096)}` }],
  ["version", { version: `1.2.3-${"a".repeat(128)}` }]
])("an overlong CLI registry %s field is rejected", async (_label, override) => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-cli-store-"));
  temporaryRoots.push(rootPath);
  const applicationSupportPath = join(rootPath, "Application Support");
  const registryDirectory = join(applicationSupportPath, "cli-installations");
  await mkdir(registryDirectory, { recursive: true });
  await writeFile(
    join(registryDirectory, "registry.json"),
    JSON.stringify({
      schemaVersion: 1,
      installations: [
        {
          installationId: "cli_installation_custom_fixture",
          kind: "custom",
          executablePath: "/usr/local/bin/custom-cli",
          version: "1.2.3",
          capabilities: [],
          ...override
        }
      ]
    })
  );

  await expect(
    new CliInstallationStore(applicationSupportPath).list()
  ).rejects.toMatchObject({ code: "cli.installation_registry_invalid" });
});

test("a CLI registry cannot contain more than 128 custom installations", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-cli-store-"));
  temporaryRoots.push(rootPath);
  const applicationSupportPath = join(rootPath, "Application Support");
  const registryDirectory = join(applicationSupportPath, "cli-installations");
  await mkdir(registryDirectory, { recursive: true });
  await writeFile(
    join(registryDirectory, "registry.json"),
    JSON.stringify({
      schemaVersion: 1,
      installations: Array.from({ length: 129 }, (_, index) => ({
        installationId: `cli_installation_custom_${index}`,
        kind: "custom",
        executablePath: `/usr/local/bin/custom-${index}`,
        version: "1.2.3",
        capabilities: []
      }))
    })
  );

  await expect(
    new CliInstallationStore(applicationSupportPath).list()
  ).rejects.toMatchObject({ code: "cli.installation_registry_invalid" });
});

test("a CLI registry cannot contain more than 256 records", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-cli-store-"));
  temporaryRoots.push(rootPath);
  const applicationSupportPath = join(rootPath, "Application Support");
  const registryDirectory = join(applicationSupportPath, "cli-installations");
  await mkdir(registryDirectory, { recursive: true });
  await writeFile(
    join(registryDirectory, "registry.json"),
    JSON.stringify({
      schemaVersion: 1,
      installations: Array.from({ length: 257 }, (_, index) => ({
        installationId: `cli_installation_custom_${index}`,
        kind: "custom",
        executablePath: `/usr/local/bin/custom-${index}`,
        version: "1.2.3",
        capabilities: []
      }))
    })
  );

  await expect(
    new CliInstallationStore(applicationSupportPath).list()
  ).rejects.toMatchObject({ code: "cli.installation_registry_invalid" });
});

test("adding a custom CLI at capacity is rejected before probing it", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-cli-store-"));
  temporaryRoots.push(rootPath);
  const applicationSupportPath = join(rootPath, "Application Support");
  const registryDirectory = join(applicationSupportPath, "cli-installations");
  const executableDirectory = join(rootPath, "version-timeout");
  await Promise.all([
    mkdir(registryDirectory, { recursive: true }),
    mkdir(executableDirectory)
  ]);
  await writeFile(
    join(registryDirectory, "registry.json"),
    JSON.stringify({
      schemaVersion: 1,
      installations: Array.from({ length: 128 }, (_, index) => ({
        installationId: `cli_installation_custom_${index}`,
        kind: "custom",
        executablePath: `/usr/local/bin/custom-${index}`,
        version: "1.2.3",
        capabilities: []
      }))
    })
  );
  const executablePath = await installFixture(
    executableDirectory,
    "assistant"
  );

  await expect(
    new CliInstallationStore(applicationSupportPath).addCustom({
      executablePath,
      capabilities: []
    })
  ).rejects.toMatchObject({ code: "cli.installation_registry_invalid" });
  await expect(
    access(join(executableDirectory, "probe-descendant.pid"))
  ).rejects.toMatchObject({ code: "ENOENT" });
});

function withoutInstallationId({
  installationId: _installationId,
  ...record
}: CliInstallationRecord) {
  return record;
}

async function installFixture(
  directoryPath: string,
  name: string
): Promise<string> {
  await symlink(
    process.execPath,
    join(directoryPath, "static-comic-fixture-node")
  );
  const destination = join(directoryPath, name);
  await copyFile("tests/fixtures/fake-agent-cli", destination);
  await chmod(destination, 0o700);
  return destination;
}

async function expectProbeDescendantGone(directoryPath: string): Promise<void> {
  if (process.platform === "win32") {
    return;
  }
  const descendantPid = Number.parseInt(
    await readFile(join(directoryPath, "probe-descendant.pid"), "utf8"),
    10
  );
  let processErrorCode: string | undefined;
  try {
    process.kill(descendantPid, 0);
  } catch (error) {
    processErrorCode = (error as NodeJS.ErrnoException).code;
  }
  if (processErrorCode !== "ESRCH") {
    try {
      process.kill(descendantPid, "SIGKILL");
    } catch {
      // A process that exited between the assertion and cleanup is already safe.
    }
  }
  expect(processErrorCode).toBe("ESRCH");
}
