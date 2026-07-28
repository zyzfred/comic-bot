import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { parentPort, workerData } from "node:worker_threads";

const audioBytes = Uint8Array.from([0x49, 0x44, 0x33, 0x04]);
const started = Date.now();
while (Date.now() - started < 150) {
  // Test fixture: deliberately occupy only the worker's event loop.
}
await writeFile(workerData.outputPath, audioBytes, { flag: "wx", mode: 0o600 });
parentPort.postMessage({
  ok: true,
  value: {
    audioSha256: createHash("sha256").update(audioBytes).digest("hex"),
    audioByteLength: audioBytes.byteLength,
    mediaType: "audio/mpeg",
    durationMilliseconds: 1_000,
    sampleRateHz: 32_000,
    channels: 1,
    sentenceTimings: [
      {
        id: "sentence_1",
        text: "正文。",
        startMilliseconds: 0,
        endMilliseconds: 1_000,
      },
    ],
  },
});
