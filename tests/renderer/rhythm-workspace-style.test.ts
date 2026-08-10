/// <reference types="node" />

import { readFile } from "node:fs/promises";
import { expect, test } from "vitest";

test("节拍阶段切换不从透明工作区开始，避免确定性频闪", async () => {
  const css = await readFile("src/renderer/styles.css", "utf8");

  expect(css).toMatch(
    /\.project-workspace-surface\[data-stage="stage\.rhythm"\]\s*\{[^}]*animation:\s*none/su,
  );
});
