import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
  access,
  chmod,
  mkdtemp,
  mkdir,
  open,
  rename,
  rm,
  stat
} from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, isAbsolute, join } from "node:path";

import {
  BoundedRegularFileProblem,
  readBoundedRegularFileUtf8
} from "../node/bounded-regular-file";
import type { DiscoveredCliCapability } from "./cli-discovery";
import { runBoundedProcessProbe } from "./bounded-process-probe";
import { productionBatchCapability } from "../shared/production-agent-admission";

const registrySchemaVersion = 1;
const registryDirectoryName = "cli-installations";
const registryFileName = "registry.json";
const maximumRegistryDocumentBytes = 1024 * 1024;
const maximumRegistryInstallationIdLength = 128;
const maximumRegistryExecutablePathLength = 4_096;
const maximumRegistryVersionLength = 128;
const maximumRegistryCapabilities = 6;
const maximumRegistryInstallations = 256;
const maximumRegistryCustomInstallations = 128;
const versionProbeTimeoutMs = 5_000;
const versionProbeOutputLimitBytes = 64 * 1024;
const installationIdPattern = /^cli_installation_[A-Za-z0-9_-]+$/u;
const semanticVersionPattern =
  /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/u;

export type CliInstallationCapability =
  | typeof productionBatchCapability
  | "batch_jsonl"
  | "output_schema"
  | "stream_json"
  | "model_selection"
  | "skill_directories"
  | "interactive";

export interface CliInstallationRecord {
  installationId: string;
  kind: "codex" | "kimi" | "custom";
  executablePath: string;
  version: string;
  capabilities: CliInstallationCapability[];
}

export interface AddCustomCliInstallationInput {
  executablePath: string;
  capabilities: readonly CliInstallationCapability[];
}

export type CliInstallationProblemCode =
  | "cli.installation_capabilities_invalid"
  | "cli.installation_executable_invalid"
  | "cli.installation_not_found"
  | "cli.installation_probe_failed"
  | "cli.installation_registry_invalid"
  | "cli.installation_registry_unavailable";

export class CliInstallationProblem extends Error {
  readonly code: CliInstallationProblemCode;

  constructor(code: CliInstallationProblemCode) {
    super(code);
    this.name = "CliInstallationProblem";
    this.code = code;
  }
}

interface CliInstallationDocument {
  schemaVersion: typeof registrySchemaVersion;
  installations: CliInstallationRecord[];
}

export class CliInstallationStore {
  readonly #directoryPath: string;
  readonly #registryPath: string;
  #operationQueue: Promise<void> = Promise.resolve();

  constructor(applicationSupportPath: string) {
    this.#directoryPath = join(
      applicationSupportPath,
      registryDirectoryName
    );
    this.#registryPath = join(this.#directoryPath, registryFileName);
  }

  async syncBuiltIn(
    discoveries: readonly DiscoveredCliCapability[]
  ): Promise<CliInstallationRecord[]> {
    return this.#exclusive(async () => {
      const document = await this.#readDocument();
      const customInstallations = document.installations.filter(
        ({ kind }) => kind === "custom"
      );
      const builtInInstallations = discoveries
        .filter(isAvailableDiscovery)
        .map((discovery): CliInstallationRecord => ({
          installationId: builtInInstallationId(discovery.kind),
          kind: discovery.kind,
          executablePath: discovery.executable,
          version: discovery.version,
          capabilities: builtInCapabilities(discovery.kind)
        }));
      const installations = [...builtInInstallations, ...customInstallations];
      await this.#writeDocument({
        schemaVersion: registrySchemaVersion,
        installations
      });
      return installations;
    });
  }

  async list(): Promise<CliInstallationRecord[]> {
    return this.#exclusive(async () =>
      (await this.#readDocument()).installations
    );
  }

  async addCustom(
    input: AddCustomCliInstallationInput
  ): Promise<CliInstallationRecord> {
    const capabilities = normalizeCustomCapabilities(input.capabilities);
    await this.#exclusive(async () => {
      assertRegistryCanAddCustom(await this.#readDocument());
    });
    const executablePath = await validateExecutable(input.executablePath);
    const version = await probeVersion(executablePath);
    const installation: CliInstallationRecord = {
      installationId: newInstallationId(),
      kind: "custom",
      executablePath,
      version,
      capabilities
    };
    return this.#exclusive(async () => {
      const document = await this.#readDocument();
      assertRegistryCanAddCustom(document);
      await this.#writeDocument({
        schemaVersion: registrySchemaVersion,
        installations: [...document.installations, installation]
      });
      return installation;
    });
  }

  async replaceCustom(
    installationId: string,
    input: AddCustomCliInstallationInput
  ): Promise<CliInstallationRecord> {
    await this.#exclusive(async () => {
      const document = await this.#readDocument();
      assertCustomInstallationExists(document, installationId);
    });
    const capabilities = normalizeCustomCapabilities(input.capabilities);
    const executablePath = await validateExecutable(input.executablePath);
    const version = await probeVersion(executablePath);
    const replacement: CliInstallationRecord = {
      installationId: newInstallationId(),
      kind: "custom",
      executablePath,
      version,
      capabilities
    };
    return this.#exclusive(async () => {
      const document = await this.#readDocument();
      const installationIndex = assertCustomInstallationExists(
        document,
        installationId
      );
      const installations = [...document.installations];
      installations[installationIndex] = replacement;
      await this.#writeDocument({
        schemaVersion: registrySchemaVersion,
        installations
      });
      return replacement;
    });
  }

  #exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.#operationQueue.then(operation);
    this.#operationQueue = result.then(
      () => undefined,
      () => undefined
    );
    return result;
  }

  async #readDocument(): Promise<CliInstallationDocument> {
    let serialized: string;
    try {
      await this.#ensureDirectory();
      serialized = await readBoundedRegularFileUtf8(
        this.#registryPath,
        maximumRegistryDocumentBytes
      );
    } catch (error) {
      if (
        error instanceof BoundedRegularFileProblem &&
        error.reason === "missing"
      ) {
        return {
          schemaVersion: registrySchemaVersion,
          installations: []
        };
      }
      if (
        error instanceof BoundedRegularFileProblem &&
        error.reason !== "unavailable"
      ) {
        throw new CliInstallationProblem(
          "cli.installation_registry_invalid"
        );
      }
      throw new CliInstallationProblem(
        "cli.installation_registry_unavailable"
      );
    }
    try {
      return parseInstallationDocument(serialized);
    } catch (error) {
      if (
        error instanceof CliInstallationProblem &&
        error.code === "cli.installation_registry_invalid"
      ) {
        throw error;
      }
      throw new CliInstallationProblem(
        "cli.installation_registry_invalid"
      );
    }
  }

  async #writeDocument(document: CliInstallationDocument): Promise<void> {
    validateInstallationRecords(document.installations);
    const serialized = `${JSON.stringify(document, null, 2)}\n`;
    if (Buffer.byteLength(serialized, "utf8") > maximumRegistryDocumentBytes) {
      throw invalidRegistryProblem();
    }
    const temporaryPath = join(
      this.#directoryPath,
      `.registry.tmp-${randomUUID()}`
    );
    let handle: FileHandle | null = null;
    try {
      await this.#ensureDirectory();
      handle = await open(temporaryPath, "wx", 0o600);
      await handle.writeFile(serialized, "utf8");
      await handle.sync();
      await handle.close();
      handle = null;
      await chmod(temporaryPath, 0o600);
      await rename(temporaryPath, this.#registryPath);
      const directoryHandle = await open(this.#directoryPath, "r");
      try {
        await directoryHandle.sync();
      } finally {
        await directoryHandle.close();
      }
    } catch (error) {
      await handle?.close().catch(() => undefined);
      await rm(temporaryPath, { force: true }).catch(() => undefined);
      if (error instanceof CliInstallationProblem) {
        throw error;
      }
      throw new CliInstallationProblem(
        "cli.installation_registry_unavailable"
      );
    }
  }

  async #ensureDirectory(): Promise<void> {
    await mkdir(this.#directoryPath, { recursive: true, mode: 0o700 });
    await chmod(this.#directoryPath, 0o700);
  }
}

function assertRegistryCanAddCustom(
  document: CliInstallationDocument
): void {
  if (
    document.installations.length >= maximumRegistryInstallations ||
    document.installations.filter(({ kind }) => kind === "custom").length >=
      maximumRegistryCustomInstallations
  ) {
    throw invalidRegistryProblem();
  }
}

function assertCustomInstallationExists(
  document: CliInstallationDocument,
  installationId: string
): number {
  const installationIndex = document.installations.findIndex(
    (installation) =>
      installation.installationId === installationId &&
      installation.kind === "custom"
  );
  if (installationIndex < 0) {
    throw new CliInstallationProblem("cli.installation_not_found");
  }
  return installationIndex;
}

function parseInstallationDocument(
  serialized: string
): CliInstallationDocument {
  const value: unknown = JSON.parse(serialized);
  if (
    !isObject(value) ||
    !hasExactKeys(value, ["schemaVersion", "installations"]) ||
    value.schemaVersion !== registrySchemaVersion ||
    !Array.isArray(value.installations)
  ) {
    throw invalidRegistryProblem();
  }

  const installations = validateInstallationRecords(value.installations);
  return { schemaVersion: registrySchemaVersion, installations };
}

function validateInstallationRecords(values: unknown[]): CliInstallationRecord[] {
  if (values.length > maximumRegistryInstallations) {
    throw invalidRegistryProblem();
  }
  const installations = values.map(parseInstallationRecord);
  if (
    installations.filter(({ kind }) => kind === "custom").length >
    maximumRegistryCustomInstallations
  ) {
    throw invalidRegistryProblem();
  }
  const installationIds = installations.map(
    ({ installationId }) => installationId
  );
  if (new Set(installationIds).size !== installationIds.length) {
    throw invalidRegistryProblem();
  }
  return installations;
}

function parseInstallationRecord(value: unknown): CliInstallationRecord {
  if (
    !isObject(value) ||
    !hasExactKeys(value, [
      "installationId",
      "kind",
      "executablePath",
      "version",
      "capabilities"
    ])
  ) {
    throw invalidRegistryProblem();
  }
  const { installationId, kind, executablePath, version, capabilities } =
    value;
  if (
    typeof installationId !== "string" ||
    installationId.length > maximumRegistryInstallationIdLength ||
    !installationIdPattern.test(installationId) ||
    (kind !== "codex" && kind !== "kimi" && kind !== "custom") ||
    typeof executablePath !== "string" ||
    executablePath.length > maximumRegistryExecutablePathLength ||
    !isAbsolute(executablePath) ||
    typeof version !== "string" ||
    version.length > maximumRegistryVersionLength ||
    !semanticVersionPattern.test(version) ||
    !Array.isArray(capabilities) ||
    capabilities.length > maximumRegistryCapabilities ||
    !capabilities.every(isInstallationCapability) ||
    new Set(capabilities).size !== capabilities.length ||
    (capabilities.includes(productionBatchCapability) && kind !== "codex")
  ) {
    throw invalidRegistryProblem();
  }
  if (
    (kind === "custom" &&
      (installationId === builtInInstallationId("codex") ||
        installationId === builtInInstallationId("kimi"))) ||
    (kind !== "custom" &&
      installationId !== builtInInstallationId(kind))
  ) {
    throw invalidRegistryProblem();
  }
  return {
    installationId,
    kind,
    executablePath,
    version,
    capabilities
  };
}

function invalidRegistryProblem(): CliInstallationProblem {
  return new CliInstallationProblem("cli.installation_registry_invalid");
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(
  value: Record<string, unknown>,
  expectedKeys: readonly string[]
): boolean {
  const actualKeys = Object.keys(value);
  return (
    actualKeys.length === expectedKeys.length &&
    expectedKeys.every((key) => actualKeys.includes(key))
  );
}

function isAvailableDiscovery(
  discovery: DiscoveredCliCapability
): discovery is Extract<DiscoveredCliCapability, { status: "available" }> {
  return discovery.status === "available";
}

function builtInCapabilities(
  kind: "codex" | "kimi"
): CliInstallationCapability[] {
  return kind === "codex"
    ? [
        productionBatchCapability,
        "batch_jsonl",
        "output_schema",
        "model_selection",
        "interactive"
      ]
    : [
        "stream_json",
        "model_selection",
        "skill_directories",
        "interactive"
      ];
}

function builtInInstallationId(kind: "codex" | "kimi"): string {
  return `cli_installation_${kind}_default`;
}

function newInstallationId(): string {
  return `cli_installation_${randomUUID()}`;
}

async function validateExecutable(executablePath: string): Promise<string> {
  if (
    executablePath.length > maximumRegistryExecutablePathLength ||
    !isAbsolute(executablePath)
  ) {
    throw new CliInstallationProblem(
      "cli.installation_executable_invalid"
    );
  }
  try {
    const [metadata] = await Promise.all([
      stat(executablePath),
      access(executablePath, constants.X_OK)
    ]);
    if (!metadata.isFile()) {
      throw new CliInstallationProblem(
        "cli.installation_executable_invalid"
      );
    }
    return executablePath;
  } catch (error) {
    if (error instanceof CliInstallationProblem) {
      throw error;
    }
    throw new CliInstallationProblem(
      "cli.installation_executable_invalid"
    );
  }
}

async function probeVersion(executablePath: string): Promise<string> {
  const probeHomePath = await mkdtemp(
    join(tmpdir(), "static-comic-cli-installation-probe-")
  );
  try {
    const result = await runBoundedVersionProbe(
      executablePath,
      probeHomePath
    );
    const version =
      result.status === "completed" && result.exitCode === 0
        ? parseCustomVersion(result.output)
        : null;
    if (version === null || version.length > maximumRegistryVersionLength) {
      throw new CliInstallationProblem("cli.installation_probe_failed");
    }
    return version;
  } finally {
    await rm(probeHomePath, { recursive: true, force: true });
  }
}

function runBoundedVersionProbe(
  executablePath: string,
  probeHomePath: string
): ReturnType<typeof runBoundedProcessProbe> {
  return runBoundedProcessProbe({
    executable: executablePath,
    args: ["--version"],
    environment: {
      HOME: probeHomePath,
      LANG: "en_US.UTF-8",
      LC_ALL: "en_US.UTF-8",
      PATH: [
        dirname(executablePath),
        "/opt/homebrew/bin",
        "/usr/local/bin",
        "/usr/bin",
        "/bin",
        "/usr/sbin",
        "/sbin"
      ].join(delimiter)
    },
    workingDirectory: probeHomePath,
    timeoutMs: versionProbeTimeoutMs,
    outputLimitBytes: versionProbeOutputLimitBytes
  });
}

function parseCustomVersion(output: string): string | null {
  const semanticVersion = "(\\d+\\.\\d+\\.\\d+(?:[-+][0-9A-Za-z.-]+)?)";
  return (
    output.match(
      new RegExp(
        `^(?:[A-Za-z0-9][A-Za-z0-9._-]*\\s+)?v?${semanticVersion}\\s*$`,
        "mu"
      )
    )?.[1] ?? null
  );
}

function normalizeCapabilities(
  capabilities: readonly CliInstallationCapability[]
): CliInstallationCapability[] {
  if (
    !Array.isArray(capabilities) ||
    capabilities.length > maximumRegistryCapabilities ||
    !capabilities.every(isInstallationCapability)
  ) {
    throw new CliInstallationProblem(
      "cli.installation_capabilities_invalid"
    );
  }
  return [...new Set(capabilities)];
}

function normalizeCustomCapabilities(
  capabilities: readonly CliInstallationCapability[]
): CliInstallationCapability[] {
  const normalized = normalizeCapabilities(capabilities);
  if (normalized.includes(productionBatchCapability)) {
    throw new CliInstallationProblem(
      "cli.installation_capabilities_invalid"
    );
  }
  return normalized;
}

function isInstallationCapability(
  value: unknown
): value is CliInstallationCapability {
  return (
    value === productionBatchCapability ||
    value === "batch_jsonl" ||
    value === "output_schema" ||
    value === "stream_json" ||
    value === "model_selection" ||
    value === "skill_directories" ||
    value === "interactive"
  );
}
