import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, test } from "vitest";

import {
  CharacterLibraryService,
  defaultCharacterLibraryEntryName,
} from "../../src/characters/character-library";

const temporaryRoots: string[] = [];
const validReferencePng = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

afterEach(async () => {
  await Promise.all(
    temporaryRoots.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

test("a file-based Character Library gives roles stable default names and materializes reference copies", async () => {
  const root = await mkdtemp(join(tmpdir(), "static-comic-character-library-"));
  temporaryRoots.push(root);
  const libraryRoot = join(root, "角色库");
  const sourceReferencePath = join(root, "阿青.png");
  await writeFile(sourceReferencePath, validReferencePng);
  const library = new CharacterLibraryService({
    settingsPath: join(root, "character-library-settings.json"),
  });

  await library.configure(libraryRoot);
  const first = await library.publish({
    characterName: "阿青",
    stateLabel: "初入江湖",
    triggerDescription: "第一集至拜入宗门前",
    ageDescription: "十六岁",
    clothingDescription: "靛青短衫与竹剑",
    identityPrompt: "清瘦少年，黑色束发，背负竹剑",
    referencePrompt:
      "2D 中国仙侠风，白色背景，正面，全身站姿，完整脚部，人物居中，无文字，无水印",
    referenceSourcePaths: [sourceReferencePath],
  });
  const second = await library.publish({
    characterName: "阿青",
    stateLabel: "初入江湖",
    triggerDescription: "第一集至拜入宗门前",
    ageDescription: "十六岁",
    clothingDescription: "靛青短衫与竹剑",
    identityPrompt: "清瘦少年，黑色束发，背负竹剑",
    referencePrompt:
      "2D 中国仙侠风，白色背景，正面，全身站姿，完整脚部，人物居中，无文字，无水印",
    referenceSourcePaths: [sourceReferencePath],
  });

  expect(defaultCharacterLibraryEntryName("阿青", "初入江湖")).toBe(
    "阿青－初入江湖",
  );
  expect(first.name).toBe("阿青－初入江湖");
  expect(second.name).toBe("阿青－初入江湖 2");
  const renamed = await library.renameEntry(second.id, "阿青－拜入宗门");
  expect(renamed.entries).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: first.id, name: "阿青－初入江湖" }),
      expect.objectContaining({ id: second.id, name: "阿青－拜入宗门" }),
    ]),
  );
  await rm(sourceReferencePath);

  const imported = await library.readImport(first.id);
  expect(imported.entry.name).toBe("阿青－初入江湖");
  expect(imported.referenceSourcePaths).toHaveLength(1);
  await expect(readFile(imported.referenceSourcePaths[0]!)).resolves.toEqual(
    validReferencePng,
  );
  const finalSnapshot = await library.snapshot();
  expect(finalSnapshot).toMatchObject({
    configured: true,
  });
  expect(finalSnapshot.entries).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        id: first.id,
        name: "阿青－初入江湖",
        referenceCount: 1,
      }),
      expect.objectContaining({
        id: second.id,
        name: "阿青－拜入宗门",
        referenceCount: 1,
      }),
    ]),
  );
});

test("a configured Character Library reports an unavailable folder instead of an empty library", async () => {
  const root = await mkdtemp(join(tmpdir(), "static-comic-character-library-"));
  temporaryRoots.push(root);
  const libraryRoot = join(root, "角色库");
  const library = new CharacterLibraryService({
    settingsPath: join(root, "character-library-settings.json"),
  });

  await library.configure(libraryRoot);
  await rm(libraryRoot, { recursive: true, force: true });

  await expect(library.snapshot()).rejects.toMatchObject({
    code: "character_library.unavailable",
  });
});
