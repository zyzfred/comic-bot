import { readFile } from "node:fs/promises";

import { expect, test } from "vitest";

test("the Renderer CSP allows only the opaque Main-owned narration media scheme in addition to local media", async () => {
  const html = await readFile("index.html", "utf8");
  expect(html).toContain(
    "img-src 'self' data: blob: static-comic-media:",
  );
  expect(html).not.toMatch(/img-src[^;]*https?:/u);
  expect(html).toContain(
    "media-src 'self' file: blob: static-comic-media:",
  );
  expect(html).not.toMatch(/media-src[^;]*https?:/u);
  expect(html).toContain("connect-src 'self' static-comic-media:");
  expect(html).not.toMatch(/connect-src[^;]*(?:https?:|file:|blob:)/u);
});
