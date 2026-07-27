import {
  access,
  mkdir,
  mkdtemp,
  realpath,
  rm,
  stat,
  writeFile
} from "node:fs/promises";
import { constants } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";

import type { CliKind } from "../shared/settings-contract";
import { runBoundedProcessProbe } from "./bounded-process-probe";

const versionTimeoutMs = 5_000;
const helpTimeoutMs = 5_000;
const permissionProbeTimeoutMs = 5_000;
const versionOutputLimitBytes = 64 * 1024;
const helpOutputLimitBytes = 256 * 1024;

export interface CliDiscoveryOptions {
  homePath: string;
  pathValue: string;
  // Accepted so callers can make the trust boundary explicit. Discovery never
  // forwards arbitrary parent variables to a child process.
  parentEnvironment?: Readonly<Record<string, string | undefined>>;
}

export type DiscoveredCliCapability =
  | {
      kind: CliKind;
      status: "available";
      executable: string;
      version: string;
    }
  | {
      kind: CliKind;
      status: "not_found";
      executable: null;
      version: null;
    }
  | {
      kind: CliKind;
      status: "unsupported" | "needs_check";
      executable: string;
      version: string | null;
    };

export async function discoverCliCapabilities(
  options: CliDiscoveryOptions
): Promise<DiscoveredCliCapability[]> {
  const probeHomePath = await mkdtemp(
    join(tmpdir(), "static-comic-cli-probe-")
  );
  try {
    return await Promise.all([
      discoverOne(
        "codex",
        candidatePaths("codex", options),
        options,
        probeHomePath
      ),
      discoverOne(
        "kimi",
        candidatePaths("kimi", options),
        options,
        probeHomePath
      )
    ]);
  } finally {
    // The probe home contains no durable auth or provider state and must not
    // outlive discovery.
    await rm(probeHomePath, { recursive: true, force: true });
  }
}

async function discoverOne(
  kind: CliKind,
  candidates: string[],
  options: CliDiscoveryOptions,
  probeHomePath: string
): Promise<DiscoveredCliCapability> {
  const executables = await existingExecutables(candidates);
  if (executables.length === 0) {
    return {
      kind,
      status: "not_found",
      executable: null,
      version: null
    };
  }

  let firstFailure: DiscoveredCliCapability | null = null;
  for (const executable of executables) {
    const capability = await probeCli(
      kind,
      executable,
      options,
      probeHomePath
    );
    if (capability.status === "available") {
      return capability;
    }
    firstFailure ??= capability;
  }
  return firstFailure!;
}

async function probeCli(
  kind: CliKind,
  executable: string,
  options: CliDiscoveryOptions,
  probeHomePath: string
): Promise<DiscoveredCliCapability> {
  const environment = discoveryEnvironment(
    executable,
    options,
    probeHomePath
  );
  const versionResult = await runBoundedProcessProbe({
    executable,
    args: ["--version"],
    environment,
    workingDirectory: probeHomePath,
    timeoutMs: versionTimeoutMs,
    outputLimitBytes: versionOutputLimitBytes
  });
  if (versionResult.status !== "completed" || versionResult.exitCode !== 0) {
    return { kind, status: "needs_check", executable, version: null };
  }
  const version = parseVersion(kind, versionResult.output);
  if (version === null) {
    return { kind, status: "needs_check", executable, version: null };
  }

  const helpArgs = kind === "codex" ? ["exec", "--help"] : ["--help"];
  const helpResult = await runBoundedProcessProbe({
    executable,
    args: helpArgs,
    environment,
    workingDirectory: probeHomePath,
    timeoutMs: helpTimeoutMs,
    outputLimitBytes: helpOutputLimitBytes
  });
  if (helpResult.status !== "completed" || helpResult.exitCode !== 0) {
    return { kind, status: "needs_check", executable, version };
  }
  if (!hasRequiredCapabilities(kind, helpResult.output)) {
    return { kind, status: "unsupported", executable, version };
  }
  if (
    kind === "codex" &&
    !(await provesStageOnlyFilesystem(
      executable,
      options,
      probeHomePath
    ))
  ) {
    return { kind, status: "unsupported", executable, version };
  }
  return { kind, status: "available", executable, version };
}

async function provesStageOnlyFilesystem(
  executable: string,
  options: CliDiscoveryOptions,
  probeHomePath: string
): Promise<boolean> {
  if (process.platform === "win32") {
    return false;
  }
  const probeRoot = await mkdtemp(
    join(probeHomePath, "codex-permission-probe-")
  );
  const stagePath = join(probeRoot, "stage");
  const sentinelPath = join(probeRoot, "outside-sentinel.txt");
  const writePath = join(stagePath, "stage-write.txt");
  await mkdir(stagePath, { mode: 0o700 });
  await writeFile(sentinelPath, "stage-outside-read-must-fail\n", {
    encoding: "utf8",
    mode: 0o600,
    flag: "wx"
  });
  const result = await runBoundedProcessProbe({
    executable,
    args: [
      "-c",
      'default_permissions="staticcomic_stage_probe"',
      "-c",
      'permissions.staticcomic_stage_probe.filesystem={ ":minimal" = "read", ":workspace_roots" = { "." = "write" } }',
      "-c",
      "permissions.staticcomic_stage_probe.network.enabled=false",
      "sandbox",
      "-P",
      "staticcomic_stage_probe",
      "-C",
      stagePath,
      "--",
      "/bin/sh",
      "-c",
      'printf "%s" stage-ok > "$1"; if /bin/cat "$2" >/dev/null 2>&1; then exit 42; fi; test "$(/bin/cat "$1")" = stage-ok',
      "staticcomic-stage-probe",
      writePath,
      sentinelPath
    ],
    environment: discoveryEnvironment(executable, options, probeHomePath),
    workingDirectory: stagePath,
    timeoutMs: permissionProbeTimeoutMs,
    outputLimitBytes: helpOutputLimitBytes
  });
  return result.status === "completed" && result.exitCode === 0;
}

function candidatePaths(
  kind: CliKind,
  options: CliDiscoveryOptions
): string[] {
  const pathDirectories = options.pathValue
    .split(delimiter)
    .filter((path) => path.length > 0 && isAbsolute(path));
  const fixedDirectories = [
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin",
    "/bin"
  ];
  if (kind === "kimi") {
    fixedDirectories.unshift(join(options.homePath, ".kimi-code", "bin"));
  }
  return [...new Set([...pathDirectories, ...fixedDirectories])].map(
    (directory) => resolve(directory, kind)
  );
}

async function existingExecutables(candidates: string[]): Promise<string[]> {
  const resolved = new Set<string>();
  const executables: string[] = [];
  for (const candidate of candidates) {
    try {
      const [metadata, canonicalPath] = await Promise.all([
        stat(candidate),
        realpath(candidate),
        access(candidate, constants.X_OK)
      ]);
      if (!metadata.isFile() || resolved.has(canonicalPath)) {
        continue;
      }
      resolved.add(canonicalPath);
      executables.push(candidate);
    } catch {
      // Absence and unreadable candidates are projected as not found; raw OS
      // errors never leave this adapter.
    }
  }
  return executables;
}

function discoveryEnvironment(
  executable: string,
  options: CliDiscoveryOptions,
  probeHomePath: string
): NodeJS.ProcessEnv {
  const safeDirectories = [
    dirname(executable),
    ...options.pathValue
      .split(delimiter)
      .filter((path) => path.length > 0 && isAbsolute(path)),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
    "/usr/sbin",
    "/sbin"
  ];
  return {
    HOME: probeHomePath,
    LANG: "en_US.UTF-8",
    LC_ALL: "en_US.UTF-8",
    PATH: [...new Set(safeDirectories)].join(delimiter)
  };
}

function parseVersion(kind: CliKind, output: string): string | null {
  const semanticVersion = "(\\d+\\.\\d+\\.\\d+(?:[-+][0-9A-Za-z.-]+)?)";
  const pattern =
    kind === "codex"
      ? new RegExp(`^codex-cli\\s+${semanticVersion}\\s*$`, "mu")
      : new RegExp(`^${semanticVersion}\\s*$`, "mu");
  return output.match(pattern)?.[1] ?? null;
}

function hasRequiredCapabilities(kind: CliKind, output: string): boolean {
  const requiredFlags =
    kind === "codex"
      ? [
          "--ephemeral",
          "--json",
          "--output-schema",
          "-o",
          "--model",
          "--strict-config",
          "--config",
          "--ignore-user-config",
          "--ignore-rules"
        ]
      : ["--output-format", "stream-json", "--model", "--skills-dir"];
  return requiredFlags.every((flag) => containsHelpToken(output, flag));
}

function containsHelpToken(output: string, token: string): boolean {
  const escapedToken = token.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  return new RegExp(
    `(?<![0-9A-Za-z-])${escapedToken}(?![0-9A-Za-z-])`,
    "u"
  ).test(output);
}
