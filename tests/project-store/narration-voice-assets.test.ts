import { mkdtemp, readFile, rm } from "node:fs/promises";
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
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-voice-assets-"),
  );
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

function trackStore(store: ProjectStore): ProjectStore {
  stores.push(store);
  return store;
}
