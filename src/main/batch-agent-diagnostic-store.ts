import { isAbsolute } from "node:path";

import type { LocalBatchAgentFailureDiagnostic } from "../agents/local-batch-agent-runner";
import { safeReplaceBatchAgentDiagnostic } from "../node/darwin-safe-delivery-fs";

const maximumDiagnosticBytes = 2_048;

export interface BatchAgentDiagnosticStoreOptions {
  now?: () => Date;
}

export class BatchAgentDiagnosticStore {
  readonly #applicationSupportDirectory: string;
  readonly #now: () => Date;
  #pendingWrite: Promise<void> = Promise.resolve();

  constructor(
    applicationSupportDirectory: string,
    options: Readonly<BatchAgentDiagnosticStoreOptions> = {},
  ) {
    if (!isAbsolute(applicationSupportDirectory)) {
      throw new TypeError("Application Support directory must be absolute.");
    }
    this.#applicationSupportDirectory = applicationSupportDirectory;
    this.#now = options.now ?? (() => new Date());
  }

  createSink(): (diagnostic: LocalBatchAgentFailureDiagnostic) => void {
    return (diagnostic) => {
      void this.record(diagnostic).catch(() => undefined);
    };
  }

  record(diagnostic: LocalBatchAgentFailureDiagnostic): Promise<void> {
    const document = {
      schemaVersion: 1 as const,
      runId: diagnostic.runId,
      recordedAt: this.#now().toISOString(),
      exitCode: diagnostic.exitCode,
      signal: diagnostic.signal,
      protocolStage: diagnostic.protocolStage,
    };
    const serialized = `${JSON.stringify(document)}\n`;
    if (Buffer.byteLength(serialized, "utf8") > maximumDiagnosticBytes) {
      return Promise.reject(
        new RangeError("Batch Agent diagnostic exceeds its byte budget."),
      );
    }
    const contents = Buffer.from(serialized, "utf8");
    const write = this.#pendingWrite.then(() =>
      safeReplaceBatchAgentDiagnostic({
        applicationSupportDirectory: this.#applicationSupportDirectory,
        contents,
      }),
    );
    this.#pendingWrite = write.catch(() => undefined);
    return write;
  }
}
