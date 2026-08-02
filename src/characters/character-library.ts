import { randomUUID } from "node:crypto";
import {
  lstat,
  mkdir,
  open,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import { readBoundedRegularFileUtf8 } from "../node/bounded-regular-file";
import {
  readLocalReferenceCandidate,
  type LocalReferenceCandidate,
} from "./local-reference-import";
import {
  assertValidCharacterLibraryEntry,
  characterLibraryEntryFromDesign,
  characterLibraryEntryProjection,
  defaultCharacterLibraryEntryName,
  type CharacterLibraryEntryDocument,
  type CharacterLibraryEntryProjection,
  type CharacterLibraryReference,
  type CharacterLibrarySnapshot,
} from "../shared/character-library-contract";

export { defaultCharacterLibraryEntryName } from "../shared/character-library-contract";

const characterLibrarySettingsSchemaVersion = 1;
const maximumCharacterLibraryEntryBytes = 64 * 1024;
const maximumCharacterLibraryNameLength = 256;

export type CharacterLibraryProblemCode =
  | "character_library.not_configured"
  | "character_library.entry_not_found"
  | "character_library.entry_invalid"
  | "character_library.name_invalid"
  | "character_library.unavailable"
  | "character_library.save_failed";

export class CharacterLibraryProblem extends Error {
  constructor(readonly code: CharacterLibraryProblemCode, options?: ErrorOptions) {
    super(code, options);
    this.name = "CharacterLibraryProblem";
  }
}

export interface CharacterLibraryPublishInput {
  name?: string;
  characterName: string;
  stateLabel: string;
  triggerDescription: string;
  ageDescription?: string;
  clothingDescription?: string;
  formDescription?: string;
  identityPrompt: string;
  referencePrompt?: string;
  negativePrompt?: string;
  referenceSourcePaths: readonly string[];
}

export interface CharacterLibraryImportMaterial {
  entry: CharacterLibraryEntryDocument;
  /** Main-process-only paths to verified copies inside the configured library. */
  referenceSourcePaths: string[];
}

interface CharacterLibrarySettingsDocument {
  schemaVersion: 1;
  rootPath: string;
}

export interface CharacterLibraryServiceOptions {
  /** Omit in focused tests when persistent configuration is unnecessary. */
  settingsPath?: string;
}

/**
 * An app-local index over a user-selected ordinary folder. Project artifacts
 * never retain any path from this service: imports pass verified bytes into
 * the Project Store, which materializes their own copies.
 */
export class CharacterLibraryService {
  readonly #settingsPath: string | undefined;
  #configuredRootPath: string | null = null;
  #settingsLoaded = false;

  constructor(options: CharacterLibraryServiceOptions = {}) {
    this.#settingsPath = options.settingsPath;
  }

  async configure(selectedDirectory: string): Promise<CharacterLibrarySnapshot> {
    try {
      await mkdir(selectedDirectory, { recursive: true });
      const rootPath = await requireRealDirectory(selectedDirectory);
      this.#configuredRootPath = rootPath;
      this.#settingsLoaded = true;
      await this.persistSettings();
      return this.snapshot();
    } catch (error) {
      throw asCharacterLibraryProblem(error, "character_library.unavailable");
    }
  }

  async snapshot(): Promise<CharacterLibrarySnapshot> {
    await this.loadSettings();
    const configuredRootPath = this.#configuredRootPath;
    if (configuredRootPath === null) {
      return { configured: false, libraryName: null, entries: [] };
    }
    try {
      const rootPath = await requireRealDirectory(configuredRootPath);
      const entries = await this.readEntries(rootPath);
      return {
        configured: true,
        libraryName: basename(rootPath),
        entries,
      };
    } catch (error) {
      throw asCharacterLibraryProblem(error, "character_library.unavailable");
    }
  }

  async rootForFinder(): Promise<string> {
    return this.requireConfiguredRoot();
  }

  async publish(
    input: CharacterLibraryPublishInput,
  ): Promise<CharacterLibraryEntryProjection> {
    const rootPath = await this.requireConfiguredRoot();
    const characterName = requiredLibraryText(input.characterName);
    const stateLabel = requiredLibraryText(input.stateLabel);
    const name = requiredLibraryName(
      input.name ?? defaultCharacterLibraryEntryName(characterName, stateLabel),
    );
    const reservation = await reserveEntryDirectory(rootPath, name);
    const entryDirectory = reservation.directoryPath;
    try {
      const references = await readDistinctReferences(input.referenceSourcePaths);
      const entry = characterLibraryEntryFromDesign({
        id: `character_library_entry_${randomUUID()}`,
        name: reservation.name,
        characterName,
        stateLabel,
        triggerDescription: requiredLibraryText(input.triggerDescription),
        ...(input.ageDescription === undefined
          ? {}
          : { ageDescription: requiredLibraryText(input.ageDescription) }),
        ...(input.clothingDescription === undefined
          ? {}
          : { clothingDescription: requiredLibraryText(input.clothingDescription) }),
        ...(input.formDescription === undefined
          ? {}
          : { formDescription: requiredLibraryText(input.formDescription) }),
        design: {
          identityPrompt: input.identityPrompt,
          ...(input.referencePrompt === undefined
            ? {}
            : { referencePrompt: input.referencePrompt }),
          ...(input.negativePrompt === undefined
            ? {}
            : { negativePrompt: input.negativePrompt }),
        },
        references: references.map(toCharacterLibraryReference),
      });
      assertValidCharacterLibraryEntry(entry);
      await writeLibraryReferences(entryDirectory, references);
      await writeEntryDocument(entryDirectory, entry);
      return characterLibraryEntryProjection(entry);
    } catch (error) {
      try {
        await rm(entryDirectory, { recursive: true, force: true });
      } catch (rollbackError) {
        throw asCharacterLibraryProblem(
          new AggregateError([error, rollbackError]),
          "character_library.save_failed",
        );
      }
      throw asCharacterLibraryProblem(error, "character_library.save_failed");
    }
  }

  async renameEntry(entryId: string, requestedName: string): Promise<CharacterLibrarySnapshot> {
    const rootPath = await this.requireConfiguredRoot();
    const entry = await this.findEntry(rootPath, entryId);
    const name = requiredLibraryName(requestedName);
    if (entry.document.name === name) {
      return this.snapshot();
    }
    const reservation = await reserveEntryDirectory(rootPath, name);
    const directoryName = reservation.directoryPath;
    try {
      await rename(entry.directoryPath, directoryName);
      const renamed: CharacterLibraryEntryDocument = {
        ...entry.document,
        name: reservation.name,
      };
      await writeEntryDocument(directoryName, renamed);
    } catch (error) {
      try {
        const moved = await directoryExists(directoryName);
        const original = await directoryExists(entry.directoryPath);
        if (moved && !original) {
          await rename(directoryName, entry.directoryPath);
        }
      } catch (rollbackError) {
        throw asCharacterLibraryProblem(
          new AggregateError([error, rollbackError]),
          "character_library.save_failed",
        );
      }
      throw asCharacterLibraryProblem(error, "character_library.save_failed");
    }
    return this.snapshot();
  }

  async readImport(entryId: string): Promise<CharacterLibraryImportMaterial> {
    const rootPath = await this.requireConfiguredRoot();
    const entry = await this.findEntry(rootPath, entryId);
    const references: string[] = [];
    for (const reference of entry.document.references) {
      const referencePath = join(entry.directoryPath, "references", reference.fileName);
      let candidate: LocalReferenceCandidate;
      try {
        candidate = await readLocalReferenceCandidate(referencePath);
      } catch (error) {
        throw asCharacterLibraryProblem(error, "character_library.entry_invalid");
      }
      if (
        candidate.sha256 !== reference.sha256 ||
        candidate.mediaType !== reference.mediaType
      ) {
        throw new CharacterLibraryProblem("character_library.entry_invalid");
      }
      references.push(referencePath);
    }
    return {
      entry: structuredClone(entry.document),
      referenceSourcePaths: references,
    };
  }

  private async loadSettings(): Promise<void> {
    if (this.#settingsLoaded) {
      return;
    }
    this.#settingsLoaded = true;
    if (this.#settingsPath === undefined) {
      return;
    }
    try {
      const raw = await readFile(this.#settingsPath, "utf8");
      const parsed: unknown = JSON.parse(raw);
      if (!isCharacterLibrarySettingsDocument(parsed)) {
        return;
      }
      this.#configuredRootPath = parsed.rootPath;
    } catch {
      // A missing/corrupt app-local preference must not make a Project fail.
    }
  }

  private async persistSettings(): Promise<void> {
    if (this.#settingsPath === undefined || this.#configuredRootPath === null) {
      return;
    }
    try {
      await mkdir(dirname(this.#settingsPath), { recursive: true });
      await writeJsonAtomically(this.#settingsPath, {
        schemaVersion: characterLibrarySettingsSchemaVersion,
        rootPath: this.#configuredRootPath,
      } satisfies CharacterLibrarySettingsDocument);
    } catch (error) {
      throw asCharacterLibraryProblem(error, "character_library.save_failed");
    }
  }

  private async requireConfiguredRoot(): Promise<string> {
    await this.loadSettings();
    if (this.#configuredRootPath === null) {
      throw new CharacterLibraryProblem("character_library.not_configured");
    }
    try {
      return await requireRealDirectory(this.#configuredRootPath);
    } catch (error) {
      throw asCharacterLibraryProblem(error, "character_library.unavailable");
    }
  }

  private async readEntries(rootPath: string): Promise<CharacterLibraryEntryProjection[]> {
    let directoryEntries;
    try {
      directoryEntries = await readdir(rootPath, { withFileTypes: true });
    } catch (error) {
      throw asCharacterLibraryProblem(error, "character_library.unavailable");
    }
    const entries: CharacterLibraryEntryProjection[] = [];
    for (const candidate of directoryEntries) {
      if (!candidate.isDirectory() || candidate.isSymbolicLink()) {
        continue;
      }
      try {
        const document = await readEntryDocument(join(rootPath, candidate.name));
        entries.push(characterLibraryEntryProjection(document));
      } catch {
        // A hand-edited/partial entry is ignored rather than becoming a
        // brittle dependency for every other role in the library.
      }
    }
    return entries.sort((left, right) => {
      const byName = left.name.localeCompare(right.name, "zh-CN");
      return byName === 0 ? left.id.localeCompare(right.id) : byName;
    });
  }

  private async findEntry(
    rootPath: string,
    entryId: string,
  ): Promise<{ directoryPath: string; document: CharacterLibraryEntryDocument }> {
    const entries = await readdir(rootPath, { withFileTypes: true });
    for (const candidate of entries) {
      if (!candidate.isDirectory() || candidate.isSymbolicLink()) {
        continue;
      }
      const directoryPath = join(rootPath, candidate.name);
      try {
        const document = await readEntryDocument(directoryPath);
        if (document.id === entryId) {
          return { directoryPath, document };
        }
      } catch {
        // Continue searching usable entries only.
      }
    }
    throw new CharacterLibraryProblem("character_library.entry_not_found");
  }
}

async function readDistinctReferences(
  sourcePaths: readonly string[],
): Promise<LocalReferenceCandidate[]> {
  const references: LocalReferenceCandidate[] = [];
  const sha256s = new Set<string>();
  for (const sourcePath of sourcePaths) {
    const candidate = await readLocalReferenceCandidate(sourcePath);
    if (sha256s.has(candidate.sha256)) {
      continue;
    }
    sha256s.add(candidate.sha256);
    references.push(candidate);
  }
  return references;
}

function toCharacterLibraryReference(
  reference: LocalReferenceCandidate,
): CharacterLibraryReference {
  return {
    fileName: `${reference.sha256}.${reference.extension}`,
    sha256: reference.sha256,
    mediaType: reference.mediaType,
  };
}

async function writeLibraryReferences(
  entryDirectory: string,
  references: readonly LocalReferenceCandidate[],
): Promise<void> {
  const referencesDirectory = join(entryDirectory, "references");
  await mkdir(referencesDirectory, { recursive: true });
  for (const reference of references) {
    await writeFile(
      join(referencesDirectory, `${reference.sha256}.${reference.extension}`),
      reference.bytes,
      { flag: "wx" },
    );
  }
}

async function readEntryDocument(
  directoryPath: string,
): Promise<CharacterLibraryEntryDocument> {
  try {
    await requireRealDirectory(directoryPath);
    const contents = await readBoundedRegularFileUtf8(
      join(directoryPath, "entry.json"),
      maximumCharacterLibraryEntryBytes,
      { requireSingleLink: true },
    );
    return assertValidCharacterLibraryEntry(JSON.parse(contents));
  } catch (error) {
    throw asCharacterLibraryProblem(error, "character_library.entry_invalid");
  }
}

async function writeEntryDocument(
  directoryPath: string,
  document: CharacterLibraryEntryDocument,
): Promise<void> {
  await writeJsonAtomically(join(directoryPath, "entry.json"), document);
}

async function writeJsonAtomically(path: string, value: unknown): Promise<void> {
  const temporaryPath = `${path}.${randomUUID()}.tmp`;
  let handle: Awaited<ReturnType<typeof open>> | null = null;
  try {
    handle = await open(temporaryPath, "wx", 0o600);
    await handle.writeFile(`${JSON.stringify(value, null, 2)}\n`, "utf8");
    await handle.sync();
    await handle.close();
    handle = null;
    await rename(temporaryPath, path);
    await syncDirectory(dirname(path));
  } catch (error) {
    await handle?.close();
    try {
      await rm(temporaryPath, { force: true });
    } catch {
      // The original problem remains the useful classification.
    }
    throw error;
  }
}

async function syncDirectory(path: string): Promise<void> {
  const handle = await open(path, "r");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function reserveEntryDirectory(
  rootPath: string,
  requestedName: string,
): Promise<{ directoryPath: string; name: string }> {
  const folderStem = entryDirectoryStem(requestedName);
  for (let suffix = 1; suffix <= 10_000; suffix += 1) {
    const directoryName = suffix === 1 ? folderStem : `${folderStem} ${suffix}`;
    const candidate = join(rootPath, directoryName);
    try {
      await mkdir(candidate);
      return {
        directoryPath: candidate,
        name: suffix === 1 ? requestedName : `${requestedName} ${suffix}`,
      };
    } catch (error) {
      if (hasCode(error, "EEXIST")) {
        continue;
      }
      throw error;
    }
  }
  throw new CharacterLibraryProblem("character_library.save_failed");
}

function entryDirectoryStem(name: string): string {
  const normalized = name
    .normalize("NFC")
    .replace(/[\\/:\u0000-\u001f\u007f]/gu, "－")
    .trim();
  return normalized.length === 0 ? "角色" : normalized.slice(0, maximumCharacterLibraryNameLength);
}

function requiredLibraryName(value: string): string {
  const name = requiredLibraryText(value);
  if (name.length > maximumCharacterLibraryNameLength || /[\\/:\u0000-\u001f\u007f]/u.test(name)) {
    throw new CharacterLibraryProblem("character_library.name_invalid");
  }
  return name;
}

function requiredLibraryText(value: string): string {
  const normalized = value.trim();
  if (
    normalized.length === 0 ||
    normalized.length > 4_096 ||
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(normalized)
  ) {
    throw new CharacterLibraryProblem("character_library.entry_invalid");
  }
  return normalized;
}

async function requireRealDirectory(path: string): Promise<string> {
  const metadata = await lstat(path);
  if (!metadata.isDirectory() || metadata.isSymbolicLink()) {
    throw new CharacterLibraryProblem("character_library.unavailable");
  }
  const resolved = await realpath(path);
  const resolvedMetadata = await lstat(resolved);
  if (!resolvedMetadata.isDirectory() || resolvedMetadata.isSymbolicLink()) {
    throw new CharacterLibraryProblem("character_library.unavailable");
  }
  return resolved;
}

async function directoryExists(path: string): Promise<boolean> {
  try {
    return (await lstat(path)).isDirectory();
  } catch (error) {
    if (hasCode(error, "ENOENT")) {
      return false;
    }
    throw error;
  }
}

function isCharacterLibrarySettingsDocument(
  value: unknown,
): value is CharacterLibrarySettingsDocument {
  return (
    typeof value === "object" &&
    value !== null &&
    Object.keys(value).length === 2 &&
    "schemaVersion" in value &&
    value.schemaVersion === characterLibrarySettingsSchemaVersion &&
    "rootPath" in value &&
    typeof value.rootPath === "string" &&
    value.rootPath.length > 0
  );
}

function asCharacterLibraryProblem(
  error: unknown,
  fallback: CharacterLibraryProblemCode,
): CharacterLibraryProblem {
  return error instanceof CharacterLibraryProblem
    ? error
    : new CharacterLibraryProblem(fallback, { cause: error });
}

function hasCode(error: unknown, code: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === code
  );
}
