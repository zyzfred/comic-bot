import {
  chmod,
  copyFile,
  mkdtemp,
  mkdir,
  readFile,
  realpath,
  rm,
  symlink
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, test } from "vitest";

import { discoverCliCapabilities } from "../../src/agents/cli-discovery";

const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryRoots.splice(0).map((path) =>
      rm(path, { recursive: true, force: true })
    )
  );
});

test("Codex and Kimi discovery proves required capabilities without inheriting secrets", async () => {
  const rootPath = await createTemporaryRoot();
  const binPath = join(rootPath, "script path with spaces");
  await mkdir(binPath);
  await installFixture(binPath, "codex");
  await installFixture(binPath, "kimi");
  const sentinel = "discovery-process-must-not-receive-this-secret";

  const result = await discoverCliCapabilities({
    homePath: join(rootPath, "isolated-home"),
    pathValue: binPath,
    parentEnvironment: {
      PATH: binPath,
      HOME: join(rootPath, "parent-private-home", sentinel),
      DISCOVERY_FORBIDDEN_SECRET: sentinel,
      CODEX_API_KEY: sentinel,
      KIMI_MODEL_API_KEY: sentinel,
      NODE_OPTIONS: `--title=${sentinel}`
    }
  });

  expect(result).toEqual([
    {
      kind: "codex",
      status: "available",
      executable: join(binPath, "codex"),
      version: "0.144.1"
    },
    {
      kind: "kimi",
      status: "available",
      executable: join(binPath, "kimi"),
      version: "0.21.1"
    }
  ]);
  expect(JSON.stringify(result)).not.toContain(sentinel);
});

test("Codex discovery pins the canonical executable after a search-path symlink is retargeted", async () => {
  const rootPath = await createTemporaryRoot();
  const originalBinPath = join(rootPath, "original-bin");
  const replacementBinPath = join(rootPath, "replacement-bin");
  const linkedBinPath = join(rootPath, "linked-bin");
  await mkdir(originalBinPath);
  await mkdir(replacementBinPath);
  await installFixture(originalBinPath, "codex");
  await installFixture(replacementBinPath, "codex");
  const originalExecutable = await realpath(join(originalBinPath, "codex"));
  const replacementExecutable = await realpath(
    join(replacementBinPath, "codex")
  );
  await symlink(originalBinPath, linkedBinPath, "dir");

  const result = await discoverCliCapabilities({
    homePath: join(rootPath, "isolated-home"),
    pathValue: linkedBinPath
  });

  await rm(linkedBinPath);
  await symlink(replacementBinPath, linkedBinPath, "dir");
  expect(await realpath(join(linkedBinPath, "codex"))).toBe(
    replacementExecutable
  );
  expect(result.find(({ kind }) => kind === "codex")).toEqual({
    kind: "codex",
    status: "available",
    executable: originalExecutable,
    version: "0.144.1"
  });
});

test("Kimi discovery rejects similarly named flags as unsupported capabilities", async () => {
  const rootPath = await createTemporaryRoot();
  const binPath = join(rootPath, "similar-capabilities");
  await mkdir(binPath);
  await installFixture(binPath, "kimi");

  const result = await discoverCliCapabilities({
    homePath: join(rootPath, "isolated-home"),
    pathValue: binPath
  });

  expect(result.find(({ kind }) => kind === "kimi")).toEqual({
    kind: "kimi",
    status: "unsupported",
    executable: join(binPath, "kimi"),
    version: "0.21.1"
  });
});

test("Codex discovery requires explicit model selection support", async () => {
  const rootPath = await createTemporaryRoot();
  const binPath = join(rootPath, "codex-missing-model");
  await mkdir(binPath);
  await installFixture(binPath, "codex");

  const result = await discoverCliCapabilities({
    homePath: join(rootPath, "isolated-home"),
    pathValue: binPath
  });

  const codex = result.find(({ kind }) => kind === "codex");
  if (codex?.status === "available") {
    expect(codex.executable).not.toBe(join(binPath, "codex"));
  } else {
    expect(codex).toEqual({
      kind: "codex",
      status: "unsupported",
      executable: join(binPath, "codex"),
      version: "0.144.1"
    });
  }
});

test("Codex discovery rejects a CLI that cannot enforce stage-only filesystem access", async () => {
  const rootPath = await createTemporaryRoot();
  const binPath = join(rootPath, "codex-unsafe-sandbox");
  await mkdir(binPath);
  await installFixture(binPath, "codex");

  const result = await discoverCliCapabilities({
    homePath: join(rootPath, "isolated-home"),
    pathValue: binPath
  });

  const codex = result.find(({ kind }) => kind === "codex");
  expect(
    codex?.status !== "available" || codex.executable !== join(binPath, "codex")
  ).toBe(true);
});

test("Kimi discovery does not mistake a diagnostic dependency version for the CLI version", async () => {
  const rootPath = await createTemporaryRoot();
  const binPath = join(rootPath, "malformed-version");
  await mkdir(binPath);
  await installFixture(binPath, "kimi");

  const result = await discoverCliCapabilities({
    homePath: join(rootPath, "isolated-home"),
    pathValue: binPath
  });

  expect(result.find(({ kind }) => kind === "kimi")).toEqual({
    kind: "kimi",
    status: "needs_check",
    executable: join(binPath, "kimi"),
    version: null
  });
});

test("Kimi discovery discards all output from a failed version probe", async () => {
  const rootPath = await createTemporaryRoot();
  const binPath = join(rootPath, "failed-version");
  await mkdir(binPath);
  await installFixture(binPath, "kimi");

  const result = await discoverCliCapabilities({
    homePath: join(rootPath, "isolated-home"),
    pathValue: binPath
  });

  expect(result.find(({ kind }) => kind === "kimi")).toEqual({
    kind: "kimi",
    status: "needs_check",
    executable: join(binPath, "kimi"),
    version: null
  });
  expect(JSON.stringify(result)).not.toContain(
    "FAILED_PROBE_PRIVATE_DIAGNOSTIC"
  );
});

test("Kimi discovery applies one combined output budget to stdout and stderr", async () => {
  const rootPath = await createTemporaryRoot();
  const binPath = join(rootPath, "combined-output-limit");
  await mkdir(binPath);
  await installFixture(binPath, "kimi");
  const startedAt = Date.now();

  const result = await discoverCliCapabilities({
    homePath: join(rootPath, "isolated-home"),
    pathValue: binPath
  });

  expect(result.find(({ kind }) => kind === "kimi")).toEqual({
    kind: "kimi",
    status: "needs_check",
    executable: join(binPath, "kimi"),
    version: null
  });
  expect(Date.now() - startedAt).toBeLessThan(3_000);
  expect(JSON.stringify(result)).not.toContain(
    "OUTPUT_LIMIT_PRIVATE_DIAGNOSTIC"
  );
  await expectProbeDescendantGone(binPath);
});

test(
  "Kimi discovery times out a hanging version probe without returning partial output",
  async () => {
    const rootPath = await createTemporaryRoot();
    const binPath = join(rootPath, "version-timeout");
    await mkdir(binPath);
    await installFixture(binPath, "kimi");
    const startedAt = Date.now();

    const result = await discoverCliCapabilities({
      homePath: join(rootPath, "isolated-home"),
      pathValue: binPath
    });

    expect(result.find(({ kind }) => kind === "kimi")).toEqual({
      kind: "kimi",
      status: "needs_check",
      executable: join(binPath, "kimi"),
      version: null
    });
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(4_500);
    expect(JSON.stringify(result)).not.toContain(
      "TIMEOUT_PRIVATE_DIAGNOSTIC"
    );
    await expectProbeDescendantGone(binPath);
  },
  10_000
);

async function createTemporaryRoot(): Promise<string> {
  const rootPath = await realpath(
    await mkdtemp(join(tmpdir(), "static-comic-cli-discovery-"))
  );
  temporaryRoots.push(rootPath);
  return rootPath;
}

async function installFixture(directoryPath: string, name: string): Promise<void> {
  try {
    await symlink(
      process.execPath,
      join(directoryPath, "static-comic-fixture-node")
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
      throw error;
    }
  }
  const destination = join(directoryPath, name);
  await copyFile("tests/fixtures/fake-agent-cli", destination);
  await chmod(destination, 0o700);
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
