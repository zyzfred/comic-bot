import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, test } from "vitest";

import {
  DEFAULT_BGM_FILENAME,
  resolveDefaultBgmSourcePath,
} from "../../src/bgm/default-bgm";

const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryRoots
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

test("the packaged default BGM wins, with the workspace asset as development fallback", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-default-bgm-"));
  temporaryRoots.push(rootPath);
  const resourcesPath = join(rootPath, "Resources");
  const workingDirectory = join(rootPath, "workspace");
  await mkdir(join(workingDirectory, "资产"), { recursive: true });
  const developmentPath = join(workingDirectory, "资产", DEFAULT_BGM_FILENAME);
  await writeFile(developmentPath, "development");

  await expect(
    resolveDefaultBgmSourcePath({ resourcesPath, workingDirectory }),
  ).resolves.toBe(developmentPath);

  await mkdir(resourcesPath, { recursive: true });
  const packagedPath = join(resourcesPath, DEFAULT_BGM_FILENAME);
  await writeFile(packagedPath, "packaged");
  await expect(
    resolveDefaultBgmSourcePath({ resourcesPath, workingDirectory }),
  ).resolves.toBe(packagedPath);
});

test("a missing or non-regular default asset is not advertised", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-default-bgm-"));
  temporaryRoots.push(rootPath);
  const resourcesPath = join(rootPath, "Resources");
  const workingDirectory = join(rootPath, "workspace");
  await mkdir(join(resourcesPath, DEFAULT_BGM_FILENAME), { recursive: true });

  await expect(
    resolveDefaultBgmSourcePath({ resourcesPath, workingDirectory }),
  ).resolves.toBeUndefined();
});
