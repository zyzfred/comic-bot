import { readFile } from "node:fs/promises";

import { expect, test } from "vitest";

test("the voice catalog follows the local x.ai monochrome design contract", async () => {
  const css = await readFile(
    "src/renderer/narration-workspace.css",
    "utf8",
  );
  const catalogRule = css.match(
    /\.narration-voice-catalog\s*\{([\s\S]*?)\}/u,
  )?.[1];
  const cardRule = css.match(
    /\.narration-voice-card\s*\{([\s\S]*?)\}/u,
  )?.[1];

  expect(catalogRule).toContain("#1f2228");
  expect(catalogRule).toContain("ui-monospace");
  expect(cardRule).toContain("border-radius: 0");
  expect(css).toContain(".narration-voice-search");
  expect(css).toContain("min-height: 44px");
  expect(css).not.toMatch(
    /\.narration-voice-(?:catalog|card|choice|filter|search)[^{]*\{[^}]*box-shadow/gu,
  );
  expect(css).not.toMatch(
    /\.narration-voice-(?:catalog|card|choice|filter|search)[^{]*\{[^}]*gradient/gu,
  );
});
