import { readFile } from "node:fs/promises";

import { describe, expect, test } from "vitest";

const browserContract = "tests/images/jimeng-browser-adapter.test.ts";

describe("desktop-safe test command policy", () => {
  test("keeps ordinary tests browser-free and makes browser automation explicit", async () => {
    const manifest = JSON.parse(
      await readFile(new URL("../../package.json", import.meta.url), "utf8"),
    ) as { scripts?: Record<string, string> };

    expect({
      test: manifest.scripts?.test,
      testBrowser: manifest.scripts?.["test:browser"],
      testDesktopSafe: manifest.scripts?.["test:desktop-safe"],
      testWatch: manifest.scripts?.["test:watch"],
    }).toEqual({
      test: `node scripts/run-tests.mjs --exclude ${browserContract}`,
      testBrowser: `node scripts/run-tests.mjs ${browserContract} --maxWorkers=1`,
      testDesktopSafe: `node scripts/run-tests.mjs --exclude ${browserContract} --maxWorkers=1`,
      testWatch: `vitest --exclude ${browserContract}`,
    });
  });
});
