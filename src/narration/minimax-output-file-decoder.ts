import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";

import { readBoundedRegularFileBytes } from "../node/bounded-regular-file";
import {
  maximumNarrationTransportAudioBytes,
} from "./narration-adapter";
import { decodeMiniMaxDownloadedOutput } from "./minimax-output-decoder";
import type {
  MiniMaxNarrationFileDecodeRequest,
  MiniMaxNarrationFileDecodeResult,
} from "./minimax-narration-file-stager";

export async function decodeMiniMaxOutputFile(
  request: MiniMaxNarrationFileDecodeRequest,
): Promise<MiniMaxNarrationFileDecodeResult> {
  if (
    !Number.isSafeInteger(request.maximumOutputBytes) ||
    request.maximumOutputBytes <= 0 ||
    request.maximumOutputBytes > maximumNarrationTransportAudioBytes
  ) {
    throw new Error("Invalid MiniMax decoder bound.");
  }
  const bundle = await readBoundedRegularFileBytes(
    request.inputPath,
    request.maximumOutputBytes,
    { requireSingleLink: true },
  );
  const artifact = await decodeMiniMaxDownloadedOutput({
    bytes: bundle,
    contentType: request.contentType,
    maximumOutputBytes: request.maximumOutputBytes,
  });
  await writeFile(request.outputPath, artifact.audioBytes, {
    flag: "wx",
    mode: 0o600,
  });
  return {
    audioSha256: createHash("sha256")
      .update(artifact.audioBytes)
      .digest("hex"),
    audioByteLength: artifact.audioBytes.byteLength,
    mediaType: artifact.mediaType,
    durationMilliseconds: artifact.durationMilliseconds,
    sampleRateHz: artifact.sampleRateHz,
    channels: artifact.channels,
    sentenceTimings: artifact.sentenceTimings.map((timing) => ({ ...timing })),
  };
}
