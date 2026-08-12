import { execFileSync, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, expect, test } from "vitest";

const repositoryRoot = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const guardPath = join(repositoryRoot, "scripts/verify-release-git.mjs");
const temporaryRepositories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryRepositories
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

test("开发分支不包含最高语义版本 Tag 时基线检查失败", async () => {
  const repository = await createRepository("0.2.1");
  annotatedTag(repository, "v0.1.0");
  git(repository, "checkout", "-b", "newer-release");
  await commitFile(repository, "release.txt", "0.2.0", "release 0.2.0");
  annotatedTag(repository, "v0.2.0");
  git(repository, "checkout", "-b", "stale-development", "v0.1.0");
  await commitFile(repository, "feature.txt", "stale", "stale feature");

  const result = runGuard(repository, "base");

  expect(result.status).toBe(1);
  expect(result.stderr).toContain("latest release tag v0.2.0");
  expect(result.stderr).toContain("not an ancestor of HEAD");
});

test("开发分支包含最高注解 Tag 时基线检查通过", async () => {
  const repository = await createRepository("0.2.0");
  annotatedTag(repository, "v0.1.0");
  await commitFile(repository, "feature.txt", "next", "next feature");

  const result = runGuard(repository, "base");

  expect(result.status).toBe(0);
  expect(result.stdout).toContain(
    "HEAD contains latest annotated tag v0.1.0",
  );
});

test("没有正式版本 Tag 时基线检查拒绝继续开发", async () => {
  const repository = await createRepository("0.1.0");

  const result = runGuard(repository, "base");

  expect(result.status).toBe(1);
  expect(result.stderr).toContain("No semantic release tags exist");
});

test("轻量 Tag 不能充当发布基线", async () => {
  const repository = await createRepository("0.1.0");
  git(repository, "tag", "v0.1.0");

  const result = runGuard(repository, "base");

  expect(result.status).toBe(1);
  expect(result.stderr).toContain("v0.1.0 is lightweight");
  expect(result.stderr).toContain("requires an annotated tag");
});

test("package 版本 Tag 指向旧提交时发布检查失败", async () => {
  const repository = await createRepository("0.1.0");
  annotatedTag(repository, "v0.1.0");
  await commitFile(repository, "late.txt", "late", "late change");

  const result = runGuard(repository, "tag");

  expect(result.status).toBe(1);
  expect(result.stderr).toContain("Release tag v0.1.0 points to");
  expect(result.stderr).toContain("not HEAD");
});

test("package 版本的注解 Tag 精确指向 HEAD 时发布检查通过", async () => {
  const repository = await createRepository("0.1.0");
  annotatedTag(repository, "v0.1.0");

  const result = runGuard(repository, "tag");

  expect(result.status).toBe(0);
  expect(result.stdout).toContain(
    "v0.1.0 is annotated and points to HEAD",
  );
});

test("发布检查拒绝 package 版本落后于仓库最高 Tag", async () => {
  const repository = await createRepository("0.1.0");
  annotatedTag(repository, "v0.1.0");
  await commitFile(repository, "next.txt", "next", "next release");
  annotatedTag(repository, "v0.2.0");

  const result = runGuard(repository, "tag");

  expect(result.status).toBe(1);
  expect(result.stderr).toContain(
    "latest release tag is v0.2.0, but package.json requires v0.1.0",
  );
});

test("发布 Tag 通过另一层 Tag 间接指向 HEAD 时检查失败", async () => {
  const repository = await createRepository("0.1.0");
  annotatedTag(repository, "v0.0.9");
  git(repository, "tag", "-a", "v0.1.0", "v0.0.9", "-m", "v0.1.0");

  const result = runGuard(repository, "tag");

  expect(result.status).toBe(1);
  expect(result.stderr).toContain(
    "v0.1.0 must directly reference a commit",
  );
});

test("多个最高 SemVer 优先级 Tag 使基线不明确时检查失败", async () => {
  const repository = await createRepository("1.0.0+second");
  annotatedTag(repository, "v1.0.0+first");
  annotatedTag(repository, "v1.0.0+second");

  const result = runGuard(repository, "base");

  expect(result.status).toBe(1);
  expect(result.stderr).toContain(
    "Multiple release tags share the highest SemVer precedence",
  );
});

async function createRepository(version: string): Promise<string> {
  const repository = await mkdtemp(join(tmpdir(), "static-comic-release-"));
  temporaryRepositories.push(repository);
  await writeFile(join(repository, ".test-gitconfig"), "", "utf8");
  git(repository, "init", "--initial-branch=main");
  await mkdir(join(repository, ".git", "empty-hooks"));
  git(repository, "config", "core.hooksPath", ".git/empty-hooks");
  git(repository, "config", "commit.gpgSign", "false");
  git(repository, "config", "tag.gpgSign", "false");
  git(repository, "config", "user.name", "Release Guard Test");
  git(repository, "config", "user.email", "release-guard@example.invalid");
  await writeFile(
    join(repository, "package.json"),
    `${JSON.stringify({ name: "fixture", version }, null, 2)}\n`,
    "utf8",
  );
  git(repository, "add", "package.json");
  git(repository, "commit", "-m", "initial");
  return repository;
}

async function commitFile(
  repository: string,
  filename: string,
  contents: string,
  message: string,
): Promise<void> {
  await writeFile(join(repository, filename), `${contents}\n`, "utf8");
  git(repository, "add", filename);
  git(repository, "commit", "-m", message);
}

function annotatedTag(repository: string, tag: string): void {
  git(repository, "tag", "-a", tag, "-m", tag);
}

function git(repository: string, ...argumentsList: string[]): string {
  return execFileSync("git", argumentsList, {
    cwd: repository,
    encoding: "utf8",
    env: isolatedGitEnvironment(repository),
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function runGuard(repository: string, mode: "base" | "tag") {
  return spawnSync(process.execPath, [guardPath, mode], {
    cwd: repository,
    encoding: "utf8",
    env: isolatedGitEnvironment(repository),
  });
}

function isolatedGitEnvironment(repository: string): NodeJS.ProcessEnv {
  return {
    ...process.env,
    GIT_CONFIG_GLOBAL: join(repository, ".test-gitconfig"),
    GIT_CONFIG_NOSYSTEM: "1",
  };
}
