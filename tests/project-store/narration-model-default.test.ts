import { mkdtemp, rm } from "node:fs/promises";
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

test("a new Project persists speech-2.8-turbo for MiniMax narration", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-narration-model-"),
  );
  temporaryRoots.push(rootPath);
  const store = new ProjectStore();
  stores.push(store);

  await store.create({
    packagePath: join(rootPath, "Turbo 旁白.staticcomic"),
    title: "Turbo 旁白",
    primaryAspectRatio: "16:9",
  });

  expect(store.inspect().manifest.narration.model).toBe("speech-2.8-turbo");
});
