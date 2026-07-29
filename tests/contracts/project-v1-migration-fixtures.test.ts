import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, test } from "vitest";

import {
  assertProjectDocument,
  assertProjectV1Document,
  migrateProjectV1Document,
} from "../../src/project-store/project-document";

const fixtureDirectory = join(
  process.cwd(),
  "tests/fixtures/project-format-v1",
);

const historicalFixtures = [
  "ticket-01-minimal.json",
  "ticket-07-bgm.json",
  "ticket-08-storyboard.json",
  "ticket-12-final.json",
] as const;

describe("Project v1 historical compatibility fixtures", () => {
  for (const fixtureName of historicalFixtures) {
    test(`${fixtureName} validates, migrates, and satisfies Project v2`, async () => {
      const legacy = JSON.parse(
        await readFile(join(fixtureDirectory, fixtureName), "utf8"),
      ) as unknown;

      assertProjectV1Document(legacy);
      const migrated = migrateProjectV1Document(legacy);
      assertProjectDocument(migrated);

      expect(migrated.schemaVersion).toBe(2);
      expect(migrated).toEqual({
        ...legacy,
        schemaVersion: 2,
        agentProfileRefs: Object.fromEntries(
          Object.entries(legacy.agentProfileRefs).map(([role, profileId]) => [
            role,
            profileId.replace(/^profile_/u, "agent_profile_"),
          ]),
        ),
      });
    });
  }

  test("the Ticket 01 fixture maps exactly the five provisional Profile IDs", async () => {
    const legacy = JSON.parse(
      await readFile(
        join(fixtureDirectory, "ticket-01-minimal.json"),
        "utf8",
      ),
    ) as unknown;

    assertProjectV1Document(legacy);
    expect(migrateProjectV1Document(legacy).agentProfileRefs).toEqual({
      scriptEditor: "agent_profile_script_editor",
      characterDesigner: "agent_profile_character_designer",
      storyboardDirector: "agent_profile_storyboard_director",
      promptWriter: "agent_profile_prompt_writer",
      timelineReviewer: "agent_profile_timeline_reviewer",
    });
  });

  test("the v1 reader preserves the historical 10,000-Source frontier", async () => {
    const legacy = JSON.parse(
      await readFile(join(fixtureDirectory, "ticket-07-bgm.json"), "utf8"),
    ) as Record<string, unknown> & {
      sources: Array<Record<string, unknown>>;
    };
    const seed = legacy.sources[0]!;
    const sources = Array.from({ length: 10_000 }, (_, index) => {
      if (index === 0) {
        return seed;
      }
      const id = `source_compat_${String(index + 1).padStart(3, "0")}`;
      return {
        ...seed,
        id,
        relativePath: `sources/${id}.${seed.sha256}.txt`,
        originalFilename: `兼容剧本-${index + 1}.txt`,
      };
    });
    const atLimit = { ...legacy, sources };

    assertProjectV1Document(atLimit);
    expect(() =>
      assertProjectDocument(migrateProjectV1Document(atLimit)),
    ).not.toThrow();
    expect(() =>
      assertProjectV1Document({
        ...legacy,
        sources: [
          ...sources,
          {
            ...seed,
            id: "source_compat_10001",
            relativePath: `sources/source_compat_10001.${seed.sha256}.txt`,
            originalFilename: "兼容剧本-10001.txt",
          },
        ],
      }),
    ).toThrowError(
      expect.objectContaining({ code: "project.document_invalid" }),
    );
  });
});
