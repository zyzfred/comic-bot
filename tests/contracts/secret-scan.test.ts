import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

import { afterEach, expect, test } from "vitest";

const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryRoots.splice(0).map((path) =>
      rm(path, { recursive: true, force: true })
    )
  );
});

test("the secret audit finds a configured sentinel in generated logs without printing it", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-secret-audit-"));
  temporaryRoots.push(rootPath);
  const sentinel = `ticket-secret-${randomUUID()}`;
  await writeFile(join(rootPath, "provider.log"), `diagnostic=${sentinel}\n`);

  const result = spawnSync(
    process.execPath,
    ["scripts/secret-scan.mjs", rootPath],
    {
      cwd: process.cwd(),
      encoding: "utf8",
      env: {
        ...process.env,
        STATIC_COMIC_SECRET_SENTINEL: sentinel
      }
    }
  );

  expect(result.status).toBe(1);
  expect(result.stderr).toContain("provider.log");
  expect(`${result.stdout}\n${result.stderr}`).not.toContain(sentinel);
});
