import { isAbsolute } from "node:path";

import type { LocalBatchAgentFailureDiagnostic } from "../agents/local-batch-agent-runner";
import {
  safeBeginBatchAgentDiagnosticSession,
  safeReplaceBatchAgentDiagnostic,
} from "../node/darwin-safe-delivery-fs";

const maximumDiagnosticBytes = 2_048;

export interface BatchAgentDiagnosticStoreOptions {
  now?: () => Date;
}

export class BatchAgentDiagnosticStore {
  readonly #applicationSupportDirectory: string;
  readonly #now: () => Date;
  readonly #sessionGeneration: Promise<string>;
  #nextSequence = 0;
  #latestWrite: Promise<void>;
  #writeTail: Promise<void>;

  constructor(
    applicationSupportDirectory: string,
    options: Readonly<BatchAgentDiagnosticStoreOptions> = {},
  ) {
    if (!isAbsolute(applicationSupportDirectory)) {
      throw new TypeError("Application Support directory must be absolute.");
    }
    this.#applicationSupportDirectory = applicationSupportDirectory;
    this.#now = options.now ?? (() => new Date());
    this.#sessionGeneration = safeBeginBatchAgentDiagnosticSession({
      applicationSupportDirectory,
    });
    this.#latestWrite = this.#sessionGeneration.then(() => undefined);
    this.#writeTail = this.#latestWrite.catch(() => undefined);
  }

  createSink(): (diagnostic: LocalBatchAgentFailureDiagnostic) => void {
    return (diagnostic) => {
      void this.record(diagnostic).catch(() => undefined);
    };
  }

  record(diagnostic: LocalBatchAgentFailureDiagnostic): Promise<void> {
    const recordedAt = this.#now();
    this.#nextSequence += 1;
    if (!Number.isSafeInteger(this.#nextSequence)) {
      return Promise.reject(
        new RangeError("Batch Agent diagnostic sequence is exhausted."),
      );
    }
    const sequence = String(this.#nextSequence);
    const document = {
      schemaVersion: 1 as const,
      runId: diagnostic.runId,
      recordedAt: recordedAt.toISOString(),
      exitCode: diagnostic.exitCode,
      signal: diagnostic.signal,
      protocolStage: diagnostic.protocolStage,
      failureClass: diagnostic.failureClass,
    };
    const serialized = `${JSON.stringify(document)}\n`;
    if (Buffer.byteLength(serialized, "utf8") > maximumDiagnosticBytes) {
      return Promise.reject(
        new RangeError("Batch Agent diagnostic exceeds its byte budget."),
      );
    }
    const contents = Buffer.from(serialized, "utf8");
    const write = this.#writeTail.then(async () => {
      const sessionGeneration = await this.#sessionGeneration;
      await safeReplaceBatchAgentDiagnostic({
        applicationSupportDirectory: this.#applicationSupportDirectory,
        contents,
        sessionGeneration,
        sequence,
      });
    });
    this.#latestWrite = write;
    this.#writeTail = write.catch(() => undefined);
    return write;
  }

  async flush(timeoutMs = 1_000): Promise<void> {
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) {
      throw new TypeError("Diagnostic flush timeout must be positive.");
    }
    let timeout: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        this.#latestWrite,
        new Promise<void>((_resolve, reject) => {
          timeout = setTimeout(
            () => reject(new Error("Batch Agent diagnostic flush timed out.")),
            timeoutMs,
          );
        }),
      ]);
    } finally {
      if (timeout !== undefined) clearTimeout(timeout);
    }
  }
}
