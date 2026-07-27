import { readFile } from "node:fs/promises";

import { expect, test } from "vitest";

import copy from "../../docs/copy.zh-CN.json";

const requiredTicketOneKeys = [
  "app.name",
  "welcome.title",
  "welcome.body",
  "project.new",
  "project.open",
  "project.recent",
  "project.empty",
  "project.name",
  "project.location",
  "project.chooseLocation",
  "project.ratio.vertical",
  "project.ratio.horizontal",
  "project.ratio.lockedHint"
] as const;

test("ticket 01 product copy is complete and follows the calm Chinese copy rules", () => {
  for (const key of requiredTicketOneKeys) {
    expect(copy[key].trim(), key).not.toBe("");
  }
  for (const [key, value] of Object.entries(copy)) {
    expect(value, key).not.toContain("!");
    expect(value, key).not.toContain("！");
  }
});

test("the Renderer contains no inline Chinese product copy", async () => {
  const sources = await Promise.all([
    readFile("src/renderer/app.tsx", "utf8"),
    readFile("src/renderer/main.tsx", "utf8"),
    readFile("index.html", "utf8")
  ]);
  expect(sources.join("\n")).not.toMatch(/[\u3400-\u9fff]/u);
});
