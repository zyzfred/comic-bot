/// <reference types="node" />

import { readFile } from "node:fs/promises";
import { expect, test } from "vitest";

test("角色参考图按图像方向排列，并始终以原始比例完整显示", async () => {
  const css = await readFile(
    "src/renderer/character-design-workspace.css",
    "utf8",
  );

  expect(css).toMatch(
    /\.character-reference-grid\s*\{[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/su,
  );
  expect(css).toMatch(
    /\.character-reference-grid\[data-reference-orientation="portrait"\]\s*\{[^}]*grid-template-columns:\s*repeat\(4,\s*minmax\(0,\s*1fr\)\)/su,
  );
  expect(css).toMatch(
    /\.character-reference-media\s*\{[^}]*aspect-ratio:\s*var\(--reference-image-aspect,[^}]*\}/su,
  );
  expect(css).toMatch(
    /\.character-reference-media img\s*\{[^}]*object-fit:\s*contain/su,
  );
  expect(css).toMatch(
    /\.character-reference-focus-media img\s*\{[^}]*width:\s*100%[^}]*height:\s*100%[^}]*object-fit:\s*contain/su,
  );
});

test("角色参考图审核切换只动画透明度与位移，并尊重减少动态效果", async () => {
  const css = await readFile(
    "src/renderer/character-design-workspace.css",
    "utf8",
  );
  const keyframes = css.match(
    /@keyframes character-reference-review-in\s*\{([\s\S]*?)\n\}/u,
  )?.[1];

  expect(keyframes).toBeDefined();
  expect(keyframes).toContain("opacity:");
  expect(keyframes).toContain("transform:");
  expect(keyframes).not.toMatch(/(?:width|height|top|left|margin|padding):/u);
  expect(css).toMatch(
    /@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.character-reference-focus\s*\{[^}]*animation:\s*none/su,
  );
});

test("放大审阅位于页面顶层，图片使用 contain 完整展示", async () => {
  const css = await readFile("src/renderer/styles.css", "utf8");

  expect(css).toMatch(
    /\.image-review-preview\s*\{[^}]*position:\s*fixed[^}]*inset:\s*0/su,
  );
  expect(css).toMatch(
    /\.image-review-preview-stage img\s*\{[^}]*width:\s*auto[^}]*height:\s*auto[^}]*object-fit:\s*contain/su,
  );
  expect(css).toMatch(
    /@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.image-review-preview-stage\s*\{[^}]*animation:\s*none/su,
  );
});
