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

test("a Project saves and reopens one content-addressed pronunciation lexicon", async () => {
  const fixture = await createProjectFixture();
  await expect(fixture.store.inspectPronunciationLexicon()).resolves.toEqual({
    revision: fixture.project.revision,
    entries: [],
  });

  const entries = [
    { term: "韩立", pronunciation: "han2 li4" },
    { term: "掌天瓶", pronunciation: "zhang3 tian1 ping2" },
  ];
  const saved = await fixture.store.savePronunciationLexicon({
    expectedProjectRevision: fixture.project.revision,
    entries,
  });

  expect(saved.revision).toMatch(/^[a-f0-9]{64}$/u);
  expect(saved.revision).not.toBe(fixture.project.revision);
  expect(saved.entries).toEqual(entries);
  const manifest = JSON.parse(
    await readFile(join(fixture.packagePath, "project.json"), "utf8"),
  ) as { narration: { pronunciationLexiconPath?: string } };
  expect(manifest.narration.pronunciationLexiconPath).toMatch(
    /^sources\/narration\/pronunciation-lexicon\.[a-f0-9]{64}\.json$/u,
  );
  const serialized = await readFile(
    join(fixture.packagePath, manifest.narration.pronunciationLexiconPath!),
    "utf8",
  );
  expect(JSON.parse(serialized)).toEqual({ schemaVersion: 1, entries });

  await fixture.store.close();
  const reopened = trackStore(new ProjectStore());
  await reopened.open(fixture.packagePath);
  await expect(reopened.inspectPronunciationLexicon()).resolves.toEqual({
    revision: saved.revision,
    entries,
  });
});

test("a stale pronunciation lexicon save cannot switch the Project manifest", async () => {
  const fixture = await createProjectFixture();

  await expect(
    fixture.store.savePronunciationLexicon({
      expectedProjectRevision: "f".repeat(64),
      entries: [{ term: "韩立", pronunciation: "han2 li4" }],
    }),
  ).rejects.toMatchObject({ code: "project.revision_stale" });
  await expect(fixture.store.inspectPronunciationLexicon()).resolves.toEqual({
    revision: fixture.project.revision,
    entries: [],
  });
});

test("a changed pronunciation lexicon file is rejected by its checksum", async () => {
  const fixture = await createProjectFixture();
  const saved = await fixture.store.savePronunciationLexicon({
    expectedProjectRevision: fixture.project.revision,
    entries: [{ term: "韩立", pronunciation: "han2 li4" }],
  });
  const lexiconPath = fixture.store.inspect().manifest.narration
    .pronunciationLexiconPath!;
  await writeFile(
    join(fixture.packagePath, lexiconPath),
    `${JSON.stringify({
      schemaVersion: 1,
      entries: [{ term: "韩立", pronunciation: "wrong" }],
    })}\n`,
  );

  expect(saved.entries).toHaveLength(1);
  await expect(fixture.store.inspectPronunciationLexicon()).rejects.toMatchObject(
    { code: "pronunciation_lexicon.invalid" },
  );
});

test("pronunciation lexicon content addressing hashes raw bytes before UTF-8 decoding", async () => {
  const fixture = await createProjectFixture();
  await fixture.store.savePronunciationLexicon({
    expectedProjectRevision: fixture.project.revision,
    entries: [{ term: "\uFFFD", pronunciation: "han2" }],
  });
  const lexiconPath = fixture.store.inspect().manifest.narration
    .pronunciationLexiconPath!;
  const artifactPath = join(fixture.packagePath, lexiconPath);
  const validBytes = await readFile(artifactPath);
  const replacementBytes = Buffer.from("\uFFFD", "utf8");
  const replacementOffset = validBytes.indexOf(replacementBytes);
  expect(replacementOffset).toBeGreaterThanOrEqual(0);
  await writeFile(
    artifactPath,
    Buffer.concat([
      validBytes.subarray(0, replacementOffset),
      Buffer.from([0xff]),
      validBytes.subarray(replacementOffset + replacementBytes.byteLength),
    ]),
  );

  await expect(fixture.store.inspectPronunciationLexicon()).rejects.toMatchObject(
    { code: "pronunciation_lexicon.invalid" },
  );
});

async function createProjectFixture(): Promise<{
  packagePath: string;
  project: Awaited<ReturnType<ProjectStore["create"]>>;
  store: ProjectStore;
}> {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-pronunciation-lexicon-"),
  );
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "发音词典.staticcomic");
  const store = trackStore(new ProjectStore());
  const project = await store.create({
    packagePath,
    title: "发音词典",
    primaryAspectRatio: "9:16",
  });
  return { packagePath, project, store };
}

function trackStore(store: ProjectStore): ProjectStore {
  stores.push(store);
  return store;
}
