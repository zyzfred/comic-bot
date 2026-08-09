import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, test } from "vitest";

import { ProjectStore } from "../../src/project-store/project-store";

const temporaryRoots: string[] = [];
const stores: ProjectStore[] = [];

afterEach(async () => {
  await Promise.allSettled(stores.splice(0).map((store) => store.close()));
  await Promise.all(
    temporaryRoots
      .splice(0)
      .map((rootPath) => rm(rootPath, { recursive: true, force: true })),
  );
});

test("a cloned voice gender assignment persists in the portable Project package", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-voice-assets-"));
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "声音资产.staticcomic");
  const store = trackStore(new ProjectStore());
  await store.create({
    packagePath,
    title: "声音资产",
    primaryAspectRatio: "9:16",
  });

  await expect(store.inspectNarrationVoiceAssets()).resolves.toEqual({
    schemaVersion: 1,
    genderAssignments: [],
    previews: [],
  });
  await store.assignNarrationVoiceGender({
    voiceId: "clone_han_li",
    gender: "male",
  });

  expect(
    JSON.parse(
      await readFile(
        join(packagePath, "sources/narration/voice-assets.v1.json"),
        "utf8",
      ),
    ),
  ).toEqual({
    schemaVersion: 1,
    genderAssignments: [{ voiceId: "clone_han_li", gender: "male" }],
    previews: [],
  });

  await store.close();
  const reopened = trackStore(new ProjectStore());
  await reopened.open(packagePath);
  await expect(reopened.inspectNarrationVoiceAssets()).resolves.toMatchObject({
    genderAssignments: [{ voiceId: "clone_han_li", gender: "male" }],
  });
});

test("a legacy v1 preview without byteLength remains locally reusable", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-legacy-voice-preview-"),
  );
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "旧声音资产.staticcomic");
  const store = trackStore(new ProjectStore());
  await store.create({
    packagePath,
    title: "旧声音资产",
    primaryAspectRatio: "9:16",
  });
  const audioBytes = Buffer.from([0x49, 0x44, 0x33, 0x04, 1, 2, 3]);
  const sha256 = createHash("sha256").update(audioBytes).digest("hex");
  const cacheKey = "a".repeat(64);
  const relativePath = `sources/narration/voice-preview.${sha256}.mp3`;
  await writeFile(join(packagePath, relativePath), audioBytes);
  await writeFile(
    join(packagePath, "sources/narration/voice-assets.v1.json"),
    `${JSON.stringify({
      schemaVersion: 1,
      genderAssignments: [],
      previews: [
        {
          voiceId: "clone_han_li",
          cacheKey,
          relativePath,
          sha256,
          mediaType: "audio/mpeg",
          durationMilliseconds: 2_400,
          sampleRateHz: 32_000,
          channels: 1,
        },
      ],
    })}\n`,
  );

  await expect(
    store.inspectNarrationVoicePreview(cacheKey),
  ).resolves.toMatchObject({
    voiceId: "clone_han_li",
    byteLength: audioBytes.byteLength,
    sha256,
  });
});

function trackStore(store: ProjectStore): ProjectStore {
  stores.push(store);
  return store;
}
