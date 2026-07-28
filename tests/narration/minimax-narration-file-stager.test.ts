import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test, vi } from "vitest";

import {
  MiniMaxNarrationFileStager,
  type MiniMaxNarrationFileDecodeRequest,
} from "../../src/narration/minimax-narration-file-stager";

test("a provider response is streamed to a private file and decoded by path without retaining its bundle on Main", async () => {
  const stagingRoot = await mkdtemp(join(tmpdir(), "static-comic-stager-test-"));
  const providerBytes = Uint8Array.from([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]);
  const audioBytes = Uint8Array.from([0x49, 0x44, 0x33, 0x04]);
  const decodeFile = vi.fn(async (request: MiniMaxNarrationFileDecodeRequest) => {
    await expect(readFile(request.inputPath)).resolves.toEqual(
      Buffer.from(providerBytes),
    );
    await writeFile(request.outputPath, audioBytes, {
      flag: "wx",
      mode: 0o600,
    });
    return {
      audioSha256: createHash("sha256").update(audioBytes).digest("hex"),
      audioByteLength: audioBytes.byteLength,
      mediaType: "audio/mpeg" as const,
      durationMilliseconds: 1_000,
      sampleRateHz: 32_000,
      channels: 1 as const,
      sentenceTimings: [
        {
          id: "sentence_1",
          text: "正文。",
          startMilliseconds: 0,
          endMilliseconds: 1_000,
        },
      ],
    };
  });
  const stager = new MiniMaxNarrationFileStager({
    stagingRoot,
    decodeFile,
  });

  try {
    const artifact = await stager.stageDownloadedOutput({
      response: new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(providerBytes.subarray(0, 3));
            controller.enqueue(providerBytes.subarray(3));
            controller.close();
          },
        }),
      ),
      contentType: "application/zip",
      maximumOutputBytes: 64 * 1024 * 1024,
    });

    expect(decodeFile).toHaveBeenCalledWith(
      expect.objectContaining({
        contentType: "application/zip",
        maximumOutputBytes: 64 * 1024 * 1024,
      }),
      expect.any(AbortSignal),
    );
    expect(artifact).toMatchObject({
      audioFile: {
        token: expect.stringMatching(/^narration_staging_/u),
        sha256: createHash("sha256").update(audioBytes).digest("hex"),
        byteLength: audioBytes.byteLength,
      },
      mediaType: "audio/mpeg",
    });
    expect("audioBytes" in artifact).toBe(false);
    await expect(readFile(artifact.audioFile.path)).resolves.toEqual(
      Buffer.from(audioBytes),
    );
    expect((await stat(artifact.audioFile.path)).mode & 0o077).toBe(0);

    await stager.releaseStagedOutput(artifact.audioFile.token);
    await expect(stat(artifact.audioFile.path)).rejects.toMatchObject({
      code: "ENOENT",
    });
  } finally {
    await stager.shutdown();
    await rm(stagingRoot, { recursive: true, force: true });
  }
});

test("staging fails closed if its inspected root is replaced before artifact creation", async () => {
  const parent = await mkdtemp(join(tmpdir(), "static-comic-stager-race-"));
  const stagingRoot = join(parent, "controlled");
  const movedRoot = join(parent, "controlled-original");
  const outsideRoot = join(parent, "outside");
  await mkdir(stagingRoot, { mode: 0o700 });
  await mkdir(outsideRoot, { mode: 0o700 });
  let swapped = false;
  const decodeFile = vi.fn();
  const stager = new MiniMaxNarrationFileStager({
    stagingRoot,
    decodeFile,
    fileSystemBoundary: {
      async afterStagingRootInspection() {
        await rename(stagingRoot, movedRoot);
        await symlink(outsideRoot, stagingRoot);
        swapped = true;
      },
    },
  });

  try {
    await stager.initialize();
    await expect(
      stager.stageDownloadedOutput({
        response: new Response(Uint8Array.of(1)),
        contentType: "application/zip",
        maximumOutputBytes: 64 * 1024 * 1024,
      }),
    ).rejects.toMatchObject({ code: "narration.artifact_invalid" });
    expect(decodeFile).not.toHaveBeenCalled();
    expect(await readdir(outsideRoot)).toEqual([]);
  } finally {
    await stager.shutdown();
    if (swapped) {
      await unlink(stagingRoot).catch(() => undefined);
      await rename(movedRoot, stagingRoot).catch(() => undefined);
    }
    await rm(parent, { recursive: true, force: true });
  }
});

test("startup removes only real orphan artifact directories and refuses a symlink entry", async () => {
  const stagingRoot = await mkdtemp(join(tmpdir(), "static-comic-stager-orphan-"));
  const orphanPath = join(stagingRoot, "artifact-ABC123");
  await mkdir(orphanPath);
  await writeFile(join(orphanPath, "provider.bundle"), Uint8Array.of(1));
  const first = new MiniMaxNarrationFileStager({
    stagingRoot,
    decodeFile: vi.fn(),
  });
  await first.initialize();
  await expect(stat(orphanPath)).rejects.toMatchObject({ code: "ENOENT" });

  const outside = await mkdtemp(join(tmpdir(), "static-comic-stager-outside-"));
  const sentinel = join(outside, "keep.txt");
  await writeFile(sentinel, "keep", "utf8");
  await symlink(outside, join(stagingRoot, "artifact-DEF456"));
  const second = new MiniMaxNarrationFileStager({
    stagingRoot,
    decodeFile: vi.fn(),
  });
  try {
    await expect(second.initialize()).rejects.toMatchObject({
      code: "narration.artifact_invalid",
    });
    await expect(readFile(sentinel, "utf8")).resolves.toBe("keep");
  } finally {
    await first.shutdown();
    await second.shutdown();
    await rm(stagingRoot, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

test("an abort during the staging-root check cannot be lost before decoding starts", async () => {
  const stagingRoot = await mkdtemp(join(tmpdir(), "static-comic-stager-abort-"));
  const controller = new AbortController();
  const decodeFile = vi.fn();
  const stager = new MiniMaxNarrationFileStager({
    stagingRoot,
    decodeFile,
    fileSystemBoundary: {
      afterStagingRootInspection() {
        controller.abort();
      },
    },
  });

  try {
    await expect(
      stager.stageDownloadedOutput({
        response: new Response(Uint8Array.of(1)),
        contentType: "application/zip",
        maximumOutputBytes: 64 * 1024 * 1024,
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ code: "narration.request_cancelled" });
    expect(decodeFile).not.toHaveBeenCalled();
    expect(await readdir(stagingRoot)).toEqual([]);
  } finally {
    await stager.shutdown();
    await rm(stagingRoot, { recursive: true, force: true });
  }
});

test("shutdown waits for an in-flight decoder to observe cancellation and clean staging", async () => {
  const stagingRoot = await mkdtemp(join(tmpdir(), "static-comic-stager-shutdown-"));
  let decoderStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    decoderStarted = resolve;
  });
  let rejectDecode!: (error: Error) => void;
  const decodeFile = vi.fn(
    (_request: MiniMaxNarrationFileDecodeRequest, signal: AbortSignal) =>
      new Promise<never>((_resolve, reject) => {
        rejectDecode = reject;
        decoderStarted();
        signal.addEventListener("abort", () => undefined, { once: true });
      }),
  );
  const stager = new MiniMaxNarrationFileStager({ stagingRoot, decodeFile });
  const stage = stager.stageDownloadedOutput({
    response: new Response(Uint8Array.of(1)),
    contentType: "application/zip",
    maximumOutputBytes: 64 * 1024 * 1024,
  });

  await started;
  let shutdownSettled = false;
  const shutdown = stager.shutdown().then(() => {
    shutdownSettled = true;
  });
  await Promise.resolve();
  expect(shutdownSettled).toBe(false);

  rejectDecode(new Error("decoder stopped after abort"));
  await expect(stage).rejects.toMatchObject({
    code: "narration.request_cancelled",
  });
  await shutdown;
  expect(await readdir(stagingRoot)).toEqual([]);
  await rm(stagingRoot, { recursive: true, force: true });
});

test("shutdown cancels a stalled provider response body before waiting for cleanup", async () => {
  const stagingRoot = await mkdtemp(join(tmpdir(), "static-comic-stager-stream-"));
  let bodyCancelled = false;
  let firstPull = true;
  const response = new Response(
    new ReadableStream<Uint8Array>({
      pull(controller) {
        if (firstPull) {
          firstPull = false;
          controller.enqueue(Uint8Array.of(1));
          return;
        }
        return new Promise<void>(() => undefined);
      },
      cancel() {
        bodyCancelled = true;
      },
    }),
  );
  const stager = new MiniMaxNarrationFileStager({
    stagingRoot,
    decodeFile: vi.fn(),
  });
  const stage = stager.stageDownloadedOutput({
    response,
    contentType: "application/zip",
    maximumOutputBytes: 64 * 1024 * 1024,
  });
  await vi.waitFor(() => expect(firstPull).toBe(false));

  await stager.shutdown();
  await expect(stage).rejects.toMatchObject({
    code: "narration.request_cancelled",
  });
  expect(bodyCancelled).toBe(true);
  expect(await readdir(stagingRoot)).toEqual([]);
  await rm(stagingRoot, { recursive: true, force: true });
});
