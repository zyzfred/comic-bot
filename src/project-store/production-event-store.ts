import {
  constants as fileSystemConstants,
  type BigIntStats,
} from "node:fs";
import { lstat, open } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { join, resolve } from "node:path";
import { TextDecoder } from "node:util";

import {
  BoundedRegularFileProblem,
  readBoundedRegularFileBytesWithIdentity,
  type BoundedRegularFileIdentity,
} from "../node/bounded-regular-file";
import {
  assertStableDirectoryChain,
  captureStableDirectoryChain,
  StableDirectoryChainProblem,
  type StableDirectoryIdentity,
} from "../node/stable-directory-chain";

export interface PersistedProductionEvent {
  cursor: number;
  type: string;
  projectId: string;
  occurredAt: string;
  sourceId?: string;
  episodeId?: string;
  deliveryId?: string;
  operationId?: string;
  runId?: string;
  phase?: "preparing" | "cache_check" | "agent" | "validating" | "saving";
}

export type PendingProductionEvent = Omit<PersistedProductionEvent, "cursor">;

export interface ProductionEventStoreSnapshot {
  cursor: number;
  events: PersistedProductionEvent[];
}

export class ProductionEventStoreProblem extends Error {
  constructor(
    readonly code:
      | "production_event.conflict"
      | "production_event.invalid"
      | "production_event.layout_invalid"
      | "production_event.not_open"
      | "production_event.resource_limit"
      | "production_event.secret_detected"
      | "production_event.unavailable",
    options?: ErrorOptions,
  ) {
    super(code, options);
    this.name = "ProductionEventStoreProblem";
  }
}

interface OpenProductionEventLog {
  accepting: boolean;
  cursor: number;
  directoryChain: StableDirectoryIdentity[];
  durableBytes: number;
  fileIdentity: BoundedRegularFileIdentity | null;
  events: PersistedProductionEvent[];
  filePath: string;
  packagePath: string;
  problem: ProductionEventStoreProblem | null;
  projectId: string;
  tail: Promise<void>;
}

const maximumLogBytes = 64 * 1024 * 1024;
const maximumEventRecords = 131_072;

export class ProductionEventStore {
  private readonly openingLogs = new Set<string>();
  private readonly openLogs = new Map<string, OpenProductionEventLog>();

  async open(
    packagePath: string,
    projectId: string,
  ): Promise<ProductionEventStoreSnapshot> {
    const key = resolve(packagePath);
    if (this.openLogs.has(key) || this.openingLogs.has(key)) {
      throw new ProductionEventStoreProblem("production_event.conflict");
    }
    this.openingLogs.add(key);
    try {
      assertProjectId(projectId);
      const logsPath = join(key, "logs");
      await assertRealDirectory(key);
      await assertRealDirectory(logsPath);
      const filePath = join(logsPath, "production.jsonl");
      const directoryChain = await captureStableDirectoryChain(key, filePath);
      const loaded = await readEventsIfPresent(
        filePath,
        projectId,
        directoryChain,
      );
      if (loaded.fileIdentity === null) {
        loaded.fileIdentity = await createEmptyEventLog(
          filePath,
          logsPath,
          directoryChain,
        );
      }
      await assertStableDirectoryChain(directoryChain);
      const events = loaded.events;
      const cursor = events.at(-1)?.cursor ?? 0;
      this.openLogs.set(key, {
        accepting: true,
        cursor,
        directoryChain,
        durableBytes: loaded.byteLength,
        fileIdentity: loaded.fileIdentity,
        events,
        filePath,
        packagePath: key,
        problem: null,
        projectId,
        tail: Promise.resolve(),
      });
      return { cursor, events: events.map(copyEvent) };
    } catch (error) {
      throw asStoreProblem(error);
    } finally {
      this.openingLogs.delete(key);
    }
  }

  append(
    packagePath: string,
    pendingEvent: PendingProductionEvent,
  ): PersistedProductionEvent {
    const state = this.requireOpen(packagePath);
    if (!state.accepting) {
      throw new ProductionEventStoreProblem("production_event.not_open");
    }
    if (state.problem !== null) {
      throw state.problem;
    }
    if (state.cursor >= maximumEventRecords) {
      throw new ProductionEventStoreProblem("production_event.resource_limit");
    }
    const event: PersistedProductionEvent = {
      ...pendingEvent,
      cursor: state.cursor + 1,
    };
    assertEvent(event, state.projectId, event.cursor);
    state.cursor = event.cursor;
    state.events.push(event);
    state.tail = state.tail.then(async () => {
      if (state.problem !== null) {
        return;
      }
      try {
        await appendEventRecord(state, event);
      } catch (error) {
        state.problem = asStoreProblem(error);
      }
    });
    return copyEvent(event);
  }

  async flush(packagePath: string): Promise<void> {
    const state = this.requireOpen(packagePath);
    await state.tail;
    if (state.problem !== null) {
      throw state.problem;
    }
  }

  async close(packagePath: string): Promise<void> {
    const key = resolve(packagePath);
    const state = this.requireOpen(key);
    state.accepting = false;
    try {
      await this.flush(key);
    } finally {
      this.openLogs.delete(key);
    }
  }

  private requireOpen(packagePath: string): OpenProductionEventLog {
    const state = this.openLogs.get(resolve(packagePath));
    if (state === undefined) {
      throw new ProductionEventStoreProblem("production_event.not_open");
    }
    return state;
  }
}

async function readEventsIfPresent(
  filePath: string,
  projectId: string,
  directoryChain: readonly StableDirectoryIdentity[],
): Promise<{
  byteLength: number;
  events: PersistedProductionEvent[];
  fileIdentity: BoundedRegularFileIdentity | null;
}> {
  let bytes: Buffer;
  let identity: BoundedRegularFileIdentity;
  try {
    await assertStableDirectoryChain(directoryChain);
    ({ bytes, identity } = await readBoundedRegularFileBytesWithIdentity(
      filePath,
      maximumLogBytes,
      { requireSingleLink: true },
    ));
  } catch (error) {
    if (
      error instanceof BoundedRegularFileProblem &&
      error.reason === "missing"
    ) {
      return { byteLength: 0, events: [], fileIdentity: null };
    }
    throw asStoreProblem(error);
  }
  if (bytes.byteLength === 0) {
    return {
      byteLength: 0,
      events: [],
      fileIdentity: identity,
    };
  }
  const finalNewlineOffset = bytes.lastIndexOf(0x0a);
  if (finalNewlineOffset !== bytes.byteLength - 1) {
    const retainedBytes = finalNewlineOffset + 1;
    identity = await truncateCrashTail(
      filePath,
      identity,
      retainedBytes,
      directoryChain,
    );
    bytes = bytes.subarray(0, retainedBytes);
  }
  if (bytes.byteLength === 0) {
    return {
      byteLength: 0,
      events: [],
      fileIdentity: identity,
    };
  }
  let recordCount = 0;
  for (const byte of bytes) {
    if (byte === 0x0a && (recordCount += 1) > maximumEventRecords) {
      throw new ProductionEventStoreProblem(
        "production_event.resource_limit",
      );
    }
  }
  const serialized = decodeStoredUtf8(bytes);
  const lines = serialized.slice(0, -1).split("\n");
  const events: PersistedProductionEvent[] = [];
  for (const [index, line] of lines.entries()) {
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch (error) {
      throw new ProductionEventStoreProblem("production_event.invalid", {
        cause: error,
      });
    }
    assertEvent(value, projectId, index + 1);
    events.push(value);
  }
  return {
    byteLength: bytes.byteLength,
    events,
    fileIdentity: identity,
  };
}

async function truncateCrashTail(
  filePath: string,
  expectedIdentity: BoundedRegularFileIdentity,
  retainedBytes: number,
  directoryChain: readonly StableDirectoryIdentity[],
): Promise<BoundedRegularFileIdentity> {
  await assertStableDirectoryChain(directoryChain);
  let handle: FileHandle | null = null;
  try {
    handle = await open(
      filePath,
      fileSystemConstants.O_WRONLY | fileSystemConstants.O_NOFOLLOW,
    );
    const opened = await handle.stat({ bigint: true });
    if (
      !opened.isFile() ||
      opened.nlink !== 1n ||
      opened.dev !== expectedIdentity.device ||
      opened.ino !== expectedIdentity.inode ||
      opened.size !== expectedIdentity.size
    ) {
      throw new ProductionEventStoreProblem("production_event.conflict");
    }
    await handle.truncate(retainedBytes);
    await handle.sync();
    const retained = await handle.stat({ bigint: true });
    if (
      !retained.isFile() ||
      retained.nlink !== 1n ||
      retained.dev !== expectedIdentity.device ||
      retained.ino !== expectedIdentity.inode ||
      retained.size !== BigInt(retainedBytes)
    ) {
      throw new ProductionEventStoreProblem("production_event.conflict");
    }
    await assertStableDirectoryChain(directoryChain);
    return snapshotFile(retained);
  } finally {
    await handle?.close();
  }
}

async function createEmptyEventLog(
  filePath: string,
  logsPath: string,
  directoryChain: readonly StableDirectoryIdentity[],
): Promise<BoundedRegularFileIdentity> {
  await assertStableDirectoryChain(directoryChain);
  let handle: FileHandle | null = null;
  try {
    handle = await open(
      filePath,
      fileSystemConstants.O_WRONLY |
        fileSystemConstants.O_CREAT |
        fileSystemConstants.O_EXCL |
        fileSystemConstants.O_NOFOLLOW,
      0o600,
    );
    await handle.sync();
    const metadata = await handle.stat({ bigint: true });
    if (
      !metadata.isFile() ||
      metadata.nlink !== 1n ||
      metadata.size !== 0n
    ) {
      throw new ProductionEventStoreProblem(
        "production_event.layout_invalid",
      );
    }
    await assertStableDirectoryChain(directoryChain);
    await syncDirectory(logsPath);
    return snapshotFile(metadata);
  } finally {
    await handle?.close();
  }
}

function decodeStoredUtf8(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch (error) {
    throw new ProductionEventStoreProblem("production_event.invalid", {
      cause: error,
    });
  }
}

async function appendEventRecord(
  state: OpenProductionEventLog,
  event: PersistedProductionEvent,
): Promise<void> {
  await assertStableDirectoryChain(state.directoryChain);
  const serialized = Buffer.from(`${JSON.stringify(event)}\n`, "utf8");
  if (state.durableBytes + serialized.byteLength > maximumLogBytes) {
    throw new ProductionEventStoreProblem("production_event.resource_limit");
  }
  const create = state.fileIdentity === null;
  const flags =
    fileSystemConstants.O_WRONLY |
    fileSystemConstants.O_APPEND |
    fileSystemConstants.O_NOFOLLOW |
    (create ? fileSystemConstants.O_CREAT | fileSystemConstants.O_EXCL : 0);
  let handle: FileHandle | null = null;
  try {
    handle = await open(state.filePath, flags, 0o600);
    const metadata = await handle.stat({ bigint: true });
    if (
      !metadata.isFile() ||
      metadata.nlink !== 1n ||
      metadata.size !== BigInt(state.durableBytes) ||
      (state.fileIdentity !== null &&
        (metadata.ctimeNs !== state.fileIdentity.changedAtNanoseconds ||
          metadata.dev !== state.fileIdentity.device ||
          metadata.nlink !== state.fileIdentity.hardLinkCount ||
          metadata.ino !== state.fileIdentity.inode ||
          metadata.mtimeNs !== state.fileIdentity.modifiedAtNanoseconds ||
          metadata.size !== state.fileIdentity.size))
    ) {
      throw new ProductionEventStoreProblem(
        state.fileIdentity === null
          ? "production_event.layout_invalid"
          : "production_event.conflict",
      );
    }
    const { bytesWritten } = await handle.write(
      serialized,
      0,
      serialized.byteLength,
      null,
    );
    if (bytesWritten !== serialized.byteLength) {
      throw new ProductionEventStoreProblem("production_event.unavailable");
    }
    await handle.sync();
    const persisted = await handle.stat({ bigint: true });
    if (
      !persisted.isFile() ||
      persisted.nlink !== 1n ||
      persisted.dev !== metadata.dev ||
      persisted.ino !== metadata.ino ||
      persisted.size !== BigInt(state.durableBytes + serialized.byteLength)
    ) {
      throw new ProductionEventStoreProblem("production_event.conflict");
    }
    await assertStableDirectoryChain(state.directoryChain);
    state.durableBytes += serialized.byteLength;
    state.fileIdentity = snapshotFile(persisted);
  } finally {
    await handle?.close();
  }
  if (create) {
    await syncDirectory(join(state.packagePath, "logs"));
  }
}

function snapshotFile(metadata: BigIntStats): BoundedRegularFileIdentity {
  return {
    changedAtNanoseconds: metadata.ctimeNs,
    device: metadata.dev,
    hardLinkCount: metadata.nlink,
    inode: metadata.ino,
    modifiedAtNanoseconds: metadata.mtimeNs,
    size: metadata.size,
  };
}

async function syncDirectory(path: string): Promise<void> {
  const handle = await open(path, fileSystemConstants.O_RDONLY);
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

function assertEvent(
  value: unknown,
  projectId: string,
  expectedCursor: number,
): asserts value is PersistedProductionEvent {
  if (
    value === null ||
    typeof value !== "object" ||
    (Object.getPrototypeOf(value) !== Object.prototype &&
      Object.getPrototypeOf(value) !== null)
  ) {
    throw new ProductionEventStoreProblem("production_event.invalid");
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  const allowedKeys = new Set([
    "cursor",
    "type",
    "projectId",
    "occurredAt",
    "sourceId",
    "episodeId",
    "deliveryId",
    "operationId",
    "runId",
    "phase",
  ]);
  const unknownKeys = keys.filter((key) => !allowedKeys.has(key));
  if (unknownKeys.some(isSensitiveFieldName)) {
    throw new ProductionEventStoreProblem(
      "production_event.secret_detected",
    );
  }
  if (
    unknownKeys.length > 0 ||
    !Number.isSafeInteger(record.cursor) ||
    record.cursor !== expectedCursor ||
    typeof record.type !== "string" ||
    record.type.length > 128 ||
    !/^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+$/u.test(record.type) ||
    record.projectId !== projectId ||
    typeof record.occurredAt !== "string" ||
    !isCanonicalTimestamp(record.occurredAt) ||
    ("sourceId" in record &&
      (typeof record.sourceId !== "string" ||
        !/^source_[A-Za-z0-9_-]{1,153}$/u.test(record.sourceId))) ||
    ("episodeId" in record &&
      (typeof record.episodeId !== "string" ||
        !/^episode_[A-Za-z0-9_-]{1,152}$/u.test(record.episodeId))) ||
    ("deliveryId" in record &&
      (typeof record.deliveryId !== "string" ||
        !/^delivery_[a-f0-9]{64}$/u.test(record.deliveryId))) ||
    ("operationId" in record &&
      (typeof record.operationId !== "string" ||
        !/^operation_[a-f0-9]{64}$/u.test(record.operationId))) ||
    ("runId" in record &&
      (typeof record.runId !== "string" ||
        !/^agent_run_[A-Za-z0-9_-]{1,150}$/u.test(record.runId))) ||
    ("phase" in record &&
      record.phase !== "preparing" &&
      record.phase !== "cache_check" &&
      record.phase !== "agent" &&
      record.phase !== "validating" &&
      record.phase !== "saving")
  ) {
    throw new ProductionEventStoreProblem("production_event.invalid");
  }
}

function isSensitiveFieldName(key: string): boolean {
  return /(?:authorization|cookie|credential|password|secret|token|api[_-]?key)/iu.test(
    key,
  );
}

function isCanonicalTimestamp(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(value)) {
    return false;
  }
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString() === value;
}

function assertProjectId(projectId: string): void {
  if (!/^project_[A-Za-z0-9_-]{1,153}$/u.test(projectId)) {
    throw new ProductionEventStoreProblem("production_event.invalid");
  }
}

async function assertRealDirectory(path: string): Promise<void> {
  try {
    const metadata = await lstat(path);
    if (metadata.isSymbolicLink() || !metadata.isDirectory()) {
      throw new ProductionEventStoreProblem(
        "production_event.layout_invalid",
      );
    }
  } catch (error) {
    throw asStoreProblem(error, "production_event.layout_invalid");
  }
}

function copyEvent(event: PersistedProductionEvent): PersistedProductionEvent {
  return { ...event };
}

function asStoreProblem(
  error: unknown,
  fallback: ProductionEventStoreProblem["code"] =
    "production_event.unavailable",
): ProductionEventStoreProblem {
  if (error instanceof BoundedRegularFileProblem) {
    const code: ProductionEventStoreProblem["code"] =
      error.reason === "too_large"
        ? "production_event.resource_limit"
        : error.reason === "symlink" || error.reason === "not_regular"
          ? "production_event.layout_invalid"
          : error.reason === "changed"
            ? "production_event.conflict"
            : fallback;
    return new ProductionEventStoreProblem(code, { cause: error });
  }
  if (error instanceof StableDirectoryChainProblem) {
    return new ProductionEventStoreProblem(
      error.reason === "changed"
        ? "production_event.conflict"
        : "production_event.layout_invalid",
      { cause: error },
    );
  }
  if (hasErrorCode(error, "EEXIST") || hasErrorCode(error, "ENOENT")) {
    return new ProductionEventStoreProblem("production_event.conflict", {
      cause: error,
    });
  }
  return error instanceof ProductionEventStoreProblem
    ? error
    : new ProductionEventStoreProblem(fallback, { cause: error });
}

function hasErrorCode(error: unknown, code: string): boolean {
  return (
    error !== null &&
    typeof error === "object" &&
    "code" in error &&
    error.code === code
  );
}
