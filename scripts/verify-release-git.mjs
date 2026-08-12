import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

const mode = process.argv[2];
if ((mode !== "base" && mode !== "tag") || process.argv.length !== 3) {
  fail("Usage: node scripts/verify-release-git.mjs <base|tag>");
}

const repositoryRoot = gitText(["rev-parse", "--show-toplevel"]);
const releaseTags = gitText(["tag", "--list"])
  .split("\n")
  .filter((tag) => tag.length > 0)
  .map((tag) => ({ tag, version: parseSemanticVersionTag(tag) }))
  .filter((entry) => entry.version !== null)
  .sort((left, right) => compareSemanticVersions(left.version, right.version));

if (releaseTags.length === 0) {
  fail(
    "No semantic release tags exist. Create the first annotated v<package version> tag, then rerun the check.",
  );
}

const latestRelease = releaseTags.at(-1);
if (latestRelease === undefined) {
  fail("Unable to determine the latest release tag.");
}
const equallyLatestTags = releaseTags.filter(
  (entry) => compareSemanticVersions(entry.version, latestRelease.version) === 0,
);
if (equallyLatestTags.length > 1) {
  fail(
    `Multiple release tags share the highest SemVer precedence: ${equallyLatestTags
      .map(({ tag }) => tag)
      .join(", ")}. Keep one canonical release tag per version precedence.`,
  );
}

if (mode === "base") {
  const releaseCommit = requireAnnotatedTag(latestRelease.tag);
  const ancestry = git(
    ["merge-base", "--is-ancestor", releaseCommit, "HEAD"],
    { acceptedStatuses: [0, 1] },
  );
  if (ancestry.status !== 0) {
    fail(
      `The latest release tag ${latestRelease.tag} is not an ancestor of HEAD. Start development from that tag or one of its descendants.`,
    );
  }
  console.log(
    `Release base verified: HEAD contains latest annotated tag ${latestRelease.tag} (${releaseCommit.slice(0, 12)}).`,
  );
} else {
  const packageVersion = await readPackageVersion(repositoryRoot);
  const parsedPackageVersion = parseSemanticVersion(packageVersion);
  if (parsedPackageVersion === null) {
    fail(`package.json version is not valid SemVer: ${packageVersion}`);
  }
  const expectedTag = `v${packageVersion}`;
  if (latestRelease.tag !== expectedTag) {
    fail(
      `The latest release tag is ${latestRelease.tag}, but package.json requires ${expectedTag}.`,
    );
  }
  const tagCommit = requireAnnotatedTag(expectedTag);
  const headCommit = gitText(["rev-parse", "HEAD^{commit}"]);
  if (headCommit !== tagCommit) {
    fail(
      `Release tag ${expectedTag} points to ${tagCommit.slice(0, 12)}, not HEAD ${headCommit.slice(0, 12)}.`,
    );
  }
  console.log(
    `Release tag verified: ${expectedTag} is annotated and points to HEAD ${headCommit.slice(0, 12)}.`,
  );
}

function requireAnnotatedTag(tag) {
  const type = gitText(["cat-file", "-t", `refs/tags/${tag}`]);
  if (type !== "tag") {
    fail(`Release tag ${tag} is lightweight; every release requires an annotated tag.`);
  }
  const tagObject = gitText(["cat-file", "-p", `refs/tags/${tag}`]);
  const targetType = /^type ([^\n]+)$/mu.exec(tagObject)?.[1];
  const targetObject = /^object ([0-9a-f]+)$/mu.exec(tagObject)?.[1];
  if (targetType !== "commit" || targetObject === undefined) {
    fail(
      `Release tag ${tag} must directly reference a commit; nested tags and non-commit targets are not releases.`,
    );
  }
  return targetObject;
}

async function readPackageVersion(repositoryPath) {
  let value;
  try {
    value = JSON.parse(
      await readFile(join(repositoryPath, "package.json"), "utf8"),
    );
  } catch (error) {
    fail(`Unable to read package.json: ${errorMessage(error)}`);
  }
  if (
    typeof value !== "object" ||
    value === null ||
    !("version" in value) ||
    typeof value.version !== "string"
  ) {
    fail("package.json must contain a string version.");
  }
  return value.version;
}

function parseSemanticVersionTag(tag) {
  return tag.startsWith("v") ? parseSemanticVersion(tag.slice(1)) : null;
}

function parseSemanticVersion(value) {
  const match =
    /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/u.exec(
      value,
    );
  if (match === null) {
    return null;
  }
  const prereleaseIdentifiers = match[4]?.split(".") ?? null;
  if (
    prereleaseIdentifiers?.some(
      (identifier) =>
        /^\d+$/u.test(identifier) && !/^(0|[1-9]\d*)$/u.test(identifier),
    )
  ) {
    return null;
  }
  return {
    major: BigInt(match[1]),
    minor: BigInt(match[2]),
    patch: BigInt(match[3]),
    prerelease:
      prereleaseIdentifiers === null
        ? null
        : prereleaseIdentifiers.map(parseIdentifier),
  };
}

function parseIdentifier(value) {
  return /^(0|[1-9]\d*)$/u.test(value)
    ? { kind: "number", value: BigInt(value) }
    : { kind: "text", value };
}

function compareSemanticVersions(left, right) {
  for (const key of ["major", "minor", "patch"]) {
    if (left[key] !== right[key]) {
      return left[key] < right[key] ? -1 : 1;
    }
  }
  if (left.prerelease === null || right.prerelease === null) {
    return left.prerelease === right.prerelease
      ? 0
      : left.prerelease === null
        ? 1
        : -1;
  }
  const length = Math.max(left.prerelease.length, right.prerelease.length);
  for (let index = 0; index < length; index += 1) {
    const leftIdentifier = left.prerelease[index];
    const rightIdentifier = right.prerelease[index];
    if (leftIdentifier === undefined || rightIdentifier === undefined) {
      return leftIdentifier === rightIdentifier
        ? 0
        : leftIdentifier === undefined
          ? -1
          : 1;
    }
    if (
      leftIdentifier.kind === rightIdentifier.kind &&
      leftIdentifier.value === rightIdentifier.value
    ) {
      continue;
    }
    if (leftIdentifier.kind !== rightIdentifier.kind) {
      return leftIdentifier.kind === "number" ? -1 : 1;
    }
    return leftIdentifier.value < rightIdentifier.value ? -1 : 1;
  }
  return 0;
}

function gitText(argumentsList) {
  const result = git(argumentsList);
  return result.stdout.trim();
}

function git(argumentsList, options = {}) {
  const result = spawnSync("git", argumentsList, {
    cwd: process.cwd(),
    encoding: "utf8",
  });
  const acceptedStatuses = options.acceptedStatuses ?? [0];
  if (result.status === null || !acceptedStatuses.includes(result.status)) {
    fail(
      `Git command failed: git ${argumentsList.join(" ")}\n${result.stderr.trim()}`,
    );
  }
  return result;
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

function fail(message) {
  console.error(message);
  process.exit(1);
}
