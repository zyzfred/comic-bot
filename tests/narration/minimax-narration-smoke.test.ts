import { expect, test } from "vitest";

import { CalibratedNarrationAdapter } from "../../src/narration/calibrated-narration-adapter";
import { MiniMaxAsyncNarrationAdapter } from "../../src/narration/minimax-narration-adapter";
import { decodeMiniMaxDownloadedOutput } from "../../src/narration/minimax-output-decoder";

const smokeApiKey = process.env.MINIMAX_API_KEY ?? null;
const smokeEnabled =
  process.env.RUN_MINIMAX_NARRATION_SMOKE === "1" &&
  process.env.MINIMAX_NARRATION_SMOKE_ACK_COST === "YES" &&
  smokeApiKey !== null;

test.skipIf(!smokeEnabled)(
  "credential-gated MiniMax async narration returns decodable audio and sentence timings",
  async () => {
    if (smokeApiKey === null) {
      throw new Error("The credential gate was not satisfied.");
    }
    const adapter = new CalibratedNarrationAdapter(
      (resolveProviderSpeed) =>
        new MiniMaxAsyncNarrationAdapter({
          resolveApiKey: async () => smokeApiKey,
          resolveProviderSpeed,
          decodeDownloadedOutput: decodeMiniMaxDownloadedOutput,
        }),
    );
    const request = {
      text: "夜雨落在山门前，少年提灯归来。长风穿过松林，故事从此重新开始。",
      model: "speech-2.8-turbo",
      voiceId: "Chinese (Mandarin)_Gentleman",
      language: "zh-CN" as const,
      charactersPerMinute: 320,
      pausesSeconds: {
        intraSentence: 0.1,
        interSentence: 0.1,
        paragraph: 0.1,
      },
      audio: {
        format: "mp3" as const,
        sampleRateHz: 32_000,
        bitrateBitsPerSecond: 128_000,
        channels: 1 as const,
      },
    };
    const { taskId } = await adapter.submit(request);
    let fileId: string | null = null;
    for (let attempt = 0; attempt < 180; attempt += 1) {
      const status = await adapter.query(taskId);
      if (status.status === "succeeded") {
        fileId = status.fileId;
        break;
      }
      if (status.status === "failed" || status.status === "expired") {
        throw new Error("MiniMax did not complete the credential smoke task.");
      }
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
    if (fileId === null) {
      throw new Error("MiniMax credential smoke timed out.");
    }
    const artifact = await adapter.download(fileId);
    expect(artifact.audioBytes.byteLength).toBeGreaterThan(0);
    expect(artifact.mediaType).toBe("audio/mpeg");
    expect(artifact.durationMilliseconds).toBeGreaterThan(0);
    expect(artifact.sampleRateHz).toBe(32_000);
    expect(artifact.channels).toBe(1);
    expect(artifact.sentenceTimings.length).toBeGreaterThan(0);
  },
  240_000,
);
