import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { basename, join, resolve } from "node:path";

const repositoryFiles = execFileSync(
  "git",
  ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
  { encoding: "utf8" }
)
  .split("\0")
  .filter(Boolean);

const forbiddenPatterns = [
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/u,
  /\b(?:sk|rk|ak)-[A-Za-z0-9_-]{20,}\b/u,
  /\bBearer\s+[A-Za-z0-9._~-]{20,}\b/u,
  /\bxox[baprs]-[A-Za-z0-9-]{20,}\b/u
];
const sentinel = process.env.STATIC_COMIC_SECRET_SENTINEL;

const requestedRoots = process.argv.slice(2).map((path) => resolve(path));
const generatedRoots = ["test-results", "playwright-report"]
  .map((path) => resolve(path))
  .filter(isReadablePath);
const files = new Set(repositoryFiles.map((path) => resolve(path)));
for (const root of [...requestedRoots, ...generatedRoots]) {
  collectFiles(root, files);
}

const failures = [];
for (const file of files) {
  let buffer;
  try {
    if (lstatSync(file).isSymbolicLink()) {
      continue;
    }
    buffer = readFileSync(file);
  } catch {
    failures.push(file);
    continue;
  }
  if (buffer.includes(0)) {
    continue;
  }
  const source = buffer.toString("utf8");
  if (
    forbiddenPatterns.some((pattern) => pattern.test(source)) ||
    (sentinel !== undefined && sentinel.length > 0 && source.includes(sentinel))
  ) {
    failures.push(file);
  }
}

const diff = execFileSync(
  "git",
  ["diff", "--no-ext-diff", "--no-textconv", "HEAD"],
  {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024
  }
);
if (
  forbiddenPatterns.some((pattern) => pattern.test(diff)) ||
  (sentinel !== undefined && sentinel.length > 0 && diff.includes(sentinel))
) {
  failures.push("Git diff");
}

if (failures.length > 0) {
  console.error(`Potential secret material found in ${failures.length} file(s).`);
  for (const file of failures) {
    console.error(`- ${file === "Git diff" ? file : basename(file)}`);
  }
  process.exitCode = 1;
} else {
  console.log(`Secret scan passed (${files.size} files).`);
}

function collectFiles(path, output) {
  let stat;
  try {
    stat = lstatSync(path);
  } catch {
    output.add(path);
    return;
  }
  if (stat.isSymbolicLink()) {
    return;
  }
  if (stat.isFile()) {
    output.add(path);
    return;
  }
  if (!stat.isDirectory()) {
    return;
  }
  for (const entry of readdirSync(path)) {
    collectFiles(join(path, entry), output);
  }
}

function isReadablePath(path) {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}
