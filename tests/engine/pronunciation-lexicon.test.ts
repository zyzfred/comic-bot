import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, test } from "vitest";

import { createProductionEngine } from "../../src/engine/create-production-engine";

const temporaryRoots: string[] = [];
const engines: Array<ReturnType<typeof createProductionEngine>> = [];

afterEach(async () => {
  await Promise.allSettled(
    engines.splice(0).map((engine) =>
      engine.execute({
        type: "project.close",
        commandId: "command_close_pronunciation_lexicon",
      }),
    ),
  );
  await Promise.all(
    temporaryRoots
      .splice(0)
      .map((rootPath) => rm(rootPath, { recursive: true, force: true })),
  );
});

test("the Production Engine saves and queries the Project pronunciation lexicon", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-engine-pronunciation-"),
  );
  temporaryRoots.push(rootPath);
  const engine = createProductionEngine();
  engines.push(engine);
  await engine.execute({
    type: "project.create",
    commandId: "command_create_pronunciation_project",
    input: {
      packagePath: join(rootPath, "引擎词典.staticcomic"),
      title: "引擎词典",
      primaryAspectRatio: "9:16",
    },
  });
  const initial = await engine.inspect({ type: "project.pronunciation_lexicon" });
  expect(initial.entries).toEqual([]);

  const entries = [{ term: "韩立", pronunciation: "han2 li4" }];
  await engine.execute({
    type: "project.pronunciation_lexicon.save",
    commandId: "command_save_pronunciation_lexicon",
    input: {
      expectedProjectRevision: initial.revision,
      entries,
    },
  });

  await expect(
    engine.inspect({ type: "project.pronunciation_lexicon" }),
  ).resolves.toMatchObject({
    revision: expect.stringMatching(/^[a-f0-9]{64}$/u),
    entries,
  });
});
