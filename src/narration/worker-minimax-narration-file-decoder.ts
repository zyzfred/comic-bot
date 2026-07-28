import { Worker } from "node:worker_threads";

import {
  validateNarrationStagedArtifact,
  type NarrationStagedDownloadedArtifact,
} from "./narration-adapter";
import type {
  MiniMaxNarrationFileDecodeRequest,
  MiniMaxNarrationFileDecodeResult,
} from "./minimax-narration-file-stager";

const decoderTimeoutMilliseconds = 120_000;

/** Runs ZIP inflation and MP3 frame scanning outside Electron Main. */
export class WorkerMiniMaxNarrationFileDecoder {
  constructor(private readonly workerModulePath: string) {}

  decodeFile(
    request: MiniMaxNarrationFileDecodeRequest,
    signal: AbortSignal,
  ): Promise<MiniMaxNarrationFileDecodeResult> {
    if (signal.aborted) {
      return Promise.reject(new Error("Narration decoding was cancelled."));
    }
    return new Promise<MiniMaxNarrationFileDecodeResult>((resolve, reject) => {
      const worker = new Worker(this.workerModulePath, {
        workerData: { ...request },
        name: "static-comic-narration-decoder",
        resourceLimits: {
          maxOldGenerationSizeMb: 256,
          maxYoungGenerationSizeMb: 32,
        },
      });
      let settled = false;
      const timeout = setTimeout(() => finish(() => reject(new Error())), decoderTimeoutMilliseconds);
      timeout.unref?.();
      const onAbort = () => finish(() => reject(new Error()));
      const finish = (settle: () => void): void => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timeout);
        signal.removeEventListener("abort", onAbort);
        worker.removeAllListeners();
        void worker.terminate().catch(() => undefined);
        settle();
      };
      worker.once("message", (message: unknown) => {
        finish(() => {
          try {
            resolve(asDecodeResult(message, request.outputPath));
          } catch (error) {
            reject(error);
          }
        });
      });
      worker.once("error", () => finish(() => reject(new Error())));
      worker.once("exit", () => finish(() => reject(new Error())));
      signal.addEventListener("abort", onAbort, { once: true });
      if (signal.aborted) {
        onAbort();
      }
    });
  }
}
function asDecodeResult(
  message: unknown,
  outputPath: string,
): MiniMaxNarrationFileDecodeResult {
  if (
    !isRecord(message) ||
    message.ok !== true ||
    !hasExactKeys(message, ["ok", "value"]) ||
    !isRecord(message.value) ||
    !hasExactKeys(message.value, [
      "audioByteLength",
      "audioSha256",
      "channels",
      "durationMilliseconds",
      "mediaType",
      "sampleRateHz",
      "sentenceTimings",
    ]) ||
    typeof message.value.audioSha256 !== "string"
  ) {
    throw new Error("Narration decoder worker returned an invalid result.");
  }
  const artifact: NarrationStagedDownloadedArtifact =
    validateNarrationStagedArtifact({
      audioFile: {
        token: "narration_staging_worker_validation",
        path: outputPath,
        sha256: message.value.audioSha256,
        byteLength: message.value.audioByteLength,
      },
      mediaType: message.value.mediaType,
      durationMilliseconds: message.value.durationMilliseconds,
      sampleRateHz: message.value.sampleRateHz,
      channels: message.value.channels,
      sentenceTimings: message.value.sentenceTimings,
    });
  return {
    audioSha256: artifact.audioFile.sha256,
    audioByteLength: artifact.audioFile.byteLength,
    mediaType: artifact.mediaType,
    durationMilliseconds: artifact.durationMilliseconds,
    sampleRateHz: artifact.sampleRateHz,
    channels: artifact.channels,
    sentenceTimings: artifact.sentenceTimings.map((timing) => ({ ...timing })),
  };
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
