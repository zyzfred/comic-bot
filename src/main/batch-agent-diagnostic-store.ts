import { randomUUID } from "node:crypto";
import type { FileHandle } from "node:fs/promises";
import {
  chmod,
  lstat,
  mkdir,
  open,
  realpath,
  rename,
  rm,
} from "node:fs/promises";
import { isAbsolute, join } from "node:path";

import type { LocalBatchAgentFailureDiagnostic } from "../agents/local-batch-agent-runner";

const maximumDiagnosticBytes = 2_048;

export interface BatchAgentDiagnosticStoreOptions {
  now?: () => Date;
}

export class BatchAgentDiagnosticStore {
  readonly #directoryPath: string;
  readonly #diagnosticPath: string;
  readonly #now: () => Date;

  constructor(
    applicationSupportDirectory: string,
    options: Readonly<BatchAgentDiagnosticStoreOptions> = {},
  ) {
    if (!isAbsolute(applicationSupportDirectory)) {
      throw new TypeError("Application Support directory must be absolute.");
    }
    this.#directoryPath = join(
      applicationSupportDirectory,
      "runtime",
      "diagnostics",
    );
    this.#diagnosticPath = join(
      this.#directoryPath,
      "latest-batch-agent-failure.v1.json",
    );
    this.#now = options.now ?? (() => new Date());
  }

  createSink(): (diagnostic: LocalBatchAgentFailureDiagnostic) => void {
    return (diagnostic) => {
      void this.record(diagnostic).catch(() => undefined);
    };
  }

  async record(diagnostic: LocalBatchAgentFailureDiagnostic): Promise<void> {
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
      throw new RangeError("Batch Agent diagnostic exceeds its byte budget.");
    }

    await this.#ensureDirectory();
    await this.#assertTargetSafeToReplace();
    const temporaryPath = join(
      this.#directoryPath,
      `.latest-batch-agent-failure.tmp-${randomUUID()}`,
    );
    let handle: FileHandle | null = null;
    try {
      handle = await open(temporaryPath, "wx", 0o600);
      await handle.writeFile(serialized, "utf8");
      await handle.sync();
      await handle.close();
      handle = null;
      await chmod(temporaryPath, 0o600);
      await rename(temporaryPath, this.#diagnosticPath);
      const directoryHandle = await open(this.#directoryPath, "r");
      try {
        await directoryHandle.sync();
      } finally {
        await directoryHandle.close();
      }
    } catch (error) {
      await handle?.close().catch(() => undefined);
      await rm(temporaryPath, { force: true }).catch(() => undefined);
      throw error;
    }
  }

  async #ensureDirectory(): Promise<void> {
    await mkdir(this.#directoryPath, { recursive: true, mode: 0o700 });
    const [canonicalPath, metadata] = await Promise.all([
      realpath(this.#directoryPath),
      lstat(this.#directoryPath, { bigint: true }),
    ]);
    if (
      canonicalPath !== this.#directoryPath ||
      metadata.isSymbolicLink() ||
      !metadata.isDirectory()
    ) {
      throw new Error("Batch Agent diagnostic directory is unsafe.");
    }
    await chmod(this.#directoryPath, 0o700);
    const finalMetadata = await lstat(this.#directoryPath, { bigint: true });
    if (
      finalMetadata.isSymbolicLink() ||
      !finalMetadata.isDirectory() ||
      finalMetadata.dev !== metadata.dev ||
      finalMetadata.ino !== metadata.ino
    ) {
      throw new Error("Batch Agent diagnostic directory is unsafe.");
    }
  }

  async #assertTargetSafeToReplace(): Promise<void> {
    try {
      const metadata = await lstat(this.#diagnosticPath, { bigint: true });
      if (
        metadata.isSymbolicLink() ||
        !metadata.isFile() ||
        metadata.nlink !== 1n
      ) {
        throw new Error("Batch Agent diagnostic path is unsafe.");
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return;
      }
      throw error;
    }
  }
}
