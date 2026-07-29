import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile } from "node:fs/promises";

import { expect, test } from "vitest";

const execFileAsync = promisify(execFile);

test("the manual JiMeng smoke exposes safe usage and cannot submit or accept secrets", async () => {
  const scriptPath = "scripts/manual-jimeng-smoke.mjs";
  const [{ stdout }, source, packageDocument] = await Promise.all([
    execFileAsync(process.execPath, [scriptPath, "--help"]),
    readFile(scriptPath, "utf8"),
    readFile("package.json", "utf8").then((value) => JSON.parse(value) as {
      scripts: Record<string, string>;
    }),
  ]);

  expect(stdout).toContain("手动验收");
  expect(stdout).toContain("不会提交生成");
  expect(stdout).toContain("与应用共用同一专用 Chrome Profile");
  expect(stdout).toContain("运行前请先退出静态漫工作台");
  expect(source).not.toContain('"manual-jimeng-smoke"');
  expect(source).not.toMatch(/process\.env|\.click\(|\.fill\(|cookie|password|token/iu);
  expect(packageDocument.scripts["smoke:jimeng:manual"]).toBe(
    "node scripts/manual-jimeng-smoke.mjs",
  );
});
