import { readFile, readdir } from "node:fs/promises";

import { expect, test } from "vitest";

test("every completed local ticket records verification", async () => {
  const issueDirectory = ".scratch/static-comic-studio/issues";
  const filenames = (await readdir(issueDirectory))
    .filter((filename) => filename.endsWith(".md"))
    .sort();
  const completedWithoutVerification: string[] = [];

  for (const filename of filenames) {
    const source = await readFile(`${issueDirectory}/${filename}`, "utf8");
    if (
      /^\*\*Status:\*\* complete$/mu.test(source) &&
      !/^## Verification$/mu.test(source)
    ) {
      completedWithoutVerification.push(filename);
    }
  }

  expect(completedWithoutVerification).toEqual([]);
});
