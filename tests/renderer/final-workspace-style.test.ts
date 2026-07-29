/// <reference types="node" />

import { readFile } from "node:fs/promises";
import { expect, test } from "vitest";

test("成片制作台以无渐变的胶片接触表呈现媒体、摘要与进度", async () => {
  const css = await readFile("src/renderer/final-workspace.css", "utf8");

  expect(css).toMatch(/\.final-workspace\s*\{[^}]*background:\s*var\(--canvas\)/su);
  expect(css).toMatch(
    /\.final-workspace-deck\s*\{[^}]*display:\s*grid[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)\s+minmax\(248px,\s*304px\)/su,
  );
  expect(css).toMatch(
    /\.final-film-frame\[data-aspect="16:9"\]\s*\{[^}]*aspect-ratio:\s*16\s*\/\s*9/su,
  );
  expect(css).toMatch(
    /\.final-film-frame\[data-aspect="9:16"\]\s*\{[^}]*aspect-ratio:\s*9\s*\/\s*16/su,
  );
  expect(css).toMatch(/\.final-safe-area-frame\s*\{[^}]*inset:\s*10%\s+8%/su);
  expect(css).toMatch(
    /\.final-shot-strip\s*\{[^}]*grid-template-columns:\s*repeat\(auto-fit,\s*minmax\(12px,\s*1fr\)\)/su,
  );
  expect(css).toMatch(
    /\.final-shot-strip li\[data-shot-state="complete"\]\s*\{[^}]*background:\s*var\(--text\)/su,
  );
  expect(css).toMatch(/\.final-manual-padding\s*\{[^}]*var\(--warning\)/su);
  expect(css).toMatch(/:focus-visible/su);
  expect(css).toContain("@media (prefers-reduced-motion: reduce)");
  expect(css).toContain("@media (max-width: 900px)");
  expect(css).not.toMatch(/(?:linear|radial|conic)-gradient/iu);
  expect(css).not.toContain("box-shadow");
});
