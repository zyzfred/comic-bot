import { createHash } from "node:crypto";
import type { FileHandle } from "node:fs/promises";
import { lstat, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test, vi } from "vitest";

const openRace = vi.hoisted(() => ({
  replacementPath: "",
  sourceBytesRead: 0,
  targetPath: "",
  triggered: false,
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    open: async (...args: Parameters<typeof actual.open>) => {
      const openedPath = String(args[0]);
      if (openedPath === openRace.targetPath && !openRace.triggered) {
        openRace.triggered = true;
        await actual.rename(openRace.replacementPath, openRace.targetPath);
      }
      const handle = await actual.open(...args);
      if (openedPath !== openRace.targetPath) return handle;
      return new Proxy(handle, {
        get(target, property, receiver) {
          if (property === "read") {
            return async (
              buffer: Uint8Array,
              offset: number,
              length: number,
              position: number | null,
            ) => {
              const read = await target.read(buffer, offset, length, position);
              openRace.sourceBytesRead += read.bytesRead;
              return read;
            };
          }
          const value = Reflect.get(target, property, receiver) as unknown;
          return typeof value === "function"
            ? (value as (...functionArgs: unknown[]) => unknown).bind(target)
            : value;
        },
      }) as FileHandle;
    },
  };
});

test("audio bytes are reserved from the opened inode before snapshot copying", async () => {
  const { NarrationMediaGrantStore } = await import(
    "../../src/main/narration-media-grant-store"
  );
  const packagePath = await mkdtemp(
    join(tmpdir(), "static-comic-audio-budget-race-"),
  );
  const relativePath =
    "sources/narration/narration_generation_budget_race.audio.mp3";
  const audioPath = join(packagePath, ...relativePath.split("/"));
  const replacementPath = join(packagePath, "replacement.audio.mp3");
  const smallAudio = Uint8Array.from([0x49, 0x44, 0x33, 1, 2, 3, 4, 5]);
  const oversizedAudio = Buffer.alloc(2 * 1024 * 1024, 0x61);
  oversizedAudio.set([0x49, 0x44, 0x33], 0);
  const store = new NarrationMediaGrantStore({
    maximumAudioGrantBytes: smallAudio.byteLength * 2,
  });

  try {
    await mkdir(join(packagePath, "sources/narration"), { recursive: true });
    await writeFile(audioPath, smallAudio);
    await writeFile(replacementPath, oversizedAudio);
    const root = await lstat(packagePath, { bigint: true });
    openRace.targetPath = audioPath;
    openRace.replacementPath = replacementPath;
    openRace.sourceBytesRead = 0;
    openRace.triggered = false;

    await expect(
      store.grant({
        projectIdentity: {
          packagePath,
          device: root.dev.toString(),
          inode: root.ino.toString(),
        },
        relativePath,
        sha256: createHash("sha256").update(smallAudio).digest("hex"),
        mediaType: "audio/mpeg",
      }),
    ).rejects.toThrow(/budget/u);
    expect(openRace.triggered).toBe(true);
    expect(openRace.sourceBytesRead).toBe(0);
  } finally {
    store.revokeAll();
    openRace.targetPath = "";
    openRace.replacementPath = "";
    await rm(packagePath, { recursive: true, force: true });
  }
});
