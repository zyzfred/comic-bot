import { constants as fileSystemConstants } from "node:fs";
import {
  link,
  lstat,
  open,
  opendir,
  rename,
  rm,
  unlink,
} from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { TextDecoder } from "node:util";

import {
  assertAgentRunDocument,
  assertAgentRunEvent,
  serializeAgentRunDocument,
  serializeAgentRunEvent,
} from "../shared/agent-run-contract";
import type {
  AgentRunDocument,
  AgentRunEvent,
  AgentRunOutput,
  AgentRunProblem,
  AgentRunUsage,
} from "../shared/agent-run-contract";
import {
  BoundedRegularFileProblem,
  readBoundedRegularFileBytes,
} from "../node/bounded-regular-file";

export type AgentRunTerminalOutcome =
  | {
      status: "succeeded";
      finishedAt: string;
      output: AgentRunOutput;
      usage?: AgentRunUsage;
    }
  | {
      status: "failed";
      finishedAt: string;
      problem: AgentRunProblem;
      usage?: AgentRunUsage;
    }
  | {
      status: "cancelled";
      finishedAt: string;
      problem: AgentRunProblem;
    };

export interface AgentRunStoreOptions {
  now?: () => string;
  onOperation?(operation: "runs.scan", count: number): void;
}

export interface AgentRunRecoverySnapshot {
  runs: AgentRunDocument[];
  recoveredRuns: AgentRunDocument[];
}

export interface AgentRunRetryCriteria {
  sourceId: string;
  profileId: string;
  cacheFingerprint: string;
}

const maximumDocumentBytes = 2 * 1024 * 1024;
const maximumEventsBytes = 8 * 1024 * 1024;
const maximumEventRecords = 4_096;
const maximumRunDirectoryEntries = 8_192;
const maximumRunDocuments = 4_096;
const mutationTails = new Map<string, Promise<void>>();

export class AgentRunStoreProblem extends Error {
  constructor(
    readonly code:
      | "agent_run.already_exists"
      | "agent_run.conflict"
      | "agent_run.invalid"
      | "agent_run.layout_invalid"
      | "agent_run.not_found"
      | "agent_run.resource_limit",
    options?: ErrorOptions,
  ) {
    super(code, options);
    this.name = "AgentRunStoreProblem";
  }
}

export class AgentRunStore {
  constructor(private readonly options: AgentRunStoreOptions = {}) {}

  async begin(
    packagePath: string,
    projectId: string,
    runningDocument: AgentRunDocument,
  ): Promise<AgentRunDocument> {
    return withAgentRunMutation(packagePath, async () => {
      const document = validateRunningDocument(projectId, runningDocument);
      const runsPath = await assertRunsDirectory(packagePath);
      const documentPath = join(runsPath, `${document.id}.json`);
      const eventsPath = join(runsPath, `${document.id}.events.jsonl`);
      await assertPathMissing(documentPath);
      await assertPathMissing(eventsPath);
      const existingRecords = await scanRunRecords(packagePath, projectId);
      assertRetryLineages([
        ...existingRecords.map((record) => record.document),
        document,
      ]);

      const startedEvent: AgentRunEvent = {
        schemaVersion: 2,
        runId: document.id,
        sequence: 1,
        type: "started",
        occurredAt: document.startedAt,
      };
      let eventCreated = false;
      try {
        await appendSerializedEvent(
          eventsPath,
          serializeAgentRunEvent(startedEvent),
          true,
        );
        eventCreated = true;
        await atomicCreateFile(
          documentPath,
          serializeAgentRunDocument(document),
        );
        return document;
      } catch (error) {
        if (eventCreated) {
          await unlinkIfPresent(eventsPath);
          await syncDirectory(runsPath);
        }
        throw asStoreProblem(error);
      }
    });
  }

  async finish(
    packagePath: string,
    projectId: string,
    runId: string,
    outcome: AgentRunTerminalOutcome,
  ): Promise<AgentRunDocument> {
    assertRunId(runId);
    const runsPath = await assertRunsDirectory(packagePath);
    const documentPath = join(runsPath, `${runId}.json`);
    const eventsPath = join(runsPath, `${runId}.events.jsonl`);
    try {
      const document = await readRunDocument(documentPath, projectId, runId);
      const events = await readRunEvents(eventsPath, runId);
      assertDocumentMatchesEvents(document, events);
      if (document.status !== "running" || events.at(-1)?.type !== "started") {
        throw new AgentRunStoreProblem("agent_run.conflict");
      }
      const terminalEvent = terminalEventFor(runId, events.length + 1, outcome);
      const terminalDocument = terminalDocumentFor(document, terminalEvent);
      await appendSerializedEvent(
        eventsPath,
        serializeAgentRunEvent(terminalEvent),
        false,
      );
      await atomicReplaceFile(
        documentPath,
        serializeAgentRunDocument(terminalDocument),
      );
      return terminalDocument;
    } catch (error) {
      throw asStoreProblem(error);
    }
  }

  async recoverInterrupted(
    packagePath: string,
    projectId: string,
  ): Promise<AgentRunDocument[]> {
    return (await this.recoverInterruptedWithSnapshot(packagePath, projectId))
      .recoveredRuns;
  }

  async recoverInterruptedWithSnapshot(
    packagePath: string,
    projectId: string,
  ): Promise<AgentRunRecoverySnapshot> {
    try {
      this.options.onOperation?.("runs.scan", 1);
      const records = await scanRunRecords(packagePath, projectId, true);
      const recoverable = records.filter(
        ({ document }) => document.status === "running",
      );
      const recovered: AgentRunDocument[] = [];
      for (const record of recoverable) {
        let terminalEvent = record.events.at(-1);
        if (terminalEvent === undefined) {
          throw new AgentRunStoreProblem("agent_run.invalid");
        }
        if (terminalEvent.type === "started") {
          terminalEvent = {
            schemaVersion: 2,
            runId: record.document.id,
            sequence: record.events.length + 1,
            type: "interrupted",
            occurredAt: interruptionOccurredAt(
              this.options.now?.() ?? new Date().toISOString(),
              record.document.startedAt,
            ),
            problem: {
              code: "agent.run_interrupted",
              messageKey:
                record.document.role === "character_designer"
                  ? "character_designs.failed"
                  : "script.analysis.interrupted",
              retryable: true,
            },
          };
          await appendSerializedEvent(
            record.eventsPath,
            serializeAgentRunEvent(terminalEvent),
            false,
          );
        }
        const terminalDocument = terminalDocumentFor(
          record.document,
          terminalEvent,
        );
        await atomicReplaceFile(
          record.documentPath,
          serializeAgentRunDocument(terminalDocument),
        );
        record.document = terminalDocument;
        recovered.push(terminalDocument);
      }
      return {
        runs: records.map(({ document }) => document),
        recoveredRuns: recovered,
      };
    } catch (error) {
      throw asStoreProblem(error);
    }
  }

  async findRetry(
    packagePath: string,
    projectId: string,
    criteria: AgentRunRetryCriteria,
  ): Promise<AgentRunDocument | null> {
    try {
      assertRetryCriteria(criteria);
      const records = await scanRunRecords(packagePath, projectId);
      const candidates = records
        .map(({ document }) => document)
        .filter(
          (document) =>
            (document.status === "succeeded" ||
              document.status === "failed" ||
              document.status === "cancelled") &&
            document.sourceId === criteria.sourceId &&
            document.profileId === criteria.profileId &&
            document.inputHashes.cache === criteria.cacheFingerprint,
        )
        .sort(compareRetryCandidates);
      return candidates[0] ?? null;
    } catch (error) {
      throw asStoreProblem(error);
    }
  }

  async read(
    packagePath: string,
    projectId: string,
    runId: string,
  ): Promise<AgentRunDocument | null> {
    try {
      assertRunId(runId);
      const runsPath = await assertRunsDirectory(packagePath);
      const document = await readRunDocument(
        join(runsPath, `${runId}.json`),
        projectId,
        runId,
      );
      const events = await readRunEvents(
        join(runsPath, `${runId}.events.jsonl`),
        runId,
      );
      assertDocumentMatchesEvents(document, events);
      return document;
    } catch (error) {
      const problem = asStoreProblem(error);
      if (problem.code === "agent_run.not_found") {
        return null;
      }
      throw problem;
    }
  }

  async inspectAll(
    packagePath: string,
    projectId: string,
  ): Promise<AgentRunDocument[]> {
    try {
      return (await scanRunRecords(packagePath, projectId)).map(
        ({ document }) => document,
      );
    } catch (error) {
      throw asStoreProblem(error);
    }
  }
}

function interruptionOccurredAt(now: string, startedAt: string): string {
  return Date.parse(now) < Date.parse(startedAt) ? startedAt : now;
}

function assertRetryCriteria(criteria: AgentRunRetryCriteria): void {
  if (
    !/^source_[A-Za-z0-9_-]{1,153}$/u.test(criteria.sourceId) ||
    !/^agent_profile_[A-Za-z0-9_-]{1,128}$/u.test(criteria.profileId) ||
    !/^[a-f0-9]{64}$/u.test(criteria.cacheFingerprint)
  ) {
    throw new AgentRunStoreProblem("agent_run.invalid");
  }
}

function assertRunId(runId: string): void {
  if (!/^agent_run_[A-Za-z0-9_-]{1,150}$/u.test(runId)) {
    throw new AgentRunStoreProblem("agent_run.invalid");
  }
}

function compareRetryCandidates(
  left: AgentRunDocument,
  right: AgentRunDocument,
): number {
  if (right.attempt !== left.attempt) {
    return right.attempt - left.attempt;
  }
  const byFinishedAt = (right.finishedAt ?? "").localeCompare(
    left.finishedAt ?? "",
  );
  if (byFinishedAt !== 0) {
    return byFinishedAt;
  }
  return right.id.localeCompare(left.id);
}

interface StoredRunRecord {
  document: AgentRunDocument;
  documentPath: string;
  events: AgentRunEvent[];
  eventsPath: string;
}

async function scanRunRecords(
  packagePath: string,
  projectId: string,
  recoverOrphanStarts = false,
): Promise<StoredRunRecord[]> {
  const runsPath = await assertRunsDirectory(packagePath);
  const documentIds: string[] = [];
  const eventIds = new Set<string>();
  const temporaryPaths: string[] = [];
  const directory = await opendir(runsPath);
  let entryCount = 0;
  for await (const entry of directory) {
    entryCount += 1;
    if (entryCount > maximumRunDirectoryEntries) {
      throw new AgentRunStoreProblem("agent_run.resource_limit");
    }
    if (entry.isSymbolicLink()) {
      throw new AgentRunStoreProblem("agent_run.layout_invalid");
    }
    if (!entry.isFile()) {
      throw new AgentRunStoreProblem("agent_run.layout_invalid");
    }
    if (
      /^\.agent_run_[A-Za-z0-9_-]{1,150}\.json\.tmp-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/u.test(
        entry.name,
      )
    ) {
      temporaryPaths.push(join(runsPath, entry.name));
      continue;
    }
    const documentMatch = /^(agent_run_[A-Za-z0-9_-]{1,150})\.json$/u.exec(
      entry.name,
    );
    if (documentMatch !== null) {
      documentIds.push(documentMatch[1]!);
      if (documentIds.length > maximumRunDocuments) {
        throw new AgentRunStoreProblem("agent_run.resource_limit");
      }
      continue;
    }
    const eventsMatch =
      /^(agent_run_[A-Za-z0-9_-]{1,150})\.events\.jsonl$/u.exec(entry.name);
    if (eventsMatch !== null) {
      eventIds.add(eventsMatch[1]!);
      continue;
    }
    throw new AgentRunStoreProblem("agent_run.layout_invalid");
  }
  const documentIdSet = new Set(documentIds);
  if (documentIds.some((runId) => !eventIds.has(runId))) {
    throw new AgentRunStoreProblem("agent_run.invalid");
  }
  const orphanEventIds = [...eventIds].filter(
    (runId) => !documentIdSet.has(runId),
  );
  if (orphanEventIds.length > 0 && !recoverOrphanStarts) {
    throw new AgentRunStoreProblem("agent_run.invalid");
  }

  const orphanEventPaths: string[] = [];
  for (const runId of orphanEventIds.sort()) {
    const eventsPath = join(runsPath, `${runId}.events.jsonl`);
    await assertOrphanEventCanBeDiscarded(eventsPath, runId);
    orphanEventPaths.push(eventsPath);
  }

  const records: StoredRunRecord[] = [];
  for (const runId of documentIds.sort()) {
    const documentPath = join(runsPath, `${runId}.json`);
    const eventsPath = join(runsPath, `${runId}.events.jsonl`);
    const document = await readRunDocument(documentPath, projectId, runId);
    const record = {
      document,
      documentPath,
      events: await readRunEvents(
        eventsPath,
        runId,
        recoverOrphanStarts && document.status === "running",
      ),
      eventsPath,
    };
    assertDocumentMatchesEvents(record.document, record.events);
    records.push(record);
  }
  assertRetryLineages(records.map((record) => record.document));
  const cleanupPaths = recoverOrphanStarts
    ? [...orphanEventPaths, ...temporaryPaths]
    : [];
  if (cleanupPaths.length > 0) {
    for (const path of cleanupPaths) {
      await unlink(path);
    }
    await syncDirectory(runsPath);
  }
  return records;
}

async function assertOrphanEventCanBeDiscarded(
  path: string,
  runId: string,
): Promise<void> {
  await assertSingleLinkRegularFile(path);
  const bytes = await readBoundedRegularFileBytes(path, maximumEventsBytes);
  await assertSingleLinkRegularFile(path);
  const finalNewlineOffset = bytes.lastIndexOf(0x0a);
  if (finalNewlineOffset < 0) {
    // No JSONL record is durable yet; reject any evidence that this was not
    // merely begin's interrupted first write before allowing cleanup.
    assertIncompleteOrphanFirstEvent(bytes, runId);
    return;
  }
  if (finalNewlineOffset !== bytes.byteLength - 1) {
    throw new AgentRunStoreProblem("agent_run.invalid");
  }
  const events = parseRunEvents(decodeStoredUtf8(bytes), runId);
  if (events.length !== 1 || events[0]?.type !== "started") {
    throw new AgentRunStoreProblem("agent_run.invalid");
  }
}

function assertIncompleteOrphanFirstEvent(
  bytes: Uint8Array,
  runId: string,
): void {
  const inspectable = new TextDecoder("utf-8").decode(bytes);
  if (hasEvidenceBeyondFirstStartedEvent(inspectable, runId)) {
    throw new AgentRunStoreProblem("agent_run.invalid");
  }

  let serialized: string;
  try {
    serialized = decodeStoredUtf8(bytes);
  } catch {
    return;
  }

  let value: unknown;
  try {
    value = JSON.parse(serialized) as unknown;
  } catch {
    return;
  }

  let event: AgentRunEvent;
  try {
    event = assertAgentRunEvent(value);
  } catch (error) {
    throw new AgentRunStoreProblem("agent_run.invalid", { cause: error });
  }
  if (
    event.runId !== runId ||
    event.sequence !== 1 ||
    event.type !== "started" ||
    serializeAgentRunEvent(event).slice(0, -1) !== serialized
  ) {
    throw new AgentRunStoreProblem("agent_run.invalid");
  }
}

function hasEvidenceBeyondFirstStartedEvent(
  serialized: string,
  runId: string,
): boolean {
  if (/\}\s*\{/u.test(serialized) || /(?:\{|,)\s*"(?:p|ou)/u.test(serialized)) {
    return true;
  }

  const typePrefix = /"type"\s*:\s*"([^"]*)/u.exec(serialized)?.[1];
  if (typePrefix !== undefined && !"started".startsWith(typePrefix)) {
    return true;
  }
  const recordedRunId = /"runId"\s*:\s*"([^"]*)"/u.exec(serialized)?.[1];
  if (recordedRunId !== undefined && recordedRunId !== runId) {
    return true;
  }
  const sequence = /"sequence"\s*:\s*(\d+)\s*(?:,|\})/u.exec(serialized)?.[1];
  return sequence !== undefined && sequence !== "1";
}

function assertRetryLineages(documents: readonly AgentRunDocument[]): void {
  const byId = new Map<string, AgentRunDocument>();
  for (const document of documents) {
    if (byId.has(document.id)) {
      throw new AgentRunStoreProblem("agent_run.conflict");
    }
    byId.set(document.id, document);
  }

  const childByParent = new Map<string, string>();
  const rootByFingerprint = new Map<string, string>();
  for (const document of documents) {
    if (document.attempt === 1) {
      if (document.retryOfRunId !== undefined) {
        throw new AgentRunStoreProblem("agent_run.conflict");
      }
      const fingerprint = retryLineageFingerprint(document);
      if (fingerprint !== null) {
        if (rootByFingerprint.has(fingerprint)) {
          throw new AgentRunStoreProblem("agent_run.conflict");
        }
        rootByFingerprint.set(fingerprint, document.id);
      }
      continue;
    }
    if (document.retryOfRunId === undefined) {
      throw new AgentRunStoreProblem("agent_run.conflict");
    }
    const parent = byId.get(document.retryOfRunId);
    if (
      parent === undefined ||
      parent.finishedAt === undefined ||
      parent.status === "queued" ||
      parent.status === "running" ||
      parent.status === "waiting_for_user" ||
      document.attempt !== parent.attempt + 1 ||
      document.sourceId !== parent.sourceId ||
      document.profileId !== parent.profileId ||
      document.inputHashes.cache !== parent.inputHashes.cache ||
      Date.parse(document.startedAt) < Date.parse(parent.finishedAt)
    ) {
      throw new AgentRunStoreProblem("agent_run.conflict");
    }
    if (childByParent.has(parent.id)) {
      throw new AgentRunStoreProblem("agent_run.conflict");
    }
    childByParent.set(parent.id, document.id);
  }
}

function retryLineageFingerprint(document: AgentRunDocument): string | null {
  const cache = document.inputHashes.cache;
  if (document.sourceId === undefined || cache === undefined) {
    return null;
  }
  return `${document.sourceId}\u0000${document.profileId}\u0000${cache}`;
}

function assertDocumentMatchesEvents(
  document: AgentRunDocument,
  events: readonly AgentRunEvent[],
): void {
  const lastEvent = events.at(-1);
  if (lastEvent === undefined) {
    throw new AgentRunStoreProblem("agent_run.invalid");
  }
  if (events[0]?.occurredAt !== document.startedAt) {
    throw new AgentRunStoreProblem("agent_run.invalid");
  }
  if (document.status === "running") {
    return;
  }
  if (lastEvent.type === "started") {
    throw new AgentRunStoreProblem("agent_run.invalid");
  }
  const {
    finishedAt: _finishedAt,
    output: _output,
    usage: _usage,
    problem: _problem,
    ...nonterminal
  } = document;
  const expected = terminalDocumentFor(
    { ...nonterminal, status: "running" },
    lastEvent,
  );
  if (
    serializeAgentRunDocument(expected) !== serializeAgentRunDocument(document)
  ) {
    throw new AgentRunStoreProblem("agent_run.invalid");
  }
}

function terminalEventFor(
  runId: string,
  sequence: number,
  outcome: AgentRunTerminalOutcome,
): AgentRunEvent {
  switch (outcome.status) {
    case "succeeded":
      return {
        schemaVersion: 2,
        runId,
        sequence,
        type: "succeeded",
        occurredAt: outcome.finishedAt,
        output: outcome.output,
        ...(outcome.usage === undefined ? {} : { usage: outcome.usage }),
      };
    case "failed":
      return {
        schemaVersion: 2,
        runId,
        sequence,
        type: "failed",
        occurredAt: outcome.finishedAt,
        problem: outcome.problem,
        ...(outcome.usage === undefined ? {} : { usage: outcome.usage }),
      };
    case "cancelled":
      return {
        schemaVersion: 2,
        runId,
        sequence,
        type: "cancelled",
        occurredAt: outcome.finishedAt,
        problem: outcome.problem,
      };
  }
}

function terminalDocumentFor(
  running: AgentRunDocument,
  event: AgentRunEvent,
): AgentRunDocument {
  switch (event.type) {
    case "succeeded":
      return assertAgentRunDocument({
        ...running,
        status: "succeeded",
        finishedAt: event.occurredAt,
        output: event.output,
        ...(event.usage === undefined ? {} : { usage: event.usage }),
      });
    case "failed":
      return assertAgentRunDocument({
        ...running,
        status: "failed",
        finishedAt: event.occurredAt,
        problem: event.problem,
        ...(event.usage === undefined ? {} : { usage: event.usage }),
      });
    case "cancelled":
      return assertAgentRunDocument({
        ...running,
        status: "cancelled",
        finishedAt: event.occurredAt,
        problem: event.problem,
      });
    case "interrupted":
      return assertAgentRunDocument({
        ...running,
        status: "cancelled",
        finishedAt: event.occurredAt,
        problem: event.problem,
        ...(event.usage === undefined ? {} : { usage: event.usage }),
      });
    case "started":
      throw new AgentRunStoreProblem("agent_run.invalid");
  }
}

function validateRunningDocument(
  projectId: string,
  candidate: AgentRunDocument,
): AgentRunDocument {
  try {
    const document = assertAgentRunDocument(candidate);
    if (document.projectId !== projectId || document.status !== "running") {
      throw new AgentRunStoreProblem("agent_run.conflict");
    }
    return document;
  } catch (error) {
    throw asStoreProblem(error);
  }
}

async function readRunDocument(
  path: string,
  projectId: string,
  runId: string,
): Promise<AgentRunDocument> {
  const serialized = await readStoredUtf8(path, maximumDocumentBytes);
  let value: unknown;
  try {
    value = JSON.parse(serialized) as unknown;
  } catch (error) {
    throw new AgentRunStoreProblem("agent_run.invalid", { cause: error });
  }
  const document = assertAgentRunDocument(value);
  if (
    document.id !== runId ||
    document.projectId !== projectId ||
    serializeAgentRunDocument(document) !== serialized
  ) {
    throw new AgentRunStoreProblem("agent_run.conflict");
  }
  return document;
}

async function readRunEvents(
  path: string,
  runId: string,
  recoverTornTail = false,
): Promise<AgentRunEvent[]> {
  await assertSingleLinkRegularFile(path);
  const bytes = await readBoundedRegularFileBytes(path, maximumEventsBytes);
  await assertSingleLinkRegularFile(path);
  if (bytes[bytes.byteLength - 1] !== 0x0a) {
    if (!recoverTornTail) {
      throw new AgentRunStoreProblem("agent_run.invalid");
    }
    const finalNewlineOffset = bytes.lastIndexOf(0x0a);
    if (finalNewlineOffset < 0) {
      throw new AgentRunStoreProblem("agent_run.invalid");
    }
    const serialized = decodeStoredUtf8(
      bytes.subarray(0, finalNewlineOffset + 1),
    );
    const events = parseRunEvents(serialized, runId);
    if (events.at(-1)?.type !== "started") {
      throw new AgentRunStoreProblem("agent_run.invalid");
    }
    await truncateRegularFile(path, bytes.byteLength, finalNewlineOffset + 1);
    return events;
  }
  return parseRunEvents(decodeStoredUtf8(bytes), runId);
}

function parseRunEvents(serialized: string, runId: string): AgentRunEvent[] {
  const lines = serialized.slice(0, -1).split("\n");
  if (lines.length > maximumEventRecords) {
    throw new AgentRunStoreProblem("agent_run.resource_limit");
  }
  if (lines.length === 0 || lines.some((line) => line.length === 0)) {
    throw new AgentRunStoreProblem("agent_run.invalid");
  }
  const events = lines.map((line) => {
    let value: unknown;
    try {
      value = JSON.parse(line) as unknown;
    } catch (error) {
      throw new AgentRunStoreProblem("agent_run.invalid", { cause: error });
    }
    const event = assertAgentRunEvent(value);
    if (serializeAgentRunEvent(event) !== `${line}\n`) {
      throw new AgentRunStoreProblem("agent_run.invalid");
    }
    return event;
  });
  assertEventSequence(events, runId);
  return events;
}

function assertEventSequence(
  events: readonly AgentRunEvent[],
  runId: string,
): void {
  let terminalSeen = false;
  for (const [index, event] of events.entries()) {
    if (
      event.runId !== runId ||
      event.sequence !== index + 1 ||
      (index === 0 ? event.type !== "started" : event.type === "started") ||
      terminalSeen
    ) {
      throw new AgentRunStoreProblem("agent_run.invalid");
    }
    terminalSeen = event.type !== "started";
  }
}

async function readStoredUtf8(
  path: string,
  maximumBytes: number,
): Promise<string> {
  const bytes = await readBoundedRegularFileBytes(path, maximumBytes);
  return decodeStoredUtf8(bytes);
}

function decodeStoredUtf8(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch (error) {
    throw new AgentRunStoreProblem("agent_run.invalid", { cause: error });
  }
}

async function truncateRegularFile(
  path: string,
  expectedBytes: number,
  retainedBytes: number,
): Promise<void> {
  const metadata = await lstat(path);
  if (metadata.isSymbolicLink() || !metadata.isFile() || metadata.nlink !== 1) {
    throw new AgentRunStoreProblem("agent_run.layout_invalid");
  }
  if (metadata.size !== expectedBytes) {
    throw new AgentRunStoreProblem("agent_run.conflict");
  }

  let handle: FileHandle | null = null;
  try {
    handle = await open(
      path,
      fileSystemConstants.O_WRONLY | fileSystemConstants.O_NOFOLLOW,
    );
    const opened = await handle.stat();
    if (
      !opened.isFile() ||
      opened.nlink !== 1 ||
      opened.dev !== metadata.dev ||
      opened.ino !== metadata.ino ||
      opened.size !== expectedBytes
    ) {
      throw new AgentRunStoreProblem("agent_run.conflict");
    }
    await handle.truncate(retainedBytes);
    await handle.sync();
  } finally {
    await handle?.close();
  }
}

async function assertRunsDirectory(packagePath: string): Promise<string> {
  const agentsPath = join(packagePath, "agents");
  const runsPath = join(agentsPath, "runs");
  await assertRealDirectory(packagePath);
  await assertRealDirectory(agentsPath);
  await assertRealDirectory(runsPath);
  return runsPath;
}

async function assertRealDirectory(path: string): Promise<void> {
  try {
    const metadata = await lstat(path);
    if (metadata.isSymbolicLink() || !metadata.isDirectory()) {
      throw new AgentRunStoreProblem("agent_run.layout_invalid");
    }
  } catch (error) {
    throw asStoreProblem(error, "agent_run.layout_invalid");
  }
}

async function assertSingleLinkRegularFile(path: string): Promise<void> {
  try {
    const metadata = await lstat(path);
    if (
      metadata.isSymbolicLink() ||
      !metadata.isFile() ||
      metadata.nlink !== 1
    ) {
      throw new AgentRunStoreProblem("agent_run.layout_invalid");
    }
  } catch (error) {
    throw asStoreProblem(error, "agent_run.layout_invalid");
  }
}

async function assertPathMissing(path: string): Promise<void> {
  try {
    await lstat(path);
  } catch (error) {
    if (hasErrorCode(error, "ENOENT")) {
      return;
    }
    throw asStoreProblem(error);
  }
  throw new AgentRunStoreProblem("agent_run.already_exists");
}

async function appendSerializedEvent(
  path: string,
  serialized: string,
  create: boolean,
): Promise<void> {
  const flags =
    fileSystemConstants.O_WRONLY |
    fileSystemConstants.O_APPEND |
    fileSystemConstants.O_NOFOLLOW |
    (create ? fileSystemConstants.O_CREAT | fileSystemConstants.O_EXCL : 0);
  let handle: FileHandle | null = null;
  try {
    handle = await open(path, flags, 0o600);
    const metadata = await handle.stat();
    if (!metadata.isFile() || metadata.nlink !== 1) {
      throw new AgentRunStoreProblem("agent_run.layout_invalid");
    }
    await handle.writeFile(serialized, "utf8");
    await handle.sync();
  } finally {
    await handle?.close();
  }
  if (create) {
    await syncDirectory(dirname(path));
  }
}

async function atomicCreateFile(path: string, contents: string): Promise<void> {
  const directory = dirname(path);
  const temporaryPath = join(
    directory,
    `.${basename(path)}.tmp-${randomUUID()}`,
  );
  let handle: FileHandle | null = null;
  try {
    handle = await open(
      temporaryPath,
      fileSystemConstants.O_WRONLY |
        fileSystemConstants.O_CREAT |
        fileSystemConstants.O_EXCL |
        fileSystemConstants.O_NOFOLLOW,
      0o600,
    );
    await handle.writeFile(contents, "utf8");
    await handle.sync();
    await handle.close();
    handle = null;
    await link(temporaryPath, path);
    await syncDirectory(directory);
  } finally {
    await handle?.close();
    await rm(temporaryPath, { force: true });
  }
}

async function atomicReplaceFile(
  path: string,
  contents: string,
): Promise<void> {
  const metadata = await lstat(path);
  if (metadata.isSymbolicLink() || !metadata.isFile()) {
    throw new AgentRunStoreProblem("agent_run.layout_invalid");
  }
  const directory = dirname(path);
  const temporaryPath = join(
    directory,
    `.${basename(path)}.tmp-${randomUUID()}`,
  );
  let handle: FileHandle | null = null;
  try {
    handle = await open(
      temporaryPath,
      fileSystemConstants.O_WRONLY |
        fileSystemConstants.O_CREAT |
        fileSystemConstants.O_EXCL |
        fileSystemConstants.O_NOFOLLOW,
      0o600,
    );
    await handle.writeFile(contents, "utf8");
    await handle.sync();
    await handle.close();
    handle = null;
    const current = await lstat(path);
    if (
      current.isSymbolicLink() ||
      !current.isFile() ||
      current.dev !== metadata.dev ||
      current.ino !== metadata.ino
    ) {
      throw new AgentRunStoreProblem("agent_run.conflict");
    }
    await rename(temporaryPath, path);
    await syncDirectory(directory);
  } finally {
    await handle?.close();
    await rm(temporaryPath, { force: true });
  }
}

async function syncDirectory(path: string): Promise<void> {
  const handle = await open(path, fileSystemConstants.O_RDONLY);
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function unlinkIfPresent(path: string): Promise<void> {
  try {
    await unlink(path);
  } catch (error) {
    if (!hasErrorCode(error, "ENOENT")) {
      throw error;
    }
  }
}

function asStoreProblem(
  error: unknown,
  fallback: AgentRunStoreProblem["code"] = "agent_run.invalid",
): AgentRunStoreProblem {
  if (error instanceof AgentRunStoreProblem) {
    return error;
  }
  if (error instanceof BoundedRegularFileProblem) {
    const code: AgentRunStoreProblem["code"] =
      error.reason === "too_large"
        ? "agent_run.resource_limit"
        : error.reason === "symlink" || error.reason === "not_regular"
          ? "agent_run.layout_invalid"
          : error.reason === "missing"
            ? "agent_run.not_found"
            : error.reason === "changed"
              ? "agent_run.conflict"
              : fallback;
    return new AgentRunStoreProblem(code, { cause: error });
  }
  if (
    error instanceof Error &&
    "code" in error &&
    error.code === "agent_run.resource_limit"
  ) {
    return new AgentRunStoreProblem("agent_run.resource_limit", {
      cause: error,
    });
  }
  if (hasErrorCode(error, "EEXIST")) {
    return new AgentRunStoreProblem("agent_run.already_exists", {
      cause: error,
    });
  }
  return new AgentRunStoreProblem(fallback, { cause: error });
}

function hasErrorCode(error: unknown, code: string): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    (error as NodeJS.ErrnoException).code === code
  );
}

async function withAgentRunMutation<T>(
  packagePath: string,
  operation: () => Promise<T>,
): Promise<T> {
  const previous = mutationTails.get(packagePath) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  mutationTails.set(packagePath, current);
  await previous.catch(() => undefined);
  try {
    return await operation();
  } finally {
    release();
    if (mutationTails.get(packagePath) === current) {
      mutationTails.delete(packagePath);
    }
  }
}
