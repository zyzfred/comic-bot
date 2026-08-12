import { randomUUID } from "node:crypto";
import { chmod, mkdir, open, rename, rm } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";

import {
  BoundedRegularFileProblem,
  readBoundedRegularFileUtf8,
} from "../node/bounded-regular-file";
import {
  projectCatalogEntryFromSnapshot,
  type ProjectCatalogEntry,
  type ProjectCatalogSnapshot,
} from "../shared/project-catalog-contract";
import { isProjectId } from "../shared/project-id";
import { projectPackageSuffix } from "../shared/project-package";
import type { ProjectSnapshot } from "../shared/production-contract";

const projectCatalogSchemaVersion = 1;
const maximumProjectCatalogBytes = 2 * 1024 * 1024;
const maximumProjectCatalogEntries = 2_000;
const maximumProjectCatalogPathLength = 4_096;

interface ProjectCatalogDocument {
  schemaVersion: 1;
  projects: ProjectCatalogEntry[];
}

export type ProjectCatalogProblemCode =
  | "project.catalog_invalid"
  | "project.catalog_unavailable";

export class ProjectCatalogProblem extends Error {
  constructor(
    readonly code: ProjectCatalogProblemCode,
    options?: ErrorOptions,
  ) {
    super(code, options);
    this.name = "ProjectCatalogProblem";
  }
}

export interface ProjectCatalogOptions {
  filePath?: string;
  now?: () => Date;
}

/** Application-local navigation history; never part of a portable Project. */
export class ProjectCatalog {
  readonly #filePath: string | undefined;
  readonly #now: () => Date;
  #entries = new Map<string, ProjectCatalogEntry>();
  #loaded = false;
  #pendingMutation: Promise<void> = Promise.resolve();

  constructor(options: Readonly<ProjectCatalogOptions> = {}) {
    this.#filePath = options.filePath;
    this.#now = options.now ?? (() => new Date());
  }

  async remember(snapshot: ProjectSnapshot): Promise<void> {
    const mutation = this.#pendingMutation.then(async () => {
      await this.#loadForMutation();
      const entry = projectCatalogEntryFromSnapshot(
        snapshot,
        this.#now().toISOString(),
      );
      const nextEntries = new Map(this.#entries);
      nextEntries.set(entry.projectId, entry);
      if (nextEntries.size > maximumProjectCatalogEntries) {
        throw new ProjectCatalogProblem("project.catalog_invalid");
      }
      await this.#persist(nextEntries);
      this.#entries = nextEntries;
    });
    this.#pendingMutation = mutation.catch(() => undefined);
    return mutation;
  }

  async snapshot(): Promise<ProjectCatalogSnapshot> {
    await this.#pendingMutation;
    await this.#load();
    return {
      projects: [...this.#entries.values()]
        .sort(
          (left, right) =>
            right.lastOpenedAt.localeCompare(left.lastOpenedAt) ||
            left.projectId.localeCompare(right.projectId),
        )
        .map((entry) => ({ ...entry })),
    };
  }

  async find(projectId: string): Promise<ProjectCatalogEntry | null> {
    await this.#pendingMutation;
    await this.#load();
    const entry = this.#entries.get(projectId);
    return entry === undefined ? null : { ...entry };
  }

  async #loadForMutation(): Promise<void> {
    try {
      await this.#load();
    } catch (error) {
      if (
        !(error instanceof ProjectCatalogProblem) ||
        error.code !== "project.catalog_invalid"
      ) {
        throw error;
      }
      this.#entries = new Map();
      this.#loaded = true;
    }
  }

  async #load(): Promise<void> {
    if (this.#loaded) {
      return;
    }
    if (this.#filePath === undefined) {
      this.#loaded = true;
      return;
    }
    let serialized: string;
    try {
      serialized = await readBoundedRegularFileUtf8(
        this.#filePath,
        maximumProjectCatalogBytes,
        { requireSingleLink: true },
      );
    } catch (error) {
      if (
        error instanceof BoundedRegularFileProblem &&
        error.reason === "missing"
      ) {
        this.#loaded = true;
        return;
      }
      throw new ProjectCatalogProblem("project.catalog_unavailable", {
        cause: error,
      });
    }
    try {
      const document = parseProjectCatalogDocument(serialized);
      this.#entries = new Map(
        document.projects.map((entry) => [entry.projectId, entry]),
      );
      this.#loaded = true;
    } catch (error) {
      throw error instanceof ProjectCatalogProblem
        ? error
        : new ProjectCatalogProblem("project.catalog_invalid", {
            cause: error,
          });
    }
  }

  async #persist(entries: Map<string, ProjectCatalogEntry>): Promise<void> {
    if (this.#filePath === undefined) {
      return;
    }
    const document: ProjectCatalogDocument = {
      schemaVersion: projectCatalogSchemaVersion,
      projects: [...entries.values()],
    };
    const serialized = `${JSON.stringify(document, null, 2)}\n`;
    if (Buffer.byteLength(serialized, "utf8") > maximumProjectCatalogBytes) {
      throw new ProjectCatalogProblem("project.catalog_invalid");
    }

    const directoryPath = dirname(this.#filePath);
    const temporaryPath = join(
      directoryPath,
      `.projects.v1.tmp-${randomUUID()}`,
    );
    let handle: Awaited<ReturnType<typeof open>> | null = null;
    try {
      await mkdir(directoryPath, { recursive: true, mode: 0o700 });
      await chmod(directoryPath, 0o700);
      handle = await open(temporaryPath, "wx", 0o600);
      await handle.writeFile(serialized, "utf8");
      await handle.sync();
      await handle.close();
      handle = null;
      await rename(temporaryPath, this.#filePath);
      const directoryHandle = await open(directoryPath, "r");
      try {
        await directoryHandle.sync();
      } finally {
        await directoryHandle.close();
      }
    } catch (error) {
      await handle?.close().catch(() => undefined);
      await rm(temporaryPath, { force: true }).catch(() => undefined);
      throw error instanceof ProjectCatalogProblem
        ? error
        : new ProjectCatalogProblem("project.catalog_unavailable", {
            cause: error,
          });
    }
  }
}

function parseProjectCatalogDocument(
  serialized: string,
): ProjectCatalogDocument {
  const value: unknown = JSON.parse(serialized);
  if (
    !isRecord(value) ||
    !hasExactKeys(value, ["projects", "schemaVersion"]) ||
    value.schemaVersion !== projectCatalogSchemaVersion ||
    !Array.isArray(value.projects) ||
    value.projects.length > maximumProjectCatalogEntries
  ) {
    throw new ProjectCatalogProblem("project.catalog_invalid");
  }
  const projects = value.projects.map(parseProjectCatalogEntry);
  if (
    new Set(projects.map(({ projectId }) => projectId)).size !== projects.length
  ) {
    throw new ProjectCatalogProblem("project.catalog_invalid");
  }
  return { schemaVersion: projectCatalogSchemaVersion, projects };
}

function parseProjectCatalogEntry(value: unknown): ProjectCatalogEntry {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, [
      "lastOpenedAt",
      "packagePath",
      "primaryAspectRatio",
      "projectId",
      "title",
    ]) ||
    !isProjectId(value.projectId) ||
    typeof value.title !== "string" ||
    value.title.trim().length === 0 ||
    value.title.length > 200 ||
    typeof value.packagePath !== "string" ||
    value.packagePath.length > maximumProjectCatalogPathLength ||
    !isAbsolute(value.packagePath) ||
    !value.packagePath.endsWith(projectPackageSuffix) ||
    (value.primaryAspectRatio !== null &&
      value.primaryAspectRatio !== "9:16" &&
      value.primaryAspectRatio !== "16:9") ||
    typeof value.lastOpenedAt !== "string" ||
    !isCanonicalIsoDate(value.lastOpenedAt)
  ) {
    throw new ProjectCatalogProblem("project.catalog_invalid");
  }
  return {
    projectId: value.projectId,
    title: value.title,
    packagePath: value.packagePath,
    primaryAspectRatio: value.primaryAspectRatio,
    lastOpenedAt: value.lastOpenedAt,
  };
}

function isCanonicalIsoDate(value: string): boolean {
  const timestamp = Date.parse(value);
  return (
    Number.isFinite(timestamp) && new Date(timestamp).toISOString() === value
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(
  value: Record<string, unknown>,
  expectedKeys: readonly string[],
): boolean {
  return (
    Object.keys(value).length === expectedKeys.length &&
    expectedKeys.every((key) => Object.hasOwn(value, key))
  );
}
