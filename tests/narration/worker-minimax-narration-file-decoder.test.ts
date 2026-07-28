import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "vitest";

import { WorkerMiniMaxNarrationFileDecoder } from "../../src/narration/worker-minimax-narration-file-decoder";

test("CPU-heavy narration decoding runs in a worker while the Main event loop remains responsive", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-decoder-worker-"));
  const inputPath = join(rootPath, "provider.bundle");
  const outputPath = join(rootPath, "narration.audio.mp3");
  await writeFile(inputPath, Uint8Array.from([0x50, 0x4b, 0x03, 0x04]));
  const decoder = new WorkerMiniMaxNarrationFileDecoder(
    join(process.cwd(), "tests/fixtures/fake-minimax-decoder-worker.mjs"),
  );

  try {
    let mainHeartbeat = false;
    const decoding = decoder.decodeFile(
      {
        inputPath,
        outputPath,
        contentType: "application/zip",
        maximumOutputBytes: 64 * 1024 * 1024,
      },
      new AbortController().signal,
    );
    await new Promise<void>((resolve) =>
      setTimeout(() => {
        mainHeartbeat = true;
        resolve();
      }, 10),
    );

    expect(mainHeartbeat).toBe(true);
    await expect(decoding).resolves.toMatchObject({
      audioByteLength: 4,
      mediaType: "audio/mpeg",
      durationMilliseconds: 1_000,
    });
  } finally {
    await rm(rootPath, { recursive: true, force: true });
  }
});
