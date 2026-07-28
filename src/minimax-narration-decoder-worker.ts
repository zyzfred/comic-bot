import { isAbsolute } from "node:path";
import { parentPort, workerData } from "node:worker_threads";

import { decodeMiniMaxOutputFile } from "./narration/minimax-output-file-decoder";
import type { MiniMaxNarrationFileDecodeRequest } from "./narration/minimax-narration-file-stager";

const port = parentPort;
if (port === null) {
  throw new Error("The MiniMax decoder must run in a worker thread.");
}

void run(workerData).then(
  (value) => port.postMessage({ ok: true, value }),
  () => port.postMessage({ ok: false }),
);

async function run(value: unknown) {
  const request = asDecodeRequest(value);
  return decodeMiniMaxOutputFile(request);
}

function asDecodeRequest(value: unknown): MiniMaxNarrationFileDecodeRequest {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, [
      "contentType",
      "inputPath",
      "maximumOutputBytes",
      "outputPath",
    ]) ||
    typeof value.inputPath !== "string" ||
    !isAbsolute(value.inputPath) ||
    typeof value.outputPath !== "string" ||
    !isAbsolute(value.outputPath) ||
    (value.contentType !== null && typeof value.contentType !== "string") ||
    !Number.isSafeInteger(value.maximumOutputBytes)
  ) {
    throw new Error("Invalid MiniMax decoder request.");
  }
  return value as unknown as MiniMaxNarrationFileDecodeRequest;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(
  value: Record<string, unknown>,
  expected: readonly string[],
): boolean {
  const actual = Object.keys(value).sort();
  const wanted = [...expected].sort();
  return (
    actual.length === wanted.length &&
    actual.every((key, index) => key === wanted[index])
  );
}
