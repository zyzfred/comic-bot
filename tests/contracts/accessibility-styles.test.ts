import { readFile } from "node:fs/promises";

import { expect, test } from "vitest";

test("the Renderer strengthens contrast when macOS Increase Contrast is enabled", async () => {
  const css = await readFile("src/renderer/styles.css", "utf8");
  const contrastRules = mediaBlock(css, "prefers-contrast: more");

  expect(contrastRules).toMatch(/--muted\s*:/u);
  expect(contrastRules).toMatch(/--line-strong\s*:/u);
  expect(contrastRules).toMatch(/outline-width\s*:\s*2px/u);
});

test("button press feedback stops transforming when macOS Reduce Motion is enabled", async () => {
  const css = await readFile("src/renderer/styles.css", "utf8");
  const reducedMotionRules = mediaBlock(css, "prefers-reduced-motion: reduce");

  expect(reducedMotionRules).toMatch(
    /\.button:active\s*\{[^}]*transform\s*:\s*none\s*;/su
  );
});

function mediaBlock(css: string, preference: string): string {
  const start = css.indexOf(`@media (${preference})`);
  expect(start, `${preference} media query`).toBeGreaterThanOrEqual(0);

  const openingBrace = css.indexOf("{", start);
  let depth = 0;
  for (let index = openingBrace; index < css.length; index += 1) {
    if (css[index] === "{") {
      depth += 1;
    } else if (css[index] === "}") {
      depth -= 1;
      if (depth === 0) {
        return css.slice(openingBrace + 1, index);
      }
    }
  }

  throw new Error(`Unclosed media query: ${preference}`);
}
